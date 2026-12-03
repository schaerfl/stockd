package routes

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/schaerfl/stockd/backend/internal/httpx"
	"github.com/schaerfl/stockd/backend/internal/redisx"
)

// These tests drive the real upgrade → serveWS path over httptest, without
// MySQL and Redis: the session lookup is bypassed (the household id and IP
// come from query parameters) and the counter uses the in-memory fallback.

var testIDs atomic.Int64

// uniqueID gives each test its own households and IPs in the shared hub.
func uniqueID(prefix string) string {
	return fmt.Sprintf("%s-%d-%d", prefix, time.Now().UnixNano(), testIDs.Add(1))
}

func newWSTestServer(t *testing.T) (*httpx.Deps, *httptest.Server) {
	t.Helper()
	d := &httpx.Deps{Redis: redisx.New("", false)}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := wsUpgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		serveWS(context.Background(), d, c, r.URL.Query().Get("hh"), r.URL.Query().Get("ip"))
	}))
	t.Cleanup(srv.Close)
	return d, srv
}

func dialWS(t *testing.T, srv *httptest.Server, hh, ip string) *websocket.Conn {
	t.Helper()
	url := "ws" + strings.TrimPrefix(srv.URL, "http") + "/api/ws?hh=" + hh + "&ip=" + ip
	c, res, err := websocket.DefaultDialer.Dial(url, nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	if res.Header.Get("Sec-WebSocket-Extensions") != "" {
		t.Errorf("compression negotiated: %q", res.Header.Get("Sec-WebSocket-Extensions"))
	}
	t.Cleanup(func() { _ = c.Close() })
	return c
}

func hubCount(hh string) int {
	hub.mu.Lock()
	defer hub.mu.Unlock()
	return len(hub.conns[hh])
}

func ipCount(ip string) (int, bool) {
	hub.ipMu.Lock()
	defer hub.ipMu.Unlock()
	n, ok := hub.perIP[ip]
	return n, ok
}

func waitUntil(t *testing.T, what string, timeout time.Duration, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func readText(t *testing.T, c *websocket.Conn) string {
	t.Helper()
	_ = c.SetReadDeadline(time.Now().Add(3 * time.Second))
	typ, data, err := c.ReadMessage()
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if typ != websocket.TextMessage {
		t.Fatalf("frame type %d, want text", typ)
	}
	return string(data)
}

// expectSilence asserts nothing arrives within d.
func expectSilence(t *testing.T, c *websocket.Conn, d time.Duration) {
	t.Helper()
	_ = c.SetReadDeadline(time.Now().Add(d))
	if _, data, err := c.ReadMessage(); err == nil {
		t.Fatalf("unexpected message %s", data)
	}
}

func TestWSBroadcastReachesEveryHouseholdSocket(t *testing.T) {
	d, srv := newWSTestServer(t)
	hh, other, ip := uniqueID("hh"), uniqueID("hh"), uniqueID("ip")
	conns := []*websocket.Conn{dialWS(t, srv, hh, ip), dialWS(t, srv, hh, ip), dialWS(t, srv, hh, ip)}
	outsider := dialWS(t, srv, other, ip)
	waitUntil(t, "sockets registered", 3*time.Second, func() bool { return hubCount(hh) == 3 && hubCount(other) == 1 })
	if n, _ := ipCount(ip); n != 4 {
		t.Fatalf("per-IP count %d, want 4", n)
	}

	Broadcast(d, hh, "STORES_UPDATED", struct{}{})
	Broadcast(d, hh, "LIST_UPDATED", httpx.Obj{{K: "id", V: "x"}, {K: "name", V: "<W>"}})
	for _, c := range conns {
		if got := readText(t, c); got != `{"type":"STORES_UPDATED","payload":{}}` {
			t.Fatalf("got %s", got)
		}
		if got := readText(t, c); got != `{"type":"LIST_UPDATED","payload":{"id":"x","name":"<W>"}}` {
			t.Fatalf("got %s", got)
		}
	}
	expectSilence(t, outsider, 100*time.Millisecond)

	for _, c := range append(conns, outsider) {
		_ = c.Close()
	}
	waitUntil(t, "sockets removed", 3*time.Second, func() bool {
		_, ok := ipCount(ip)
		return hubCount(hh) == 0 && hubCount(other) == 0 && !ok
	})
}

func TestWSPingPong(t *testing.T) {
	_, srv := newWSTestServer(t)
	hh, ip := uniqueID("hh"), uniqueID("ip")
	c := dialWS(t, srv, hh, ip)
	peer := dialWS(t, srv, hh, ip)
	for _, junk := range []string{"not json", "", "{}", "null", "[]", "5", `"PING"`, `{"type":"ping"}`, `{"type":"PONG"}`, `{"type":`} {
		if err := c.WriteMessage(websocket.TextMessage, []byte(junk)); err != nil {
			t.Fatal(err)
		}
	}
	if err := c.WriteMessage(websocket.TextMessage, []byte(`{"type":"PING","extra":1}`)); err != nil {
		t.Fatal(err)
	}
	if err := c.WriteMessage(websocket.BinaryMessage, []byte(`{"type":"PING"}`)); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if got := readText(t, c); got != `{"type":"PONG"}` {
			t.Fatalf("got %s", got)
		}
	}
	expectSilence(t, c, 100*time.Millisecond)
	expectSilence(t, peer, 50*time.Millisecond) // replies and client messages are never broadcast
}

func TestWSConcurrentBroadcastWhileClosing(t *testing.T) {
	d, srv := newWSTestServer(t)
	hh, ip := uniqueID("hh"), uniqueID("ip")
	const n = 8
	conns := make([]*websocket.Conn, n)
	for i := range conns {
		conns[i] = dialWS(t, srv, hh, ip)
	}
	waitUntil(t, "sockets registered", 3*time.Second, func() bool { return hubCount(hh) == n })

	stop := make(chan struct{})
	var wg sync.WaitGroup
	for g := 0; g < 4; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-stop:
					return
				default:
					Broadcast(d, hh, "STOCK_UPDATED", struct{}{})
				}
			}
		}()
	}
	// Half the clients read, half just close mid-stream.
	for i, c := range conns {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if i%2 == 0 {
				for j := 0; j < 20; j++ {
					_ = c.SetReadDeadline(time.Now().Add(3 * time.Second))
					if _, _, err := c.ReadMessage(); err != nil {
						break
					}
				}
			}
			_ = c.Close()
		}()
	}
	time.Sleep(50 * time.Millisecond)
	close(stop)
	wg.Wait()

	waitUntil(t, "all sockets removed", 5*time.Second, func() bool {
		_, ok := ipCount(ip)
		return hubCount(hh) == 0 && !ok
	})
	Broadcast(d, hh, "STOCK_UPDATED", struct{}{}) // no sockets left: a no-op
}

func TestWSMessageTooBig(t *testing.T) {
	old := wsLinger
	wsLinger = 500 * time.Millisecond
	t.Cleanup(func() { wsLinger = old })

	d, srv := newWSTestServer(t)
	hh, ip := uniqueID("hh"), uniqueID("ip")
	c := dialWS(t, srv, hh, ip)
	waitUntil(t, "socket registered", 3*time.Second, func() bool { return hubCount(hh) == 1 })

	// Exactly 16 MiB is accepted and ignored.
	if err := c.WriteMessage(websocket.TextMessage, []byte(strings.Repeat("x", wsMaxPayload))); err != nil {
		t.Fatal(err)
	}
	if err := c.WriteMessage(websocket.TextMessage, []byte(`{"type":"PING"}`)); err != nil {
		t.Fatal(err)
	}
	if got := readText(t, c); got != `{"type":"PONG"}` {
		t.Fatalf("got %s", got)
	}

	// Keep the writer busy while the oversized message arrives.
	stop := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			select {
			case <-stop:
				return
			default:
				Broadcast(d, hh, "STOCK_UPDATED", struct{}{})
				time.Sleep(time.Millisecond)
			}
		}
	}()
	defer func() { close(stop); wg.Wait() }()

	if err := c.WriteMessage(websocket.TextMessage, []byte(strings.Repeat("x", wsMaxPayload+1))); err != nil {
		t.Fatal(err)
	}
	_ = c.SetReadDeadline(time.Now().Add(10 * time.Second))
	for {
		_, _, err := c.ReadMessage()
		if err == nil {
			continue // broadcasts queued before the close frame
		}
		var ce *websocket.CloseError
		if !errors.As(err, &ce) || ce.Code != websocket.CloseMessageTooBig {
			t.Fatalf("got %v, want close 1009", err)
		}
		break
	}
	// The client keeps its TCP connection open: the server must still finish
	// after the linger time, not after the 120 s idle timeout.
	waitUntil(t, "socket torn down after linger", 3*time.Second, func() bool {
		_, ok := ipCount(ip)
		return hubCount(hh) == 0 && !ok
	})
}

func TestWSSendQueueDrops(t *testing.T) {
	w := &wsConn{wake: make(chan struct{}, 1), done: make(chan struct{})}
	big := make([]byte, wsBackpressureLimit+1)
	w.send([]byte("a"))
	w.send(big) // accepted: only 1 byte was queued
	w.send([]byte("b"))
	if len(w.queue) != 2 || w.pending != wsBackpressureLimit+2 {
		t.Fatalf("queue %d messages / %d bytes, want 2 / %d", len(w.queue), w.pending, wsBackpressureLimit+2)
	}
	if got := w.pop(); string(got) != "a" {
		t.Fatalf("pop = %q", got)
	}
	if got := w.pop(); len(got) != len(big) {
		t.Fatalf("pop = %d bytes", len(got))
	}
	w.send([]byte("c")) // below the limit again
	if got := w.pop(); string(got) != "c" || w.pending != 0 {
		t.Fatalf("pop = %q, pending %d", got, w.pending)
	}

	w.close()
	w.send([]byte("d")) // closed: dropped
	if w.pop() != nil {
		t.Fatal("send after close was queued")
	}
	select {
	case <-w.done:
	default:
		t.Fatal("done not closed")
	}
	w.close() // idempotent
}

// After close() (the 1009 path), neither a late touch nor a failed write may
// undo linger: touch must not move the idle deadline and writeFailed must not
// close the connection early. c is nil here, so any access would panic.
func TestWSNoTouchOrCloseAfterTeardown(t *testing.T) {
	w := &wsConn{wake: make(chan struct{}, 1), done: make(chan struct{})}
	w.lastActive.Store(42)
	w.close()
	w.touch()
	if got := w.lastActive.Load(); got != 42 {
		t.Fatalf("touch after close moved lastActive to %d", got)
	}
	w.writeFailed(errors.New("broken pipe"))

	open := &wsConn{wake: make(chan struct{}, 1), done: make(chan struct{})}
	open.writeFailed(websocket.ErrCloseSent) // the reader owns teardown after its close frame
}

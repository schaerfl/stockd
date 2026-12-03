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

	"github.com/schaerfl/stockd/backend/internal/config"
	"github.com/schaerfl/stockd/backend/internal/httpx"
	"github.com/schaerfl/stockd/backend/internal/redisx"
)

// These tests drive the real upgrade → serveWS path over httptest, without
// MySQL and Redis: the session lookup is bypassed (the household id, session
// id and IP come from query parameters) and the counter uses the in-memory
// fallback.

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
		serveWS(context.Background(), d, c, r.URL.Query().Get("hh"), r.URL.Query().Get("sid"), r.URL.Query().Get("ip"))
	}))
	t.Cleanup(srv.Close)
	return d, srv
}

func dialWS(t *testing.T, srv *httptest.Server, hh, ip string) *websocket.Conn {
	t.Helper()
	return dialWSAs(t, srv, hh, "", ip)
}

// dialWSAs dials with a session id (for re-validation).
func dialWSAs(t *testing.T, srv *httptest.Server, hh, sid, ip string) *websocket.Conn {
	t.Helper()
	url := "ws" + strings.TrimPrefix(srv.URL, "http") + "/api/ws?hh=" + hh + "&sid=" + sid + "&ip=" + ip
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

// expectClose reads until the server's close frame and checks code and text.
func expectClose(t *testing.T, c *websocket.Conn, code int, text string) {
	t.Helper()
	_ = c.SetReadDeadline(time.Now().Add(3 * time.Second))
	for {
		_, data, err := c.ReadMessage()
		if err == nil {
			t.Logf("message before close: %s", data)
			continue
		}
		var ce *websocket.CloseError
		if !errors.As(err, &ce) || ce.Code != code || ce.Text != text {
			t.Fatalf("read error %v, want close %d %q", err, code, text)
		}
		return
	}
}

// Q-W1 fix: the loop re-checks every open socket each interval and closes,
// with 4001 "Unauthorized", the ones whose session is gone or whose user left
// the socket's household. Valid sockets stay open across rounds, and the hub
// lock is not held during the lookup.
func TestWSRevalidateClosesRevokedSockets(t *testing.T) {
	d, srv := newWSTestServer(t)
	hh, other, ip := uniqueID("hh"), uniqueID("hh"), uniqueID("ip")
	sidOK, sidGone, sidMoved := uniqueID("sid"), uniqueID("sid"), uniqueID("sid")
	ok1 := dialWSAs(t, srv, hh, sidOK, ip)
	ok2 := dialWSAs(t, srv, hh, sidOK, ip) // two sockets of one session: one lookup entry
	gone := dialWSAs(t, srv, hh, sidGone, ip)
	moved := dialWSAs(t, srv, hh, sidMoved, ip)
	waitUntil(t, "sockets registered", 3*time.Second, func() bool { return hubCount(hh) == 4 })

	var mu sync.Mutex
	revoked := map[string]bool{}
	var rounds atomic.Int64
	var lookups [][]string
	check := func(_ context.Context, ids []string) (wsGrants, error) {
		if !hub.mu.TryLock() {
			t.Error("hub lock held during the lookup")
		} else {
			hub.mu.Unlock()
		}
		mu.Lock()
		defer mu.Unlock()
		rounds.Add(1)
		lookups = append(lookups, ids)
		g := wsGrants{sidOK: {hh: true}, sidMoved: {hh: true}, sidGone: {hh: true}}
		if revoked[sidGone] {
			delete(g, sidGone)
		}
		if revoked[sidMoved] {
			g[sidMoved] = map[string]bool{other: true}
		}
		return g, nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go hub.revalidateLoop(ctx, 20*time.Millisecond, check)

	// Several rounds with everything valid: nothing is closed.
	waitUntil(t, "three rounds", 3*time.Second, func() bool { return rounds.Load() >= 3 })
	if n := hubCount(hh); n != 4 {
		t.Fatalf("%d sockets after valid rounds, want 4", n)
	}
	mu.Lock()
	for _, ids := range lookups {
		n := 0
		for _, id := range ids {
			if id == sidOK {
				n++
			}
		}
		if n != 1 {
			t.Fatalf("session %s looked up %d times in one round: %v", sidOK, n, ids)
		}
	}
	revoked[sidGone], revoked[sidMoved] = true, true
	mu.Unlock()

	expectClose(t, gone, wsCloseUnauthorized, "Unauthorized")
	expectClose(t, moved, wsCloseUnauthorized, "Unauthorized")
	waitUntil(t, "revoked sockets removed", 3*time.Second, func() bool {
		n, _ := ipCount(ip)
		return hubCount(hh) == 2 && n == 2
	})

	Broadcast(d, hh, "STORES_UPDATED", struct{}{})
	for _, c := range []*websocket.Conn{ok1, ok2} {
		if got := readText(t, c); got != `{"type":"STORES_UPDATED","payload":{}}` {
			t.Fatalf("got %s", got)
		}
	}

	// The loop stops with its context.
	cancel()
	time.Sleep(50 * time.Millisecond)
	before := rounds.Load()
	time.Sleep(100 * time.Millisecond)
	if after := rounds.Load(); after != before {
		t.Fatalf("loop still running after cancel: %d → %d rounds", before, after)
	}
}

// A failed lookup closes nothing; no sockets means no lookup at all.
func TestWSRevalidateLookupError(t *testing.T) {
	d, srv := newWSTestServer(t)
	hh, ip := uniqueID("hh"), uniqueID("ip")

	calls := 0
	failing := func(context.Context, []string) (wsGrants, error) {
		calls++
		return nil, errors.New("db down")
	}
	empty := &wsHub{conns: map[string]map[*wsConn]struct{}{}}
	empty.revalidate(context.Background(), failing)
	if calls != 0 {
		t.Fatalf("lookup without sockets")
	}

	c := dialWSAs(t, srv, hh, uniqueID("sid"), ip)
	waitUntil(t, "socket registered", 3*time.Second, func() bool { return hubCount(hh) == 1 })
	hub.revalidate(context.Background(), failing)
	if calls != 1 {
		t.Fatalf("%d lookups, want 1", calls)
	}
	Broadcast(d, hh, "STOCK_UPDATED", struct{}{})
	if got := readText(t, c); got != `{"type":"STOCK_UPDATED","payload":{}}` {
		t.Fatalf("got %s", got)
	}
	if hubCount(hh) != 1 {
		t.Fatal("socket closed after a failed lookup")
	}
}

func TestWSRevalidateInterval(t *testing.T) {
	cases := map[string]time.Duration{
		"500":      500 * time.Millisecond,
		"1e3":      time.Second,
		"0.5":      500 * time.Microsecond,
		"":         config.DefaultWSRevalidate,
		"0":        config.DefaultWSRevalidate,
		"-5":       config.DefaultWSRevalidate,
		"abc":      config.DefaultWSRevalidate,
		"Infinity": config.DefaultWSRevalidate,
		"1e300":    config.DefaultWSRevalidate,
		"1e-9":     config.DefaultWSRevalidate,
	}
	for v, want := range cases {
		cfg := config.FromLookup(func(name string) (string, bool) {
			if name == "WS_REVALIDATE_MS" {
				return v, true
			}
			return "", false
		}, ".")
		if cfg.WSRevalidate != want {
			t.Errorf("WS_REVALIDATE_MS=%q → %v, want %v", v, cfg.WSRevalidate, want)
		}
	}
	unset := config.FromLookup(func(string) (string, bool) { return "", false }, ".")
	if unset.WSRevalidate != 60*time.Second {
		t.Errorf("unset → %v, want 60s", unset.WSRevalidate)
	}
}

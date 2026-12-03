// WebSocket endpoint and cross-pod broadcast (src/api/routes/ws.ts and the
// /api/ws branch of src/api/server.ts).
//
// Library: github.com/gorilla/websocket. It reproduces Bun's protocol
// defaults directly: the read limit is checked against the frame header with
// `>` and answered with close 1009 (16 MiB exactly is accepted), compression
// is off unless enabled (no Sec-WebSocket-Extensions in the 101), ping and
// pong handlers expose every received control frame (needed for the idle
// timeout), the 101 is written raw (only Upgrade, Connection and
// Sec-WebSocket-Accept) and a failed handshake goes through our own Error
// callback (500 "WebSocket upgrade failed").
package routes

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"

	"github.com/schaerfl/stockd/backend/internal/auth"
	"github.com/schaerfl/stockd/backend/internal/config"
	"github.com/schaerfl/stockd/backend/internal/httpx"
	"github.com/schaerfl/stockd/backend/internal/middleware"
	"github.com/schaerfl/stockd/backend/internal/pubsub"
)

const (
	// maxWSPerIP is MAX_WS_PER_IP: open sockets per client IP, all listeners.
	maxWSPerIP = 5
	// wsIPCounterTTL is WS_IP_COUNTER_TTL (seconds): EXPIRE on the first INCR.
	wsIPCounterTTL = 3600

	// Bun's websocket defaults (server.ts configures none of them; measured
	// against Bun 1.4.5): idleTimeout 120 s of silence in both directions
	// (a received frame or a sent message resets it; the ping itself does
	// not), one protocol ping 104 s into the silence (uWS pings
	// idleTimeout-16 s), then a hard close at 120 s (the client sees 1006).
	wsIdleTimeout = 120 * time.Second
	wsPingAfter   = 104 * time.Second
	// maxPayloadLength 16 MiB: one byte more closes with 1009.
	wsMaxPayload = 16 << 20
	// backpressureLimit 16 MiB with closeOnBackpressureLimit false: a send
	// while more than this is still queued is dropped, the socket stays open.
	wsBackpressureLimit = 16 << 20
)

// wsLinger bounds how long a server-initiated close (1009) keeps reading the
// client's remaining bytes, so the close frame is not lost to a RST. A
// variable only so tests can shorten it.
var wsLinger = 5 * time.Second

var wsUpgrader = websocket.Upgrader{
	// Bun's server.upgrade checks no Origin.
	CheckOrigin: func(*http.Request) bool { return true },
	// perMessageDeflate is off in Bun.
	EnableCompression: false,
	// server.upgrade() returned false → 500 "WebSocket upgrade failed".
	Error: func(w http.ResponseWriter, _ *http.Request, _ int, _ error) {
		httpx.PlainText(http.StatusInternalServerError, "WebSocket upgrade failed").WriteTo(w)
	},
}

// wsHub is the module state of ws.ts: connections, wsPerIp and the bridge.
type wsHub struct {
	mu    sync.Mutex
	conns map[string]map[*wsConn]struct{} // household id → open sockets

	ipMu  sync.Mutex
	perIP map[string]int // in-memory per-IP fallback (no Redis / Redis error)

	bridgeOnce sync.Once
	bridge     *pubsub.Bridge
}

var hub = &wsHub{conns: map[string]map[*wsConn]struct{}{}, perIP: map[string]int{}}

// bridgeFor returns the process's Redis bridge, created on first use (Deps is
// a process singleton, like the TS module imports).
func (h *wsHub) bridgeFor(d *httpx.Deps) *pubsub.Bridge {
	h.bridgeOnce.Do(func() { h.bridge = pubsub.New(d.Redis, h.fanoutLocal) })
	return h.bridge
}

// HandleWS answers every request whose path is /api/ws, any method, on both
// listeners. It runs BEFORE the router: no DDoS guard, no security headers,
// no timeout wrapper, and it owns w (it hijacks the connection). Order as in
// server.ts handleRequest: client IP → per-IP cap (429) → demo (503) →
// session with a household (401) → upgrade (500 on failure) → counter. On
// success it serves the socket until it closes.
func HandleWS(d *httpx.Deps, w http.ResponseWriter, r *http.Request) {
	ctx := context.WithoutCancel(r.Context())
	ip := middleware.ClientIP(r)
	if !canUpgrade(ctx, d, ip) {
		httpx.PlainText(http.StatusTooManyRequests, "Too many connections").WriteTo(w)
		return
	}

	// Live updates need a session lookup, which needs the database. Demo
	// mode has neither, so the upgrade is refused and the client polls.
	if d.Cfg.DemoMode {
		httpx.PlainText(http.StatusServiceUnavailable, "WebSocket disabled in demo mode").WriteTo(w)
		return
	}

	user, err := auth.GetSessionUser(ctx, d, r)
	if err != nil {
		// The TS async branch rejects outside any try/catch: Bun's own
		// production error response.
		log.Printf("[ws] session lookup failed: %v", err)
		(&httpx.Response{
			Status: http.StatusInternalServerError,
			Header: http.Header{"Content-Type": {"text/plain"}},
			Body:   []byte("Something went wrong!"),
		}).WriteTo(w)
		return
	}
	if user == nil || !user.HasHousehold() {
		httpx.PlainText(http.StatusUnauthorized, "Unauthorized").WriteTo(w)
		return
	}

	c, err := wsUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return // answered by wsUpgrader.Error, or the hijacked connection is gone
	}
	serveWS(ctx, d, c, *user.HouseholdID, ip)
}

// InitWS is initRedisPubSub: called once at startup (after migrations and
// the cleanup job, before Quickwit). No-op without Redis; an error is logged
// by the caller and leaves broadcasts local-only.
func InitWS(ctx context.Context, d *httpx.Deps) error {
	enabled, err := hub.bridgeFor(d).Start(ctx)
	if err != nil {
		return err
	}
	if enabled {
		log.Print("[ws] Redis pub/sub enabled (cross-pod broadcasts)")
	}
	return nil
}

// wsMessage is the socket message; field order is the wire format.
type wsMessage struct {
	Type    string `json:"type"`
	Payload any    `json:"payload"`
}

// Broadcast is broadcast(householdId, { type, payload }): deliver
// JSON.stringify({type, payload}) to the household's local sockets, then
// publish {podId, type, payload} on hh:<householdID> (also without any local
// socket). Fire-and-forget: it never blocks the caller on a socket or Redis.
// A nil payload is sent as null.
func Broadcast(d *httpx.Deps, householdID, msgType string, payload any) {
	msg, err := httpx.Marshal(wsMessage{Type: msgType, Payload: payload})
	if err != nil {
		log.Printf("[ws] cannot encode %s message: %v", msgType, err)
		return
	}
	hub.fanoutLocal(householdID, msg)
	hub.bridgeFor(d).Publish(householdID, msgType, payload)
}

// ---- per-IP counter -------------------------------------------------------

func wsIPKey(ip string) string { return "wsip:" + ip }

// canUpgrade: GET wsip:<ip> decides when the key exists (Number(v) < 5),
// else the in-memory count.
func canUpgrade(ctx context.Context, d *httpx.Deps, ip string) bool {
	if v, ok := d.Redis.Get(ctx, wsIPKey(ip)); ok {
		return config.JSNumber(v) < maxWSPerIP
	}
	hub.ipMu.Lock()
	defer hub.ipMu.Unlock()
	return hub.perIP[ip] < maxWSPerIP
}

// trackWsConnect: INCR (EXPIRE 3600 when it created the key), else in memory.
func trackWsConnect(ctx context.Context, d *httpx.Deps, ip string) {
	if n, ok := d.Redis.Incr(ctx, wsIPKey(ip)); ok {
		if n == 1 {
			d.Redis.Expire(ctx, wsIPKey(ip), wsIPCounterTTL)
		}
		return
	}
	hub.ipMu.Lock()
	hub.perIP[ip]++
	hub.ipMu.Unlock()
}

// trackWsDisconnect: DECR (the key stays at "0"), else in memory.
func trackWsDisconnect(ctx context.Context, d *httpx.Deps, ip string) {
	if _, ok := d.Redis.Decr(ctx, wsIPKey(ip)); ok {
		return
	}
	hub.ipMu.Lock()
	defer hub.ipMu.Unlock()
	if n, ok := hub.perIP[ip]; !ok || n-1 <= 0 {
		delete(hub.perIP, ip)
	} else {
		hub.perIP[ip] = n - 1
	}
}

// ---- connection registry ---------------------------------------------------

// addConnection registers the socket and takes a subscription reference.
func (h *wsHub) addConnection(d *httpx.Deps, c *wsConn) {
	h.mu.Lock()
	set, ok := h.conns[c.householdID]
	if !ok {
		set = map[*wsConn]struct{}{}
		h.conns[c.householdID] = set
	}
	set[c] = struct{}{}
	h.mu.Unlock()
	h.bridgeFor(d).Acquire(c.householdID)
}

// removeConnection unregisters the socket; the household's last socket
// releases the subscription (once, Q-W2).
func (h *wsHub) removeConnection(d *httpx.Deps, c *wsConn) {
	h.mu.Lock()
	set, ok := h.conns[c.householdID]
	empty := false
	if ok {
		delete(set, c)
		if len(set) == 0 {
			delete(h.conns, c.householdID)
			empty = true
		}
	}
	h.mu.Unlock()
	if empty {
		h.bridgeFor(d).Release(c.householdID)
	}
}

// fanoutLocal queues msg on every local socket of the household.
func (h *wsHub) fanoutLocal(householdID string, msg []byte) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.conns[householdID] {
		c.send(msg)
	}
}

// ---- one socket --------------------------------------------------------------

// wsConn is one open socket. The reader runs on the HandleWS goroutine; a
// writer goroutine sends queued messages and the idle ping. The queue is
// guarded by mu; lastActive is written by both and read by the writer.
type wsConn struct {
	c           *websocket.Conn
	householdID string

	mu      sync.Mutex
	queue   [][]byte
	pending int  // queued bytes (Bun's bufferedAmount)
	closed  bool // no more sends accepted

	wake       chan struct{} // capacity 1: queue became non-empty
	done       chan struct{} // closed once by close()
	lastActive atomic.Int64  // unix nanos of the last received frame or sent message
}

func serveWS(ctx context.Context, d *httpx.Deps, c *websocket.Conn, householdID, ip string) {
	conn := &wsConn{c: c, householdID: householdID, wake: make(chan struct{}, 1), done: make(chan struct{})}
	conn.touch()
	hub.addConnection(d, conn)
	trackWsConnect(ctx, d, ip)

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		conn.writeLoop()
	}()

	err := conn.readLoop()

	conn.close() // stops the writer and further sends
	if errors.Is(err, websocket.ErrReadLimit) {
		// gorilla already sent close 1009; read on so the client's
		// remaining bytes do not turn our close into a RST.
		conn.linger()
	}
	_ = c.NetConn().Close() // the socket is finished either way; unblocks a stuck write
	wg.Wait()
	hub.removeConnection(d, conn)
	trackWsDisconnect(ctx, d, ip)
}

// touch restarts the idle timeout (Bun resets it on every received frame and
// every sent message). After close() it does nothing, so a late reader or
// writer cannot replace linger's short read deadline (mu orders the two).
func (w *wsConn) touch() {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed {
		return
	}
	w.lastActive.Store(time.Now().UnixNano())
	_ = w.c.SetReadDeadline(time.Now().Add(wsIdleTimeout)) // only fails on a closed connection
}

// isClosed reports whether close() ran.
func (w *wsConn) isClosed() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.closed
}

// writeFailed handles a failed write. ErrCloseSent means the reader side has
// already sent a close frame (1009, or the reply to the client's close) and
// tears the socket down itself; after close() teardown is serveWS's job too.
// Only an unexpected failure closes the network connection, to unblock the
// reader.
func (w *wsConn) writeFailed(err error) {
	if errors.Is(err, websocket.ErrCloseSent) || w.isClosed() {
		return
	}
	_ = w.c.NetConn().Close()
}

// readLoop is the message handler; it returns on close, error, read limit
// or 120 s of silence (the read deadline, see touch).
func (w *wsConn) readLoop() error {
	w.c.SetReadLimit(wsMaxPayload)
	defaultPing := w.c.PingHandler()
	w.c.SetPingHandler(func(data string) error {
		w.touch()
		return defaultPing(data)
	})
	w.c.SetPongHandler(func(string) error {
		w.touch()
		return nil
	})
	for {
		_, data, err := w.c.ReadMessage()
		if err != nil {
			return err
		}
		w.touch()
		if isPing(data) {
			w.send([]byte(`{"type":"PONG"}`))
		}
	}
}

// isPing is JSON.parse(message).type === 'PING'; anything else (invalid
// JSON, null, arrays, other types) is ignored. Binary frames are decoded as
// UTF-8 text first, as Buffer.toString() does.
func isPing(data []byte) bool {
	var obj map[string]any
	if err := json.Unmarshal(data, &obj); err != nil || obj == nil {
		return false
	}
	t, ok := obj["type"].(string)
	return ok && t == "PING"
}

// send is ws.send(data): queue a text frame; dropped once the socket is
// closed or more than the backpressure limit is still queued.
func (w *wsConn) send(msg []byte) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed || w.pending > wsBackpressureLimit {
		return
	}
	w.queue = append(w.queue, msg)
	w.pending += len(msg)
	select {
	case w.wake <- struct{}{}:
	default:
	}
}

func (w *wsConn) pop() []byte {
	w.mu.Lock()
	defer w.mu.Unlock()
	if len(w.queue) == 0 {
		return nil
	}
	msg := w.queue[0]
	w.queue[0] = nil
	w.queue = w.queue[1:]
	w.pending -= len(msg)
	return msg
}

func (w *wsConn) close() {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed {
		return
	}
	w.closed = true
	w.queue = nil
	w.pending = 0
	close(w.done)
}

// writeLoop sends queued messages in order and the idle ping; it exits when
// the socket is closed. A failed write closes the network connection, which
// ends the reader.
func (w *wsConn) writeLoop() {
	timer := time.NewTimer(wsPingAfter)
	defer timer.Stop()
	var pingedFor int64 // lastActive value the ping was sent for (one ping per silence)
	for {
		select {
		case <-w.done:
			return
		case <-w.wake:
			for msg := w.pop(); msg != nil; msg = w.pop() {
				_ = w.c.SetWriteDeadline(time.Now().Add(wsIdleTimeout))
				if err := w.c.WriteMessage(websocket.TextMessage, msg); err != nil {
					w.writeFailed(err)
					return
				}
				w.touch()
			}
		case now := <-timer.C:
			last := w.lastActive.Load()
			due := time.Unix(0, last).Add(wsPingAfter)
			if now.Before(due) {
				timer.Reset(due.Sub(now))
				continue
			}
			if pingedFor != last {
				pingedFor = last
				if err := w.c.WriteControl(websocket.PingMessage, nil, now.Add(wsIdleTimeout)); err != nil {
					w.writeFailed(err)
					return
				}
			}
			// The read deadline closes the socket at 120 s; check again
			// later in case a frame arrives first.
			timer.Reset(wsPingAfter)
		}
	}
}

// linger discards what the client still sends after our close frame, until
// it closes or wsLinger passes.
func (w *wsConn) linger() {
	nc := w.c.NetConn()
	deadline := time.Now().Add(wsLinger)
	_ = nc.SetReadDeadline(deadline) // best effort; Close follows anyway
	_, _ = io.Copy(io.Discard, nc)   // ends on EOF, error or the deadline
}

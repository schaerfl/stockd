// Package pubsub is the cross-pod WebSocket bridge over Redis pub/sub, the
// Redis half of src/api/routes/ws.ts (initRedisPubSub, ensureSubscribed,
// maybeUnsubscribe, onRedisMessage and the publish in broadcast).
//
// Bun and Go pods share one Redis during a rolling deploy, so the wire format
// is byte-identical to Bun's: every broadcast is published on the channel
// hh:<householdId> as {"podId":"<uuid v4>","type":T,"payload":P} (fields in
// this order), and a received envelope is delivered to the local sockets as
// {"type":T,"payload":P} unless it carries this process's own podId.
//
// Subscriptions follow the Bun mechanism: SUBSCRIBE hh:<id> when the first
// local socket of a household connects, UNSUBSCRIBE when its last local
// socket closes. The reference count is per socket: Acquire for every socket
// that opens, Release for every socket that closes, whatever the close path
// (fixed after the Go port, 2026-12: Bun released once per household, so a
// household that ever had two sockets stayed subscribed, Q-W2).
package pubsub

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"sort"
	"strconv"
	"strings"
	"sync"

	"github.com/schaerfl/stockd/backend/internal/config"
	"github.com/schaerfl/stockd/backend/internal/httpx"
	"github.com/schaerfl/stockd/backend/internal/redisx"
)

// ChannelPrefix is the household channel prefix (`hh:${householdId}`).
const ChannelPrefix = "hh:"

// Channel returns the pub/sub channel of a household.
func Channel(householdID string) string { return ChannelPrefix + householdID }

// DeliverFunc hands a ready-to-send WebSocket text message to the local
// sockets of a household (fanoutLocal).
type DeliverFunc func(householdID string, msg []byte)

// Bridge publishes local broadcasts and fans other pods' messages out to the
// local sockets. Safe for concurrent use. A Bridge whose Redis client is
// disabled publishes and subscribes nothing.
type Bridge struct {
	podID   string
	rc      *redisx.Client
	deliver DeliverFunc

	pub serial // PUBLISH commands, in broadcast order
	ops serial // SUBSCRIBE / UNSUBSCRIBE, in connect / close order

	// mu guards sub, ctx, counts and retry.
	mu     sync.Mutex
	sub    subscriber      // the dedicated subscriber connection; nil until Start succeeded (TS: subscriber)
	ctx    context.Context // Start's context, used for the subscription commands
	counts map[string]int  // subscriptionCount: household id → open local sockets
	retry  map[string]bool // households whose SUBSCRIBE failed: the next Acquire sends it again
}

// subscriber is the part of *redis.PubSub the reference count drives (an
// interface so tests can record the commands).
type subscriber interface {
	Subscribe(ctx context.Context, channels ...string) error
	Unsubscribe(ctx context.Context, channels ...string) error
}

// New returns a bridge with a fresh UUID v4 pod id (one per process in
// practice: the routes package creates a single bridge).
func New(rc *redisx.Client, deliver DeliverFunc) *Bridge {
	return &Bridge{podID: newUUIDv4(), rc: rc, deliver: deliver, counts: map[string]int{}, retry: map[string]bool{}}
}

// PodID is the id stamped on every envelope this bridge publishes.
func (b *Bridge) PodID() string { return b.podID }

// Start is initRedisPubSub: open the dedicated subscriber connection and
// start receiving. It returns (false, nil) without Redis (no-op), (true, nil)
// once the subscriber is connected, and an error when the connection fails;
// the bridge then stays local-only for the life of the process, like Bun.
// The receive goroutines stop when ctx is cancelled.
func (b *Bridge) Start(ctx context.Context) (bool, error) {
	raw := b.rc.Raw()
	if raw == nil {
		return false, nil
	}
	ps := raw.Subscribe(ctx)
	// redis.duplicate() connects eagerly; PING forces the dial here.
	if err := ps.Ping(ctx); err != nil {
		_ = ps.Close() // the connection failed; nothing left to release
		return false, fmt.Errorf("subscriber connection: %w", err)
	}

	b.mu.Lock()
	b.sub = ps
	b.ctx = ctx
	b.mu.Unlock()

	msgs := ps.Channel()
	go func() {
		<-ctx.Done()
		b.mu.Lock()
		b.sub = nil
		b.mu.Unlock()
		_ = ps.Close() // shutting down; closing also ends the Channel goroutines
	}()
	go func() {
		for m := range msgs { // closed by go-redis after ps.Close()
			b.HandleMessage(m.Channel, m.Payload)
		}
	}()
	return true, nil
}

// Acquire is ensureSubscribed, called for every socket that opens: the
// household's first socket subscribes to hh:<id>. Every Acquire must be
// paired with exactly one Release.
func (b *Bridge) Acquire(householdID string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.sub == nil {
		return
	}
	b.counts[householdID]++
	if b.counts[householdID] != 1 && !b.retry[householdID] {
		return
	}
	delete(b.retry, householdID)
	sub, ctx := b.sub, b.ctx
	b.ops.do(func() {
		if err := sub.Subscribe(ctx, Channel(householdID)); err != nil {
			// The next socket of the household retries.
			b.mu.Lock()
			if b.counts[householdID] > 0 {
				b.retry[householdID] = true
			}
			b.mu.Unlock()
			log.Printf("[ws] Failed to subscribe to %s: %v", Channel(householdID), err)
		}
	})
}

// Release is maybeUnsubscribe, called for every socket that closes: the
// household's last socket unsubscribes from hh:<id>. A Release without a
// matching Acquire (a socket opened before Start) changes nothing.
func (b *Bridge) Release(householdID string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.sub == nil {
		return
	}
	count, ok := b.counts[householdID]
	if !ok {
		return
	}
	if count > 1 {
		b.counts[householdID] = count - 1
		return
	}
	delete(b.counts, householdID)
	delete(b.retry, householdID)
	sub, ctx := b.sub, b.ctx
	b.ops.do(func() {
		// Errors are ignored, as in Bun: the channel is cleaned up on reconnect.
		_ = sub.Unsubscribe(ctx, Channel(householdID))
	})
}

// envelope is the published JSON; field order is the wire format.
type envelope struct {
	PodID   string `json:"podId"`
	Type    string `json:"type"`
	Payload any    `json:"payload"`
}

// EncodeEnvelope is JSON.stringify({ podId, type, payload }).
func EncodeEnvelope(podID, msgType string, payload any) ([]byte, error) {
	return httpx.Marshal(envelope{PodID: podID, Type: msgType, Payload: payload})
}

// Publish publishes a broadcast on hh:<householdID> (redisPublish). It never
// blocks the caller: commands are sent in call order by a background worker
// and failures are swallowed (logged once by redisx). No-op without Redis.
// Publishing does not depend on Start or on local sockets.
func (b *Bridge) Publish(householdID, msgType string, payload any) {
	if !b.rc.Enabled() {
		return
	}
	env, err := EncodeEnvelope(b.podID, msgType, payload)
	if err != nil {
		log.Printf("[ws] cannot encode %s envelope: %v", msgType, err)
		return
	}
	channel := Channel(householdID)
	b.pub.do(func() { b.rc.Publish(context.Background(), channel, string(env)) })
}

// HandleMessage is onRedisMessage: deliver another pod's envelope to the
// local sockets of the channel's household.
func (b *Bridge) HandleMessage(channel, message string) {
	msg, ok := LocalMessage(b.podID, message)
	if !ok || !strings.HasPrefix(channel, ChannelPrefix) {
		return
	}
	b.deliver(strings.TrimPrefix(channel, ChannelPrefix), msg)
}

// LocalMessage turns a received envelope into the message for the local
// sockets: JSON.stringify({ type: envelope.type, payload: envelope.payload }).
// ok is false when the envelope must be dropped: not JSON, JSON null (the TS
// property access throws), or podId equal to ownPodID. Like JS:
//   - a missing type or payload key is left out of the result;
//   - a missing or non-string podId is not "own";
//   - a JSON value that is not an object (array, string, number, boolean)
//     has neither key and yields {};
//   - type and payload are re-serialised as JSON.stringify would (key order,
//     number formatting, string escapes), whatever the sender's formatting.
func LocalMessage(ownPodID, message string) ([]byte, bool) {
	v, err := parseOrdered([]byte(message))
	if err != nil {
		return nil, false
	}
	if v.kind == kindNull {
		return nil, false
	}
	var typ, payload *jsValue
	if v.kind == kindObject {
		if p := v.member("podId"); p != nil && p.kind == kindString && p.str == ownPodID {
			return nil, false
		}
		typ, payload = v.member("type"), v.member("payload")
	}
	var buf bytes.Buffer
	buf.WriteByte('{')
	if typ != nil {
		buf.WriteString(`"type":`)
		if err := typ.encode(&buf); err != nil {
			return nil, false
		}
	}
	if payload != nil {
		if typ != nil {
			buf.WriteByte(',')
		}
		buf.WriteString(`"payload":`)
		if err := payload.encode(&buf); err != nil {
			return nil, false
		}
	}
	buf.WriteByte('}')
	return buf.Bytes(), true
}

// ---- ordered JSON (JSON.parse → JSON.stringify) --------------------------

type jsKind int

const (
	kindNull jsKind = iota
	kindBool
	kindNumber
	kindString
	kindArray
	kindObject
)

type jsMember struct {
	key string
	val *jsValue
}

// jsValue is a parsed JSON value that keeps what JSON.stringify needs: the
// object property order of a JS object built by JSON.parse.
type jsValue struct {
	kind    jsKind
	b       bool
	num     float64
	str     string
	items   []*jsValue
	members []jsMember // JS property order (see addMember)
}

func (v *jsValue) member(key string) *jsValue {
	for _, m := range v.members {
		if m.key == key {
			return m.val
		}
	}
	return nil
}

// addMember is CreateDataProperty as JSON.parse uses it: a repeated key
// keeps its first position and takes the last value.
func (v *jsValue) addMember(key string, val *jsValue) {
	for i := range v.members {
		if v.members[i].key == key {
			v.members[i].val = val
			return
		}
	}
	v.members = append(v.members, jsMember{key: key, val: val})
}

// orderedMembers is the JS own-property order: array-index keys ascending
// first, then the other keys in insertion order.
func (v *jsValue) orderedMembers() []jsMember {
	var idx, rest []jsMember
	for _, m := range v.members {
		if _, ok := arrayIndex(m.key); ok {
			idx = append(idx, m)
		} else {
			rest = append(rest, m)
		}
	}
	sort.SliceStable(idx, func(i, j int) bool {
		a, _ := arrayIndex(idx[i].key)
		b, _ := arrayIndex(idx[j].key)
		return a < b
	})
	return append(idx, rest...)
}

// arrayIndex reports whether key is a canonical array index (0 … 2^32-2).
func arrayIndex(key string) (uint64, bool) {
	if key == "" || len(key) > 10 || (len(key) > 1 && key[0] == '0') {
		return 0, false
	}
	for i := 0; i < len(key); i++ {
		if key[i] < '0' || key[i] > '9' {
			return 0, false
		}
	}
	n, err := strconv.ParseUint(key, 10, 64)
	if err != nil || n > math.MaxUint32-1 {
		return 0, false
	}
	return n, true
}

var errTrailing = errors.New("unexpected data after JSON value")

// parseOrdered is JSON.parse keeping object property order.
func parseOrdered(raw []byte) (*jsValue, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	v, err := decodeValue(dec)
	if err != nil {
		return nil, err
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return nil, errTrailing
	}
	return v, nil
}

func decodeValue(dec *json.Decoder) (*jsValue, error) {
	tok, err := dec.Token()
	if err != nil {
		return nil, err
	}
	switch t := tok.(type) {
	case nil:
		return &jsValue{kind: kindNull}, nil
	case bool:
		return &jsValue{kind: kindBool, b: t}, nil
	case string:
		return &jsValue{kind: kindString, str: t}, nil
	case json.Number:
		f, err := strconv.ParseFloat(string(t), 64)
		if err != nil && !errors.Is(err, strconv.ErrRange) {
			return nil, err
		}
		return &jsValue{kind: kindNumber, num: f}, nil // ErrRange: ±Inf or ±0, as JSON.parse
	case json.Delim:
		switch t {
		case '[':
			v := &jsValue{kind: kindArray}
			for dec.More() {
				item, err := decodeValue(dec)
				if err != nil {
					return nil, err
				}
				v.items = append(v.items, item)
			}
			if _, err := dec.Token(); err != nil { // ']'
				return nil, err
			}
			return v, nil
		case '{':
			v := &jsValue{kind: kindObject}
			for dec.More() {
				keyTok, err := dec.Token()
				if err != nil {
					return nil, err
				}
				key, ok := keyTok.(string)
				if !ok {
					return nil, fmt.Errorf("object key is %T", keyTok)
				}
				val, err := decodeValue(dec)
				if err != nil {
					return nil, err
				}
				v.addMember(key, val)
			}
			if _, err := dec.Token(); err != nil { // '}'
				return nil, err
			}
			return v, nil
		}
	}
	return nil, fmt.Errorf("unexpected JSON token %v", tok)
}

// encode is JSON.stringify of the value.
func (v *jsValue) encode(buf *bytes.Buffer) error {
	switch v.kind {
	case kindNull:
		buf.WriteString("null")
	case kindBool:
		buf.WriteString(strconv.FormatBool(v.b))
	case kindNumber:
		if math.IsInf(v.num, 0) || math.IsNaN(v.num) {
			buf.WriteString("null") // JSON.stringify(Infinity)
		} else {
			buf.WriteString(config.FormatJSNumber(v.num))
		}
	case kindString:
		s, err := httpx.Marshal(v.str)
		if err != nil {
			return err
		}
		buf.Write(s)
	case kindArray:
		buf.WriteByte('[')
		for i, item := range v.items {
			if i > 0 {
				buf.WriteByte(',')
			}
			if err := item.encode(buf); err != nil {
				return err
			}
		}
		buf.WriteByte(']')
	case kindObject:
		buf.WriteByte('{')
		for i, m := range v.orderedMembers() {
			if i > 0 {
				buf.WriteByte(',')
			}
			k, err := httpx.Marshal(m.key)
			if err != nil {
				return err
			}
			buf.Write(k)
			buf.WriteByte(':')
			if err := m.val.encode(buf); err != nil {
				return err
			}
		}
		buf.WriteByte('}')
	}
	return nil
}

// ---- helpers ---------------------------------------------------------------

// serial runs functions one at a time, in submission order, on a worker
// goroutine that exists only while work is pending (it exits when the queue
// is empty). Unbounded, like the Bun client's command queue.
type serial struct {
	mu      sync.Mutex
	queue   []func()
	running bool
}

func (s *serial) do(f func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.queue = append(s.queue, f)
	if !s.running {
		s.running = true
		go s.run()
	}
}

func (s *serial) run() {
	for {
		s.mu.Lock()
		if len(s.queue) == 0 {
			s.running = false
			s.queue = nil
			s.mu.Unlock()
			return
		}
		f := s.queue[0]
		s.queue[0] = nil
		s.queue = s.queue[1:]
		s.mu.Unlock()
		f()
	}
}

// newUUIDv4 is crypto.randomUUID().
func newUUIDv4() string {
	var u [16]byte
	if _, err := rand.Read(u[:]); err != nil {
		panic("pubsub: crypto/rand failed: " + err.Error()) // never fails on supported platforms
	}
	u[6] = u[6]&0x0f | 0x40
	u[8] = u[8]&0x3f | 0x80
	h := hex.EncodeToString(u[:])
	return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:32]
}

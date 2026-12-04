// Package redisx is the optional Redis layer, a port of src/api/lib/redis.ts.
//
// Redis NEVER owns data (MySQL is the source of truth) and is NEVER required:
// without REDIS_URL, in demo mode, or while Redis is unreachable, every helper
// is a no-op or reports "no value" and callers take the pre-Redis path. The
// first failure is logged once per process; later failures are silent.
//
// Bun and Go pods share one Redis during a rolling deploy, so every command is
// sent with the same key, value and TTL argument text the Bun client sends
// (TTLs are rendered with JavaScript number formatting).
package redisx

import (
	"context"
	"errors"
	"log"
	"net"
	"sync"
	"sync/atomic"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/schaerfl/stockd/backend/internal/config"
)

// Timeouts keep an unreachable Redis from stalling requests. After a
// connection-level failure the client is considered down for downBackoff:
// reads, counters, sets and PUBLISH fail soft immediately instead of waiting
// for a dial. DEL, SCAN, GetForInvalidation (cache invalidation) and DECR
// (undoing an earlier INCR) are always attempted.
const (
	dialTimeout = 1 * time.Second
	ioTimeout   = 1 * time.Second
	downBackoff = 2 * time.Second
)

// QueryCacheTTL is the TTL in seconds of cached GET responses (cache:<hh>:<name>).
const QueryCacheTTL = 60

// Client wraps a go-redis client. The zero value and a nil *Client are valid
// and behave like "Redis disabled". Safe for concurrent use.
type Client struct {
	rdb       *redis.Client
	logOnce   sync.Once
	downUntil atomic.Int64 // unix nanos; 0 = up
}

// New returns a client for url. It returns a disabled client when url is
// empty, demo mode is on, or the URL cannot be parsed (logged once).
// No connection is made until the first command.
func New(url string, demo bool) *Client {
	c := &Client{}
	if demo || url == "" {
		return c
	}
	opts, err := redis.ParseURL(url)
	if err != nil {
		c.logFailure("Client init", err)
		return c
	}
	opts.DialTimeout = dialTimeout
	opts.ReadTimeout = ioTimeout
	opts.WriteTimeout = ioTimeout
	opts.PoolTimeout = ioTimeout
	opts.MaxRetries = -1 // no retries: fail soft at once, like a rejected Bun command
	opts.Protocol = 2
	opts.DisableIdentity = true
	c.rdb = redis.NewClient(opts)
	return c
}

// Enabled reports whether a Redis URL is configured (not whether it is up).
func (c *Client) Enabled() bool { return c != nil && c.rdb != nil }

// Raw exposes the underlying go-redis client for features the helpers do not
// cover (pub/sub subscriptions). Nil when disabled. Callers must apply the
// same fail-soft rules and report failures through LogFailure.
func (c *Client) Raw() *redis.Client {
	if c == nil {
		return nil
	}
	return c.rdb
}

// Close closes the connection pool.
func (c *Client) Close() error {
	if !c.Enabled() {
		return nil
	}
	return c.rdb.Close()
}

// LogFailure logs the first Redis failure of the process; later calls are
// silent. Never pass values (session ids) in context, only command and key
// pattern text.
func (c *Client) LogFailure(op string, err error) { c.logFailure(op, err) }

func (c *Client) logFailure(op string, err error) {
	c.logOnce.Do(func() {
		log.Printf("[redis] %s failed — Redis features degrade to pre-Redis behavior. Further failures this process are not logged. %v", op, err)
	})
}

// always returns the client for commands that must be attempted even during
// the back-off (DEL, SCAN): cache invalidations are never skipped, as in Bun,
// which had no back-off. They stay bounded by the 1 s timeouts.
func (c *Client) always() *redis.Client {
	if !c.Enabled() {
		return nil
	}
	return c.rdb
}

// usable returns the client when reads, counters and sets should be
// attempted: not during the back-off after a connection failure.
func (c *Client) usable() *redis.Client {
	if !c.Enabled() {
		return nil
	}
	if until := c.downUntil.Load(); until != 0 && time.Now().UnixNano() < until {
		return nil
	}
	return c.rdb
}

// fail records a failure: logs once and, for connection-level errors, marks
// Redis down for a short backoff.
func (c *Client) fail(op string, err error) {
	c.logFailure(op, err)
	var netErr net.Error
	if errors.As(err, &netErr) || errors.Is(err, redis.ErrPoolTimeout) || errors.Is(err, redis.ErrClosed) ||
		errors.Is(err, context.DeadlineExceeded) {
		c.downUntil.Store(time.Now().Add(downBackoff).UnixNano())
	}
}

func ttlArg(ttlSecs float64) string { return config.FormatJSNumber(ttlSecs) }

// Get returns the value and true, or ("", false) when the key is missing,
// Redis is off or the command failed (TS: string | null).
func (c *Client) Get(ctx context.Context, key string) (string, bool) {
	return c.get(ctx, c.usable(), key)
}

func (c *Client) get(ctx context.Context, r *redis.Client, key string) (string, bool) {
	if r == nil {
		return "", false
	}
	v, err := r.Get(ctx, key).Result()
	if err != nil {
		if !errors.Is(err, redis.Nil) {
			c.fail("GET", err)
		}
		return "", false
	}
	return v, true
}

// GetForInvalidation is Get without the back-off: cache invalidation must
// read entries (InvalidateUserSessionCache) even right after a failure, as
// Bun did. Bounded by the 1 s timeouts.
func (c *Client) GetForInvalidation(ctx context.Context, key string) (string, bool) {
	return c.get(ctx, c.always(), key)
}

// SetEx runs SET key value EX ttl. Failures are swallowed.
func (c *Client) SetEx(ctx context.Context, key string, ttlSecs float64, value string) {
	r := c.usable()
	if r == nil {
		return
	}
	if err := r.Do(ctx, "SET", key, value, "EX", ttlArg(ttlSecs)).Err(); err != nil {
		c.fail("SET", err)
	}
}

// SetNXEx runs SET key value EX ttl NX. It returns (true, true) when the key
// was set, (false, true) when it already existed and (false, false) when Redis
// is off or failed (TS: true | false | null). Callers throttling a write must
// treat ok == false as "not throttled".
func (c *Client) SetNXEx(ctx context.Context, key string, ttlSecs float64, value string) (set bool, ok bool) {
	r := c.usable()
	if r == nil {
		return false, false
	}
	res, err := r.Do(ctx, "SET", key, value, "EX", ttlArg(ttlSecs), "NX").Result()
	if err != nil {
		if errors.Is(err, redis.Nil) { // NX not satisfied: nil reply
			return false, true
		}
		c.fail("SET NX", err)
		return false, false
	}
	s, _ := res.(string) // "OK" on success; anything else counts as not set, as in TS
	return s == "OK", true
}

// Del deletes keys. No-op without keys or Redis.
func (c *Client) Del(ctx context.Context, keys ...string) {
	r := c.always()
	if r == nil || len(keys) == 0 {
		return
	}
	if err := r.Del(ctx, keys...).Err(); err != nil {
		c.fail("DEL", err)
	}
}

// Incr increments a counter: (value, true), or (0, false) when Redis is off or
// failed (caller falls back to in-memory counting).
func (c *Client) Incr(ctx context.Context, key string) (int64, bool) {
	r := c.usable()
	if r == nil {
		return 0, false
	}
	n, err := r.Incr(ctx, key).Result()
	if err != nil {
		c.fail("INCR", err)
		return 0, false
	}
	return n, true
}

// Decr decrements a counter, same contract as Incr.
func (c *Client) Decr(ctx context.Context, key string) (int64, bool) {
	r := c.always() // no back-off: a skipped DECR would leave an earlier INCR (wsip:<ip>) counted for up to its TTL
	if r == nil {
		return 0, false
	}
	n, err := r.Decr(ctx, key).Result()
	if err != nil {
		c.fail("DECR", err)
		return 0, false
	}
	return n, true
}

// Expire runs EXPIRE key ttl. Failures are swallowed.
func (c *Client) Expire(ctx context.Context, key string, ttlSecs float64) {
	r := c.usable()
	if r == nil {
		return
	}
	if err := r.Do(ctx, "EXPIRE", key, ttlArg(ttlSecs)).Err(); err != nil {
		c.fail("EXPIRE", err)
	}
}

// TTL returns the raw TTL reply in seconds (-2 missing, -1 no expiry) and true,
// or (0, false) when Redis is off or failed.
func (c *Client) TTL(ctx context.Context, key string) (int64, bool) {
	r := c.usable()
	if r == nil {
		return 0, false
	}
	n, err := r.Do(ctx, "TTL", key).Int64()
	if err != nil {
		c.fail("TTL", err)
		return 0, false
	}
	return n, true
}

// Publish publishes message on channel. Failures are swallowed.
func (c *Client) Publish(ctx context.Context, channel, message string) {
	r := c.usable()
	if r == nil {
		return
	}
	if err := r.Publish(ctx, channel, message).Err(); err != nil {
		c.fail("PUBLISH", err)
	}
}

// scan walks SCAN cursor MATCH pattern COUNT 100 and calls fn per batch.
func (c *Client) scan(ctx context.Context, r *redis.Client, pattern string, fn func([]string) error) error {
	var cursor uint64
	for {
		keys, next, err := r.Scan(ctx, cursor, pattern, 100).Result()
		if err != nil {
			return err
		}
		if len(keys) > 0 {
			if err := fn(keys); err != nil {
				return err
			}
		}
		cursor = next
		if cursor == 0 {
			return nil
		}
	}
}

// ScanDel deletes every key matching pattern (SCAN … COUNT 100 + DEL per batch).
func (c *Client) ScanDel(ctx context.Context, pattern string) {
	r := c.always()
	if r == nil {
		return
	}
	err := c.scan(ctx, r, pattern, func(keys []string) error { return r.Del(ctx, keys...).Err() })
	if err != nil {
		c.fail("SCAN/DEL", err)
	}
}

// ScanKeys returns every key matching pattern; empty without Redis or on
// failure (keys collected before a failure are still returned, as in TS).
func (c *Client) ScanKeys(ctx context.Context, pattern string) []string {
	r := c.always()
	if r == nil {
		return nil
	}
	var all []string
	err := c.scan(ctx, r, pattern, func(keys []string) error {
		all = append(all, keys...)
		return nil
	})
	if err != nil {
		c.fail("SCAN", err)
	}
	return all
}

// InvalidateQueryCache drops every cached query result of a household
// (cache:<householdID>:*). Call at mutation sites.
func (c *Client) InvalidateQueryCache(ctx context.Context, householdID string) {
	c.ScanDel(ctx, "cache:"+householdID+":*")
}

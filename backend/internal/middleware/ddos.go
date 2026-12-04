package middleware

import (
	"context"
	"math"
	"net/http"
	"sync"
	"time"

	"github.com/schaerfl/stockd/backend/internal/config"
	"github.com/schaerfl/stockd/backend/internal/httpx"
	"github.com/schaerfl/stockd/backend/internal/redisx"
)

// windowMs is the fixed DDoS window: RATE_LIMIT_RPS counts per 60 s, not per
// second.
const windowMs = 60_000

type ddosEntry struct {
	count       int
	windowStart float64 // unix ms
}

// DDoSGuard is ddosGuard from ddos.ts: a fixed 60 s window per client IP and a
// block of RATE_LIMIT_BLOCK_SECS once the window count exceeds
// RATE_LIMIT_RPS. With Redis the state is rl:<ip> / block:<ip> (shared with
// Bun pods); without Redis, or when a Redis call fails, it falls back to the
// in-memory maps, exactly like the TS guard.
type DDoSGuard struct {
	maxRPS    float64
	blockSecs float64
	redis     *redisx.Client
	now       func() float64 // unix ms, as Date.now()

	mu      sync.Mutex // guards counts and blocked
	counts  map[string]*ddosEntry
	blocked map[string]float64 // ip → block-until unix ms
}

// NewDDoSGuard builds the guard from RATE_LIMIT_RPS / RATE_LIMIT_BLOCK_SECS.
func NewDDoSGuard(cfg *config.Config, rc *redisx.Client) *DDoSGuard {
	return &DDoSGuard{
		maxRPS:    cfg.RateLimitRPS,
		blockSecs: cfg.RateLimitBlockSecs,
		redis:     rc,
		now:       func() float64 { return float64(time.Now().UnixMilli()) },
		counts:    map[string]*ddosEntry{},
		blocked:   map[string]float64{},
	}
}

// RunCleanup drops stale in-memory entries every 10 minutes until ctx ends.
func (g *DDoSGuard) RunCleanup(ctx context.Context) {
	t := time.NewTicker(10 * time.Minute)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			g.cleanup()
		}
	}
}

func (g *DDoSGuard) cleanup() {
	now := g.now()
	g.mu.Lock()
	defer g.mu.Unlock()
	for ip, until := range g.blocked {
		if now >= until {
			delete(g.blocked, ip)
		}
	}
	for ip, e := range g.counts {
		if now-e.windowStart > windowMs*2 {
			delete(g.counts, ip)
		}
	}
}

func tooMany(retryAfter string) *httpx.Response {
	return httpx.PlainText(http.StatusTooManyRequests, "Too Many Requests").WithHeader("Retry-After", retryAfter)
}

// Check returns the 429 response for a blocked client, or nil to continue.
// The 429 carries only Content-Type and Retry-After (no security headers).
func (g *DDoSGuard) Check(ctx context.Context, ip string) *httpx.Response {
	blockKey, rlKey := "block:"+ip, "rl:"+ip

	if _, ok := g.redis.Get(ctx, blockKey); ok {
		ttl, ok := g.redis.TTL(ctx, blockKey)
		if ok && ttl > 0 {
			return tooMany(config.FormatJSNumber(float64(ttl)))
		}
		return tooMany(config.FormatJSNumber(g.blockSecs))
	}

	if count, ok := g.redis.Incr(ctx, rlKey); ok {
		if count == 1 {
			g.redis.Expire(ctx, rlKey, math.Ceil(windowMs/1000))
		}
		if float64(count) > g.maxRPS {
			g.redis.SetEx(ctx, blockKey, g.blockSecs, "1")
			g.redis.Del(ctx, rlKey)
			return tooMany(config.FormatJSNumber(g.blockSecs))
		}
		return nil
	}

	// No Redis or Redis error: in-memory fallback.
	now := g.now()
	g.mu.Lock()
	defer g.mu.Unlock()

	// `blockUntil && now < blockUntil`: 0 and NaN are falsy.
	if until, ok := g.blocked[ip]; ok && until != 0 && !math.IsNaN(until) && now < until {
		return tooMany(config.FormatJSNumber(math.Ceil((until - now) / 1000)))
	}

	e, ok := g.counts[ip]
	if !ok {
		e = &ddosEntry{windowStart: now}
	}
	if now-e.windowStart > windowMs {
		e.count = 1
		e.windowStart = now
	} else {
		e.count++
	}
	g.counts[ip] = e

	if float64(e.count) > g.maxRPS {
		g.blocked[ip] = now + g.blockSecs*1000
		delete(g.counts, ip)
		return tooMany(config.FormatJSNumber(g.blockSecs))
	}
	return nil
}

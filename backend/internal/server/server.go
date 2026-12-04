// Package server is server.ts + router.ts: startup sequence, the two
// listeners (443 TLS, 80 plain; PORT is ignored), the request pipeline and
// route dispatch, static frontend serving and the daily cleanup job.
package server

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"sync"
	"time"

	"github.com/schaerfl/stockd/backend/internal/config"
	"github.com/schaerfl/stockd/backend/internal/db"
	"github.com/schaerfl/stockd/backend/internal/demo"
	"github.com/schaerfl/stockd/backend/internal/httpx"
	"github.com/schaerfl/stockd/backend/internal/middleware"
	"github.com/schaerfl/stockd/backend/internal/redisx"
	"github.com/schaerfl/stockd/backend/internal/routes"
)

// Server is one stockd process: both listeners share it (same router, same
// in-memory state).
type Server struct {
	deps    *httpx.Deps
	ddos    *middleware.DDoSGuard
	timeout time.Duration
	started time.Time
}

// New builds the server and its dependencies. It does not connect anywhere.
func New(cfg *config.Config) (*Server, error) {
	deps, err := NewDeps(cfg)
	if err != nil {
		return nil, err
	}
	middleware.SetTrustedProxies(cfg.TrustedProxies)
	for _, bad := range cfg.TrustedProxiesInvalid {
		log.Printf("[stockd] TRUSTED_PROXIES: ignoring %q (not an IP address or CIDR)", bad)
	}
	return &Server{
		deps:    deps,
		ddos:    middleware.NewDDoSGuard(cfg, deps.Redis),
		timeout: middleware.RequestTimeout(cfg.RequestTimeoutMs),
		started: time.Now(),
	}, nil
}

// NewDeps opens the MySQL pool (lazily connecting) and the Redis client
// (disabled without REDIS_URL or in demo mode). Also used by subcommands.
func NewDeps(cfg *config.Config) (*httpx.Deps, error) {
	pool, err := db.Open(cfg)
	if err != nil {
		return nil, err
	}
	return &httpx.Deps{Cfg: cfg, DB: pool, Redis: redisx.New(cfg.RedisURL, cfg.DemoMode)}, nil
}

// Deps exposes the shared dependencies.
func (s *Server) Deps() *httpx.Deps { return s.deps }

// Run is start() from server.ts. It blocks until ctx is cancelled (graceful
// shutdown) or a listener fails.
//
//  1. DEMO_MODE: banner, skip 2–3.
//  2. Migrations; a failure is logged and the server keeps going.
//  3. Cleanup job (only after successful migrations, as in TS).
//  4. WebSocket pub/sub bridge (routes.InitWS).
//  5. Quickwit init (routes.InitSearch).
//  6. TLS cert, then listen on 443 (HTTPS) and 80 (HTTP).
func (s *Server) Run(parent context.Context) error {
	// ctx is cancelled on SIGTERM/SIGINT (via parent) and also when a listener
	// fails, so the background jobs below always stop and wg.Wait returns.
	ctx, cancelRun := context.WithCancel(parent)
	defer cancelRun()
	cfg := s.deps.Cfg
	var wg sync.WaitGroup
	if cfg.DemoMode {
		demo.LogBanner()
	} else {
		if err := s.deps.DB.Migrate(ctx); err != nil {
			log.Printf("[startup] Migration failed: %v", err)
			log.Print("[startup] Continuing without DB — migrations will retry on first request")
		} else {
			wg.Add(1)
			go func() {
				defer wg.Done()
				runCleanupJob(ctx, s.deps.DB)
			}()
		}
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		s.ddos.RunCleanup(ctx)
	}()

	if err := routes.InitWS(ctx, s.deps); err != nil {
		log.Printf("[ws] Redis pub/sub unavailable — falling back to local broadcasts only: %v", err)
	}
	if err := routes.InitSearch(ctx, s.deps); err != nil {
		log.Printf("[quickwit] init failed: %v", err)
	}

	cert, err := loadTLS(cfg)
	if err != nil {
		return fmt.Errorf("tls: %w", err)
	}

	httpsSrv := s.newHTTPServer(":443")
	httpsSrv.TLSConfig = &tls.Config{
		Certificates: []tls.Certificate{cert},
		MinVersion:   tls.VersionTLS12,
		NextProtos:   []string{"http/1.1"}, // Bun.serve speaks HTTP/1.1 only
	}
	httpSrv := s.newHTTPServer(":80")

	httpsLn, err := net.Listen("tcp", ":443")
	if err != nil {
		return fmt.Errorf("listen :443: %w", err)
	}
	httpLn, err := net.Listen("tcp", ":80")
	if err != nil {
		_ = httpsLn.Close() // already failing; the listen error is what matters
		return fmt.Errorf("listen :80: %w", err)
	}

	errc := make(chan error, 2)
	go func() { errc <- httpsSrv.Serve(tls.NewListener(httpsLn, httpsSrv.TLSConfig)) }()
	log.Print("[stockd] HTTPS server running on https://localhost:443")
	go func() { errc <- httpSrv.Serve(httpLn) }()
	log.Print("[stockd] HTTP server running on http://localhost:80")

	var runErr error
	select {
	case <-ctx.Done():
	case runErr = <-errc:
	}

	shutdownCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	_ = httpsSrv.Shutdown(shutdownCtx) // best effort on exit
	_ = httpSrv.Shutdown(shutdownCtx)
	cancelRun()
	wg.Wait()
	if errors.Is(runErr, http.ErrServerClosed) {
		runErr = nil
	}
	return runErr
}

func (s *Server) newHTTPServer(addr string) *http.Server {
	return &http.Server{
		Addr:    addr,
		Handler: s,
		// Bun's idleTimeout (10 s): idle keep-alive connections and stalled
		// headers are closed. Body reads get the same idle limit per read
		// (middleware.Body).
		ReadHeaderTimeout: middleware.IdleTimeout,
		IdleTimeout:       middleware.IdleTimeout,
		// HTTP/1.1 only, like Bun.serve; also keeps OPTIONS * routed to us.
		TLSNextProto:                 map[string]func(*http.Server, *tls.Conn, http.Handler){},
		DisableGeneralOptionsHandler: true,
		ErrorLog:                     log.New(log.Writer(), "[http] ", log.LstdFlags),
	}
}

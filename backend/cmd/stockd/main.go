// Command stockd is the stockd backend (Go port of src/api).
//
//	stockd                    start the server (443 TLS + 80 HTTP)
//	stockd migrate            apply pending migrations and exit (src/api/db/migrate.ts)
//	stockd reindex-quickwit   rebuild the search index and exit (src/api/scripts/reindex-quickwit.ts)
//
// Configuration comes from the environment only (no .env file is read); see
// internal/config.
package main

import (
	"context"
	"fmt"
	"log"
	"os"
	"os/signal"
	"syscall"

	"github.com/schaerfl/stockd/backend/internal/config"
	"github.com/schaerfl/stockd/backend/internal/routes"
	"github.com/schaerfl/stockd/backend/internal/server"
)

func main() {
	log.SetFlags(0)
	applyMemoryLimit()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	cfg := config.Load()
	cmd := ""
	if len(os.Args) > 1 {
		cmd = os.Args[1]
	}

	var err error
	switch cmd {
	case "":
		err = serve(ctx, cfg)
	case "migrate":
		err = migrate(ctx, cfg)
	case "reindex-quickwit":
		err = reindex(ctx, cfg)
	default:
		err = fmt.Errorf("unknown command %q (want: migrate, reindex-quickwit, or none to serve)", cmd)
	}
	if err != nil {
		log.Printf("[stockd] %v", err)
		stop()
		os.Exit(1)
	}
}

func serve(ctx context.Context, cfg *config.Config) error {
	srv, err := server.New(cfg)
	if err != nil {
		return err
	}
	return srv.Run(ctx)
}

func migrate(ctx context.Context, cfg *config.Config) error {
	deps, err := server.NewDeps(cfg)
	if err != nil {
		return err
	}
	defer deps.DB.Close()
	if err := deps.DB.Migrate(ctx); err != nil {
		return fmt.Errorf("[migrate] Failed: %w", err)
	}
	return nil
}

func reindex(ctx context.Context, cfg *config.Config) error {
	deps, err := server.NewDeps(cfg)
	if err != nil {
		return err
	}
	defer deps.DB.Close()
	return routes.ReindexSearch(ctx, deps)
}

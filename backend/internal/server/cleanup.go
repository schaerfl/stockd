package server

import (
	"context"
	"log"
	"time"

	"github.com/schaerfl/stockd/backend/internal/db"
)

// cleanupInterval is lib/cleanup.ts's CLEANUP_INTERVAL_MS.
const cleanupInterval = 24 * time.Hour

// cleanupStatements run independently: one failing must not skip the others.
var cleanupStatements = []struct{ name, sql string }{
	{"sessions", "DELETE FROM sessions WHERE expires_at < NOW()"},
	{"password_resets", "DELETE FROM password_resets WHERE expires_at < NOW()"},
	{"login_log", "DELETE FROM login_log WHERE attempted_at < DATE_SUB(NOW(), INTERVAL 30 DAY)"},
}

func cleanupOnce(ctx context.Context, pool *db.DB) {
	for _, st := range cleanupStatements {
		if _, err := pool.ExecContext(ctx, st.sql); err != nil {
			log.Printf("[cleanup] %s: %v", st.name, err)
		}
	}
}

// runCleanupJob is startCleanupJob: purge right away, then every 24 h,
// until ctx ends.
func runCleanupJob(ctx context.Context, pool *db.DB) {
	cleanupOnce(ctx, pool)
	t := time.NewTicker(cleanupInterval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			cleanupOnce(ctx, pool)
		}
	}
}

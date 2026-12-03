package db

import (
	"context"
	"embed"
	"fmt"
	"io/fs"
	"log"
	"sort"
	"strings"

	"github.com/schaerfl/stockd/backend/internal/config"
)

// Migrations are byte-identical copies of src/api/db/migrations/*.sql
// (migrations_test.go guards that while the TS backend exists).
//
//go:embed migrations/*.sql
var migrationFS embed.FS

const createMigrationsTable = `
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT,
      filename VARCHAR(255) NOT NULL,
      applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY uq_filename (filename)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `

// MigrationFiles returns the embedded migration file names in apply order.
func MigrationFiles() ([]string, error) {
	entries, err := fs.ReadDir(migrationFS, "migrations")
	if err != nil {
		return nil, fmt.Errorf("read embedded migrations: %w", err)
	}
	var names []string
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".sql") {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	return names, nil
}

// SplitStatements splits a migration exactly like migrate.ts: on every ';'
// (also inside strings or comments), each piece trimmed, empty pieces dropped.
func SplitStatements(sqlText string) []string {
	var out []string
	for _, s := range strings.Split(sqlText, ";") {
		s = strings.Trim(s, config.JSWhitespace)
		if s != "" {
			out = append(out, s)
		}
	}
	return out
}

// Migrate is runMigrations from migrate.ts: create schema_migrations if
// missing, then apply every embedded file not yet recorded, in file-name
// order, statement by statement, recording each file after it ran. The first
// failing statement aborts the run with its error (statements already run
// stay applied, the file stays unrecorded).
func (d *DB) Migrate(ctx context.Context) error {
	if _, err := d.ExecContext(ctx, createMigrationsTable); err != nil {
		return fmt.Errorf("create schema_migrations: %w", err)
	}
	applied, err := d.appliedMigrations(ctx)
	if err != nil {
		return err
	}
	files, err := MigrationFiles()
	if err != nil {
		return err
	}
	for _, file := range files {
		if applied[file] {
			continue
		}
		log.Printf("[migrate] Applying %s...", file)
		raw, err := migrationFS.ReadFile("migrations/" + file)
		if err != nil {
			return fmt.Errorf("read migration %s: %w", file, err)
		}
		for _, stmt := range SplitStatements(string(raw)) {
			// No args: text protocol, like mysql2's pool.query(stmt).
			if _, err := d.ExecContext(ctx, stmt); err != nil {
				return fmt.Errorf("migration %s: %w", file, err)
			}
		}
		if _, err := d.ExecContext(ctx, "INSERT INTO schema_migrations (filename) VALUES (?)", file); err != nil {
			return fmt.Errorf("record migration %s: %w", file, err)
		}
		log.Printf("[migrate] Applied %s", file)
	}
	log.Print("[migrate] All migrations up to date.")
	return nil
}

func (d *DB) appliedMigrations(ctx context.Context) (map[string]bool, error) {
	rows, err := d.QueryContext(ctx, "SELECT filename FROM schema_migrations ORDER BY id")
	if err != nil {
		return nil, fmt.Errorf("read schema_migrations: %w", err)
	}
	defer rows.Close()
	applied := map[string]bool{}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, fmt.Errorf("scan schema_migrations: %w", err)
		}
		applied[name] = true
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read schema_migrations: %w", err)
	}
	return applied, nil
}

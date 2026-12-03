// Package db is the MySQL pool, a port of src/api/db/connection.ts.
//
// The pool matches the mysql2 pool: at most 10 connections, callers wait for a
// free one (no queue limit), utf8mb4 (collation utf8mb4_general_ci, what
// mysql2's charset 'utf8mb4' selects), session time zone +00:00. DATETIME
// values are scanned as time.Time in UTC (parseTime, loc=UTC); never use
// time.Local.
//
// Use the embedded *sql.DB directly (QueryContext, ExecContext,
// QueryRowContext); pass a context that is NOT cancelled when the client goes
// away (the router hands handlers one), because the Bun handlers were never
// cancelled either. Anything writing more than one table must use WithTx.
package db

import (
	"context"
	"database/sql"
	"fmt"
	"net"
	"time"

	"github.com/go-sql-driver/mysql"

	"github.com/schaerfl/stockd/backend/internal/config"
)

// DB is the shared pool.
type DB struct {
	*sql.DB
}

// Open creates the pool. Like mysql2's createPool it does not connect; the
// first query does.
func Open(cfg *config.Config) (*DB, error) {
	mc := mysql.NewConfig()
	mc.User = cfg.DBUser
	mc.Passwd = cfg.DBPassword
	mc.Net = "tcp"
	mc.Addr = net.JoinHostPort(cfg.DBHost, config.FormatJSNumber(cfg.DBPort))
	mc.DBName = cfg.DBName
	mc.ParseTime = true
	mc.Loc = time.UTC
	mc.Collation = "utf8mb4_general_ci"
	mc.Timeout = 10 * time.Second // mysql2 connectTimeout default
	mc.Params = map[string]string{"time_zone": "'+00:00'"}

	connector, err := mysql.NewConnector(mc)
	if err != nil {
		return nil, fmt.Errorf("mysql config: %w", err)
	}
	pool := sql.OpenDB(connector)
	pool.SetMaxOpenConns(10)
	pool.SetMaxIdleConns(10)
	pool.SetConnMaxIdleTime(60 * time.Second) // mysql2 idleTimeout default
	return &DB{DB: pool}, nil
}

// Querier is satisfied by *sql.DB, *sql.Tx and *sql.Conn, so helpers can run
// inside or outside a transaction.
type Querier interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// WithTx runs fn inside a transaction on a single pooled connection,
// committing when fn returns nil and rolling back when it returns an error or
// panics (the panic is re-raised). Same semantics as withTransaction in TS.
func (d *DB) WithTx(ctx context.Context, fn func(tx *sql.Tx) error) (err error) {
	tx, err := d.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin transaction: %w", err)
	}
	defer func() {
		if p := recover(); p != nil {
			_ = tx.Rollback() // re-panicking below; the rollback error adds nothing
			panic(p)
		}
	}()
	if err = fn(tx); err != nil {
		if rbErr := tx.Rollback(); rbErr != nil {
			return fmt.Errorf("%w (rollback failed: %v)", err, rbErr)
		}
		return err
	}
	if err = tx.Commit(); err != nil {
		return fmt.Errorf("commit: %w", err)
	}
	return nil
}

// CheckConnection reports whether a pool connection can be acquired (the
// /health "db" field). Bounded by the 10 s connect timeout.
func (d *DB) CheckConnection(ctx context.Context) bool {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	conn, err := d.Conn(ctx)
	if err != nil {
		return false
	}
	_ = conn.Close() // returns the connection to the pool; nothing to report
	return true
}

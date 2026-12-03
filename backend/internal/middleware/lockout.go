package middleware

import (
	"context"
	"fmt"

	"github.com/schaerfl/stockd/backend/internal/config"
	"github.com/schaerfl/stockd/backend/internal/db"
	"github.com/schaerfl/stockd/backend/internal/httpx"
)

// LockoutResult is checkLoginLockout's answer (rateLimit.ts).
type LockoutResult struct {
	Locked     bool
	RetryAfter int    // seconds; 0 when not locked
	Reason     string // "ip_blocked" | "suspended" | "too_many_attempts" | ""
}

func countFailures(ctx context.Context, q db.Querier, query string, arg any) (float64, error) {
	var n int64
	if err := q.QueryRowContext(ctx, query, arg).Scan(&n); err != nil {
		return 0, fmt.Errorf("login lockout count: %w", err)
	}
	return float64(n), nil
}

// CheckLoginLockout is checkLoginLockout: failed attempts from ip in the
// last 15 min ≥ LOGIN_IP_MAX_PER_15MIN → ip_blocked (1800 s); then, with a
// user id, per-user failures in 24 h / 1 h / 15 min against
// LOGIN_MAX_PER_DAY / _HOUR / _15MIN → suspended (86400) / too_many_attempts
// (3600) / too_many_attempts (900), checked in that order. Limits compare
// like the TS numbers (NaN never locks).
func CheckLoginLockout(ctx context.Context, q db.Querier, cfg *config.Config, userID *string, ip string) (LockoutResult, error) {
	ipCount, err := countFailures(ctx, q,
		"SELECT COUNT(*) as n FROM login_log WHERE ip_address = ? AND succeeded = 0 AND attempted_at > DATE_SUB(NOW(), INTERVAL 15 MINUTE)", ip)
	if err != nil {
		return LockoutResult{}, err
	}
	if ipCount >= cfg.LoginIPMaxPer15Min {
		return LockoutResult{Locked: true, RetryAfter: 1800, Reason: "ip_blocked"}, nil
	}
	if userID == nil || *userID == "" {
		return LockoutResult{}, nil
	}
	m15, err := countFailures(ctx, q,
		"SELECT COUNT(*) as n FROM login_log WHERE user_id = ? AND succeeded = 0 AND attempted_at > DATE_SUB(NOW(), INTERVAL 15 MINUTE)", *userID)
	if err != nil {
		return LockoutResult{}, err
	}
	h1, err := countFailures(ctx, q,
		"SELECT COUNT(*) as n FROM login_log WHERE user_id = ? AND succeeded = 0 AND attempted_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)", *userID)
	if err != nil {
		return LockoutResult{}, err
	}
	h24, err := countFailures(ctx, q,
		"SELECT COUNT(*) as n FROM login_log WHERE user_id = ? AND succeeded = 0 AND attempted_at > DATE_SUB(NOW(), INTERVAL 24 HOUR)", *userID)
	if err != nil {
		return LockoutResult{}, err
	}
	switch {
	case h24 >= cfg.LoginMaxPerDay:
		return LockoutResult{Locked: true, RetryAfter: 86400, Reason: "suspended"}, nil
	case h1 >= cfg.LoginMaxPerHour:
		return LockoutResult{Locked: true, RetryAfter: 3600, Reason: "too_many_attempts"}, nil
	case m15 >= cfg.LoginMaxPer15Min:
		return LockoutResult{Locked: true, RetryAfter: 900, Reason: "too_many_attempts"}, nil
	}
	return LockoutResult{}, nil
}

// LogLoginAttempt is logLoginAttempt: one login_log row. userID and
// failureReason may be nil (NULL); userAgent nil = header absent, otherwise
// truncated to 512 UTF-16 units like userAgent.substring(0, 512).
func LogLoginAttempt(ctx context.Context, q db.Querier, userID *string, ip string, succeeded bool, failureReason, userAgent *string) error {
	var ua any
	if userAgent != nil {
		ua = httpx.JSSubstring(*userAgent, 512)
	}
	ok := 0
	if succeeded {
		ok = 1
	}
	_, err := q.ExecContext(ctx,
		"INSERT INTO login_log (user_id, ip_address, succeeded, failure_reason, user_agent) VALUES (?, ?, ?, ?, ?)",
		userID, ip, ok, failureReason, ua)
	if err != nil {
		return fmt.Errorf("log login attempt: %w", err)
	}
	return nil
}

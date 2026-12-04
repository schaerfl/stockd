// Package auth is the session lookup of src/api/middleware/auth.ts:
// cookie → session row (or Redis cache) → SessionUser, the last_seen_at
// touch with its Redis throttle, the cache invalidation helpers and
// requireAuth. Behavior and Redis key/value formats are byte-compatible with
// the Bun backend (tests/parity/contract/auth-households.md, "Sessions").
package auth

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"

	"github.com/schaerfl/stockd/backend/internal/httpx"
)

// Cache timings (seconds), identical to auth.ts.
const (
	// SessionCacheTTL is how long sess:<id> holds the SessionUser JSON.
	SessionCacheTTL = 300
	// SeenThrottleTTL throttles the last_seen_at write to one per session.
	SeenThrottleTTL = 900
)

// SessionUser is the authenticated user. Its JSON form is the sess:<id>
// cache value: keys in exactly this order, no whitespace, household fields
// string or null.
type SessionUser struct {
	ID            string  `json:"id"`
	Username      string  `json:"username"`
	Email         string  `json:"email"`
	TOTPEnabled   bool    `json:"totp_enabled"`
	HouseholdID   *string `json:"household_id"`
	HouseholdRole *string `json:"household_role"`
}

// HasHousehold reports whether the session carries a household id.
func (u *SessionUser) HasHousehold() bool { return u.HouseholdID != nil && *u.HouseholdID != "" }

// IsAdmin is `household_role === 'admin'` (with a household).
func (u *SessionUser) IsAdmin() bool {
	return u.HasHousehold() && u.HouseholdRole != nil && *u.HouseholdRole == "admin"
}

// SessionKey and SeenKey are the Redis key names.
func SessionKey(sessionID string) string { return "sess:" + sessionID }

// SeenKey is the last_seen_at throttle key of a session.
func SeenKey(sessionID string) string { return "seen:" + sessionID }

// SessionID returns the `session` cookie value ("" when absent or empty),
// parsed exactly like parseCookies in auth.ts.
func SessionID(r *http.Request) string {
	header := r.Header.Get("Cookie")
	if len(r.Header.Values("Cookie")) > 1 { // Fetch Headers joins repeated lines with ", "
		header = joinValues(r.Header.Values("Cookie"))
	}
	if header == "" {
		return ""
	}
	return httpx.ParseCookies(header)["session"]
}

func joinValues(vals []string) string {
	out := vals[0]
	for _, v := range vals[1:] {
		out += ", " + v
	}
	return out
}

// touchLastSeen writes last_seen_at = NOW() unless the Redis throttle key
// already existed. Without Redis (or on a Redis error) it always writes.
func touchLastSeen(ctx context.Context, d *httpx.Deps, sessionID string) error {
	set, ok := d.Redis.SetNXEx(ctx, SeenKey(sessionID), SeenThrottleTTL, "1")
	if ok && !set {
		return nil
	}
	if _, err := d.DB.ExecContext(ctx, "UPDATE sessions SET last_seen_at = NOW() WHERE id = ?", sessionID); err != nil {
		return fmt.Errorf("touch last_seen_at: %w", err)
	}
	return nil
}

// InvalidateSessionCache drops the cache entry and throttle key of one
// session (logout): DEL sess:<id> seen:<id>.
func InvalidateSessionCache(ctx context.Context, d *httpx.Deps, sessionID string) {
	d.Redis.Del(ctx, SessionKey(sessionID), SeenKey(sessionID))
}

// InvalidateUserSessionCache drops every cached session of a user: SCAN
// sess:*, GET each, DEL sess:<id> seen:<id> where the entry's id equals
// userID. Unparseable entries are left to their TTL.
func InvalidateUserSessionCache(ctx context.Context, d *httpx.Deps, userID string) {
	InvalidateUserSessionCacheExcept(ctx, d, userID, "")
}

// InvalidateUserSessionCacheExcept is InvalidateUserSessionCache that leaves
// the entry of session keepSessionID ("" keeps none) in place
// (change-password keeps the caller's session).
func InvalidateUserSessionCacheExcept(ctx context.Context, d *httpx.Deps, userID, keepSessionID string) {
	for _, key := range d.Redis.ScanKeys(ctx, "sess:*") {
		if keepSessionID != "" && key == SessionKey(keepSessionID) {
			continue
		}
		raw, ok := d.Redis.GetForInvalidation(ctx, key) // ignores the Redis back-off
		if !ok || raw == "" {
			continue
		}
		var cached map[string]any
		if err := json.Unmarshal([]byte(raw), &cached); err != nil {
			continue
		}
		if id, _ := cached["id"].(string); id == userID {
			d.Redis.Del(ctx, key, SeenKey(key[len("sess:"):]))
		}
	}
}

// userFromCache interprets a cached value the way `JSON.parse(cached) as
// SessionUser` was used: ok=false when it is not valid JSON (fall through to
// MySQL). A falsy JSON value (null, false, 0, "") yields no user (401); any
// other value is trusted as-is, its fields read leniently.
func userFromCache(raw string) (user *SessionUser, ok bool) {
	var v any
	if err := json.Unmarshal([]byte(raw), &v); err != nil {
		return nil, false
	}
	switch t := v.(type) {
	case nil:
		return nil, true
	case bool:
		if !t {
			return nil, true
		}
	case float64:
		if t == 0 {
			return nil, true
		}
	case string:
		if t == "" {
			return nil, true
		}
	}
	u := &SessionUser{}
	if m, isObj := v.(map[string]any); isObj {
		u.ID, _ = m["id"].(string)
		u.Username, _ = m["username"].(string)
		u.Email, _ = m["email"].(string)
		u.TOTPEnabled, _ = m["totp_enabled"].(bool)
		if s, isStr := m["household_id"].(string); isStr {
			u.HouseholdID = &s
		}
		if s, isStr := m["household_role"].(string); isStr {
			u.HouseholdRole = &s
		}
	}
	return u, true
}

const sessionQuery = `SELECT s.id as session_id, s.is_pending_2fa, u.id, u.username, u.email, u.totp_enabled, u.is_locked,
            hm.household_id, hm.role as household_role
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     LEFT JOIN household_members hm ON hm.user_id = u.id
     WHERE s.id = ?
       AND s.expires_at > NOW()
       AND s.last_seen_at > DATE_SUB(NOW(), INTERVAL ? DAY)
       AND s.is_pending_2fa = 0`

// GetSessionUser is getSessionUser: nil (no error) when there is no valid
// session. A database error is returned (the router turns it into a 500,
// as the TS throw did). Redis errors never surface.
//
//  1. No Cookie header or empty `session` cookie → nil.
//  2. Redis hit on sess:<id> (valid JSON): touch last_seen (throttled) and
//     return the cached user without any other check. If the touch fails,
//     fall through to 3 (TS try/catch).
//  3. MySQL: row with expires_at > NOW(), last_seen_at newer than
//     SESSION_INACTIVITY_DAYS, not pending 2FA; first row only; locked user
//     → nil. Then touch last_seen, cache the user for 300 s, return it.
func GetSessionUser(ctx context.Context, d *httpx.Deps, r *http.Request) (*SessionUser, error) {
	sessionID := SessionID(r)
	if sessionID == "" {
		return nil, nil
	}

	if cached, ok := d.Redis.Get(ctx, SessionKey(sessionID)); ok && cached != "" {
		// TS wraps JSON.parse and touchLastSeen in one try/catch: an
		// unparseable entry or a failed last_seen write falls through to
		// the MySQL lookup instead of failing the request.
		if user, valid := userFromCache(cached); valid {
			if err := touchLastSeen(ctx, d, sessionID); err == nil {
				return user, nil
			}
		}
	}

	rows, err := d.DB.QueryContext(ctx, sessionQuery, sessionID, d.Cfg.SessionInactivityDays)
	if err != nil {
		return nil, fmt.Errorf("session lookup: %w", err)
	}
	var (
		found                    bool
		sid, id, username, email string
		pending, totp, locked    int64
		householdID, role        *string
	)
	if rows.Next() {
		found = true
		if err := rows.Scan(&sid, &pending, &id, &username, &email, &totp, &locked, &householdID, &role); err != nil {
			rows.Close()
			return nil, fmt.Errorf("session lookup scan: %w", err)
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("session lookup: %w", err)
	}
	if !found || locked != 0 {
		return nil, nil
	}

	if err := touchLastSeen(ctx, d, sessionID); err != nil {
		return nil, err
	}

	user := &SessionUser{
		ID:            id,
		Username:      username,
		Email:         email,
		TOTPEnabled:   totp == 1,
		HouseholdID:   householdID,
		HouseholdRole: role,
	}
	body, err := httpx.Marshal(user)
	if err != nil {
		return nil, fmt.Errorf("encode session cache: %w", err)
	}
	d.Redis.SetEx(ctx, SessionKey(sessionID), SessionCacheTTL, string(body))
	return user, nil
}

// RequireAuth is requireAuth: the 401 {"error":"Unauthorized"} response when
// user is nil, else nil.
func RequireAuth(user *SessionUser) *httpx.Response {
	if user == nil {
		return httpx.Error(http.StatusUnauthorized, "Unauthorized")
	}
	return nil
}

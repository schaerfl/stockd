// Handlers of src/api/routes/households.ts (owner: subtask 04). Contract:
// tests/parity/contract/auth-households.md, part B.

package routes

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/schaerfl/stockd/backend/internal/auth"
	"github.com/schaerfl/stockd/backend/internal/config"
	"github.com/schaerfl/stockd/backend/internal/httpx"
	"github.com/schaerfl/stockd/backend/internal/middleware"
)

var (
	hhCreateSchema = middleware.Object(
		middleware.Field("name", middleware.String().Min(1).Max(100)),
	)
	hhJoinSchema = middleware.Object(
		middleware.Field("invite_code", middleware.String().Length(8)),
	)
	// hhSettingsSchema produces the validation-error responses of PATCH
	// /api/households/me (JSON null body, over-long name). The handler reads
	// the body leniently itself; this schema is not applied to it as a whole.
	hhSettingsSchema = middleware.Object(
		middleware.Field("name", middleware.String().Max(hhNameMax)),
	)
)

// hhNameMax is the households.name column width (VARCHAR(100), characters).
const hhNameMax = 100

// hhUpdated is the payload-less HOUSEHOLD_UPDATED broadcast.
const hhUpdated = "HOUSEHOLD_UPDATED"

var hhEmptyPayload = struct{}{}

// hhSupportedCurrencies is SUPPORTED_CURRENCIES (src/shared/currency.ts).
var hhSupportedCurrencies = []string{"EUR", "CHF", "USD", "GBP"}

var hhListIDRE = regexp.MustCompile(`^[a-f0-9-]{36}$`)

// hhNanoidAlphabet is nanoid's urlAlphabet.
const hhNanoidAlphabet = "useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict"

// hhInviteCode is generateInviteCode(): nanoid(8), upper-cased, every
// character outside [A-Z0-9] replaced by X.
func hhInviteCode() (string, error) {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", fmt.Errorf("invite code: %w", err)
	}
	out := make([]byte, len(b))
	for i, v := range b {
		c := hhNanoidAlphabet[v&63]
		if c >= 'a' && c <= 'z' {
			c -= 'a' - 'A'
		}
		if !(c >= 'A' && c <= 'Z' || c >= '0' && c <= '9') {
			c = 'X'
		}
		out[i] = c
	}
	return string(out), nil
}

// hhHasHousehold is the membership straight from MySQL (not the cached session).
func hhHasHousehold(ctx context.Context, d *httpx.Deps, userID string) (bool, error) {
	var one int
	err := d.DB.QueryRowContext(ctx, "SELECT 1 FROM household_members WHERE user_id = ? LIMIT 1", userID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("household membership: %w", err)
	}
	return true, nil
}

// hhExists reports whether query (with args) returns at least one row.
func hhExists(ctx context.Context, d *httpx.Deps, query string, args ...any) (bool, error) {
	rows, err := d.DB.QueryContext(ctx, query, args...)
	if err != nil {
		return false, err
	}
	found := rows.Next()
	rows.Close()
	if err := rows.Err(); err != nil {
		return false, err
	}
	return found, nil
}

// hhReadBodyOrEmpty is `await req.json().catch(() => ({}))`: ok=false only
// for the JSON value null (the caller's property access then throws).
func hhReadBodyOrEmpty(r *http.Request) (map[string]any, bool) {
	v, errRes := httpx.ReadJSON(r)
	if errRes != nil {
		return map[string]any{}, true
	}
	if v == nil {
		return nil, false
	}
	m, isObj := v.(map[string]any)
	if !isObj {
		// Property access on a number, string, boolean or array yields
		// undefined for every key the handlers read.
		return map[string]any{}, true
	}
	return m, true
}

// hhJSToString is String(v) for a JSON.parse value (as used by Number(array)).
func hhJSToString(v any) string {
	switch t := v.(type) {
	case nil:
		return "null"
	case bool:
		if t {
			return "true"
		}
		return "false"
	case float64:
		return config.FormatJSNumber(t)
	case string:
		return t
	case []any:
		parts := make([]string, len(t))
		for i, e := range t {
			if e != nil { // null and undefined elements join as ""
				parts[i] = hhJSToString(e)
			}
		}
		return strings.Join(parts, ",")
	default:
		return "[object Object]"
	}
}

// hhJSNumber is Number(v) for a JSON.parse value.
func hhJSNumber(v any) float64 {
	switch t := v.(type) {
	case nil:
		return 0
	case bool:
		if t {
			return 1
		}
		return 0
	case float64:
		return t
	case string:
		return config.JSNumber(t)
	case []any:
		return config.JSNumber(hhJSToString(t))
	default:
		return math.NaN()
	}
}

// HandleCreateHousehold is handleCreateHousehold: POST /api/households (session required).
func HandleCreateHousehold(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	ctx := r.Context()
	// Read from MySQL: the cached session can be stale for up to 300 s.
	member, err := hhHasHousehold(ctx, d, user.ID)
	if err != nil {
		return nil, err
	}
	if member {
		return httpx.Error(http.StatusConflict, "You already belong to a household"), nil
	}

	body, errRes := middleware.ParseBody(r, hhCreateSchema)
	if errRes != nil {
		return errRes, nil
	}
	name := middleware.SanitiseString(body["name"].(string))
	id, err := authNewUUID()
	if err != nil {
		return nil, err
	}
	inviteCode, err := hhInviteCode()
	if err != nil {
		return nil, err
	}

	if _, err := d.DB.ExecContext(ctx,
		"INSERT INTO households (id, name, invite_code, invite_expires_at, created_by) VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL 48 HOUR), ?)",
		id, name, inviteCode, user.ID); err != nil {
		return nil, fmt.Errorf("create household: %w", err)
	}
	if _, err := d.DB.ExecContext(ctx,
		"INSERT INTO household_members (household_id, user_id, role) VALUES (?, ?, ?)",
		id, user.ID, "admin"); err != nil {
		return nil, fmt.Errorf("create household member: %w", err)
	}
	auth.InvalidateUserSessionCache(ctx, d, user.ID)

	return httpx.JSON(http.StatusCreated, struct {
		ID         string `json:"id"`
		Name       string `json:"name"`
		InviteCode string `json:"invite_code"`
	}{id, name, inviteCode}), nil
}

// HandleJoinHousehold is handleJoinHousehold: POST /api/households/join (session required).
func HandleJoinHousehold(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	ctx := r.Context()
	member, err := hhHasHousehold(ctx, d, user.ID)
	if err != nil {
		return nil, err
	}
	if member {
		return httpx.Error(http.StatusConflict, "You already belong to a household"), nil
	}

	body, errRes := middleware.ParseBody(r, hhJoinSchema)
	if errRes != nil {
		return errRes, nil
	}
	given := []byte(strings.ToUpper(body["invite_code"].(string)))

	rows, err := d.DB.QueryContext(ctx, "SELECT id, name, invite_code FROM households WHERE invite_expires_at > NOW()")
	if err != nil {
		return nil, fmt.Errorf("join lookup: %w", err)
	}
	var householdID, householdName string
	found := false
	for rows.Next() {
		var id, name, code string
		if err := rows.Scan(&id, &name, &code); err != nil {
			rows.Close()
			return nil, fmt.Errorf("join scan: %w", err)
		}
		// rows.find: the first match wins; constant-time per candidate
		// (different lengths simply do not match).
		if !found && subtle.ConstantTimeCompare([]byte(strings.ToUpper(code)), given) == 1 {
			householdID, householdName, found = id, name, true
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("join lookup: %w", err)
	}
	if !found {
		return httpx.Error(http.StatusNotFound, "Invalid or expired invite code"), nil
	}

	if _, err := d.DB.ExecContext(ctx,
		"INSERT INTO household_members (household_id, user_id, role) VALUES (?, ?, ?)",
		householdID, user.ID, "member"); err != nil {
		return nil, fmt.Errorf("join insert: %w", err)
	}
	auth.InvalidateUserSessionCache(ctx, d, user.ID)

	Broadcast(d, householdID, hhUpdated, hhEmptyPayload)
	return httpx.JSON(http.StatusOK, struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}{householdID, householdName}), nil
}

type hhMemberDTO struct {
	ID       string       `json:"id"`
	Username string       `json:"username"`
	Role     string       `json:"role"`
	JoinedAt httpx.JSTime `json:"joined_at"`
}

// HandleGetHousehold is handleGetHousehold: GET /api/households/me (session required).
func HandleGetHousehold(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return httpx.Error(http.StatusNotFound, "Not in a household"), nil
	}
	ctx := r.Context()
	householdID := *user.HouseholdID

	var (
		id, name, listMode, inviteCode string
		archiveDays                    int64
		currency, replenishListID      sql.NullString
		createdAt                      httpx.JSTime
		inviteExpiresAt                httpx.NullJSTime
	)
	err := d.DB.QueryRowContext(ctx,
		"SELECT id, name, list_mode, archive_days, currency, replenish_list_id, created_at, invite_code, invite_expires_at FROM households WHERE id = ?",
		householdID).Scan(&id, &name, &listMode, &archiveDays, &currency, &replenishListID, &createdAt, &inviteCode, &inviteExpiresAt)
	if errors.Is(err, sql.ErrNoRows) {
		return httpx.Error(http.StatusNotFound, "Not found"), nil
	}
	if err != nil {
		return nil, fmt.Errorf("household lookup: %w", err)
	}

	rows, err := d.DB.QueryContext(ctx,
		`SELECT u.id, u.username, hm.role, hm.joined_at
     FROM household_members hm
     JOIN users u ON u.id = hm.user_id
     WHERE hm.household_id = ?
     ORDER BY hm.joined_at`, householdID)
	if err != nil {
		return nil, fmt.Errorf("household members: %w", err)
	}
	members := make([]hhMemberDTO, 0)
	for rows.Next() {
		var m hhMemberDTO
		if err := rows.Scan(&m.ID, &m.Username, &m.Role, &m.JoinedAt); err != nil {
			rows.Close()
			return nil, fmt.Errorf("household members scan: %w", err)
		}
		members = append(members, m)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("household members: %w", err)
	}

	cur := "EUR" // hh.currency ?? 'EUR'
	if currency.Valid {
		cur = currency.String
	}
	var replenish any // hh.replenish_list_id ?? null
	if replenishListID.Valid {
		replenish = replenishListID.String
	}
	result := httpx.Obj{
		{K: "id", V: id},
		{K: "name", V: name},
		{K: "list_mode", V: listMode},
		{K: "archive_days", V: archiveDays},
		{K: "currency", V: cur},
		{K: "replenish_list_id", V: replenish},
		{K: "created_at", V: createdAt},
		{K: "members", V: members},
	}
	// Only admins see the invite code.
	if user.HouseholdRole != nil && *user.HouseholdRole == "admin" {
		result = append(result,
			httpx.KV{K: "invite_code", V: inviteCode},
			httpx.KV{K: "invite_expires_at", V: inviteExpiresAt})
	}
	return httpx.JSON(http.StatusOK, result), nil
}

// HandleRotateInvite is handleRotateInvite: POST /api/households/invite/rotate (session required).
func HandleRotateInvite(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.IsAdmin() {
		return httpx.Error(http.StatusForbidden, "Forbidden"), nil
	}
	code, err := hhInviteCode()
	if err != nil {
		return nil, err
	}
	if _, err := d.DB.ExecContext(r.Context(),
		"UPDATE households SET invite_code = ?, invite_expires_at = DATE_ADD(NOW(), INTERVAL 48 HOUR) WHERE id = ?",
		code, *user.HouseholdID); err != nil {
		return nil, fmt.Errorf("rotate invite: %w", err)
	}
	return httpx.JSON(http.StatusOK, struct {
		InviteCode string `json:"invite_code"`
	}{code}), nil
}

// HandleCreateInviteLink is handleCreateInviteLink: POST /api/households/invite/link (session required).
func HandleCreateInviteLink(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return httpx.Error(http.StatusForbidden, "Forbidden"), nil
	}
	ctx := r.Context()
	householdID := *user.HouseholdID

	var inviteCode string
	err := d.DB.QueryRowContext(ctx, "SELECT invite_code FROM households WHERE id = ?", householdID).Scan(&inviteCode)
	if errors.Is(err, sql.ErrNoRows) {
		return httpx.Error(http.StatusNotFound, "Not found"), nil
	}
	if err != nil {
		return nil, fmt.Errorf("invite link lookup: %w", err)
	}

	linkID, err := authNewUUID()
	if err != nil {
		return nil, err
	}
	// One link per household: drop the old ones, create a new one (24 h).
	if _, err := d.DB.ExecContext(ctx, "DELETE FROM invite_links WHERE household_id = ?", householdID); err != nil {
		return nil, fmt.Errorf("invite link delete: %w", err)
	}
	if _, err := d.DB.ExecContext(ctx,
		"INSERT INTO invite_links (id, household_id, invite_code, created_by, expires_at) VALUES (?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 24 HOUR))",
		linkID, householdID, inviteCode, user.ID); err != nil {
		return nil, fmt.Errorf("invite link insert: %w", err)
	}
	return httpx.JSON(http.StatusCreated, struct {
		LinkID string `json:"link_id"`
	}{linkID}), nil
}

// HandleUpdateHouseholdSettings is handleUpdateHouseholdSettings: PATCH /api/households/me (session required).
func HandleUpdateHouseholdSettings(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.IsAdmin() {
		return httpx.Error(http.StatusForbidden, "Forbidden"), nil
	}
	ctx := r.Context()
	householdID := *user.HouseholdID

	body, ok := hhReadBodyOrEmpty(r)
	if !ok {
		// A JSON null body is a validation failure ({"details":{}}, as for any
		// non-object body of a schema route). Bun threw here (500).
		_, errRes := middleware.Validate(nil, hhSettingsSchema)
		return errRes, nil
	}

	var updates []string
	var values []any

	if v, has := body["list_mode"]; has && (v == "static" || v == "rotating") {
		updates = append(updates, "list_mode = ?")
		values = append(values, v)
	}
	if v, has := body["archive_days"]; has {
		n := hhJSNumber(v)
		if math.IsNaN(n) || math.IsInf(n, 0) {
			return httpx.Error(http.StatusBadRequest, "Invalid number"), nil
		}
		// Math.max(1, Math.min(365, n)), sent as a double (MySQL rounds).
		updates = append(updates, "archive_days = ?")
		values = append(values, math.Max(1, math.Min(365, n)))
	}
	if v, has := body["name"].(string); has {
		if trimmed := strings.Trim(v, config.JSWhitespace); httpx.JSLength(trimmed) > 0 {
			if errRes := hhCheckSettingsName(trimmed); errRes != nil {
				return errRes, nil
			}
			updates = append(updates, "name = ?")
			values = append(values, trimmed)
		}
	}
	if v, has := body["currency"].(string); has {
		for _, c := range hhSupportedCurrencies {
			if v == c {
				updates = append(updates, "currency = ?")
				values = append(values, v)
				break
			}
		}
	}
	if v, has := body["replenish_list_id"]; has && v == nil {
		updates = append(updates, "replenish_list_id = ?")
		values = append(values, nil)
	} else if s, isStr := v.(string); isStr && hhListIDRE.MatchString(s) {
		found, err := hhExists(ctx, d,
			"SELECT id FROM lists WHERE id = ? AND household_id = ? AND is_archived = 0", s, householdID)
		if err != nil {
			return nil, fmt.Errorf("household settings list lookup: %w", err)
		}
		if found {
			updates = append(updates, "replenish_list_id = ?")
			values = append(values, s)
		}
	}

	if len(updates) == 0 {
		return httpx.Error(http.StatusBadRequest, "No fields to update"), nil
	}
	values = append(values, householdID)
	// Only the fixed column fragments above are joined into the statement.
	if _, err := d.DB.ExecContext(ctx, "UPDATE households SET "+strings.Join(updates, ", ")+" WHERE id = ?", values...); err != nil {
		return nil, fmt.Errorf("household settings update: %w", err)
	}

	Broadcast(d, householdID, hhUpdated, hhEmptyPayload)
	return httpx.JSON(http.StatusOK, authOK{true}), nil
}

// hhCheckSettingsName is the 400 validation error for a (trimmed) name that
// does not fit households.name, nil when it fits. MySQL counts characters
// (code points), so that is the limit; the message is zod's max(100) one,
// which always fails for such a string (its UTF-16 length is at least the
// code point count). Bun let MySQL reject it (500).
func hhCheckSettingsName(trimmed string) *httpx.Response {
	if utf8.RuneCountInString(trimmed) <= hhNameMax {
		return nil
	}
	_, errRes := middleware.Validate(map[string]any{"name": trimmed}, hhSettingsSchema)
	return errRes
}

// HandleLeaveHousehold is handleLeaveHousehold: POST /api/households/leave (session required).
func HandleLeaveHousehold(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return httpx.Error(http.StatusBadRequest, "Not in a household"), nil
	}
	ctx := r.Context()
	householdID := *user.HouseholdID

	if user.HouseholdRole != nil && *user.HouseholdRole == "admin" {
		admins, err := hhCount(ctx, d,
			"SELECT user_id FROM household_members WHERE household_id = ? AND role = ?", householdID, "admin")
		if err != nil {
			return nil, err
		}
		if admins <= 1 {
			others, err := hhExists(ctx, d,
				"SELECT user_id FROM household_members WHERE household_id = ? AND role != ?", householdID, "admin")
			if err != nil {
				return nil, fmt.Errorf("leave members: %w", err)
			}
			if others {
				return httpx.Error(http.StatusBadRequest, "You are the only admin. Promote another member before leaving."), nil
			}
			// Last member: delete the household. Quirk: no cache
			// invalidation and no broadcast on this path.
			if _, err := d.DB.ExecContext(ctx, "DELETE FROM household_members WHERE user_id = ?", user.ID); err != nil {
				return nil, fmt.Errorf("leave: %w", err)
			}
			if _, err := d.DB.ExecContext(ctx, "DELETE FROM households WHERE id = ?", householdID); err != nil {
				return nil, fmt.Errorf("leave delete household: %w", err)
			}
			return httpx.JSON(http.StatusOK, authOK{true}), nil
		}
	}

	if _, err := d.DB.ExecContext(ctx,
		"DELETE FROM household_members WHERE household_id = ? AND user_id = ?", householdID, user.ID); err != nil {
		return nil, fmt.Errorf("leave: %w", err)
	}
	auth.InvalidateUserSessionCache(ctx, d, user.ID)

	Broadcast(d, householdID, hhUpdated, hhEmptyPayload)
	return httpx.JSON(http.StatusOK, authOK{true}), nil
}

// hhCount returns the number of rows query yields.
func hhCount(ctx context.Context, d *httpx.Deps, query string, args ...any) (int, error) {
	rows, err := d.DB.QueryContext(ctx, query, args...)
	if err != nil {
		return 0, fmt.Errorf("count: %w", err)
	}
	n := 0
	for rows.Next() {
		n++
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, fmt.Errorf("count: %w", err)
	}
	return n, nil
}

// hhTargetIsMember reports whether targetUserID is a member of householdID.
func hhTargetIsMember(ctx context.Context, d *httpx.Deps, householdID, targetUserID string) (bool, error) {
	found, err := hhExists(ctx, d,
		"SELECT role FROM household_members WHERE household_id = ? AND user_id = ?", householdID, targetUserID)
	if err != nil {
		return false, fmt.Errorf("member lookup: %w", err)
	}
	return found, nil
}

// HandleKickMember is handleKickMember: DELETE /api/households/members/:id (session required).
func HandleKickMember(d *httpx.Deps, r *http.Request, user *auth.SessionUser, targetUserID string) (*httpx.Response, error) {
	if !user.IsAdmin() {
		return httpx.Error(http.StatusForbidden, "Forbidden"), nil
	}
	if targetUserID == user.ID {
		return httpx.Error(http.StatusBadRequest, "Cannot kick yourself"), nil
	}
	ctx := r.Context()
	householdID := *user.HouseholdID

	member, err := hhTargetIsMember(ctx, d, householdID, targetUserID)
	if err != nil {
		return nil, err
	}
	if !member {
		return httpx.Error(http.StatusNotFound, "User not in household"), nil
	}
	if _, err := d.DB.ExecContext(ctx,
		"DELETE FROM household_members WHERE household_id = ? AND user_id = ?", householdID, targetUserID); err != nil {
		return nil, fmt.Errorf("kick: %w", err)
	}
	auth.InvalidateUserSessionCache(ctx, d, targetUserID)

	Broadcast(d, householdID, hhUpdated, hhEmptyPayload)
	return httpx.JSON(http.StatusOK, authOK{true}), nil
}

// HandleUpdateMemberRole is handleUpdateMemberRole: PATCH /api/households/members/:id (session required).
func HandleUpdateMemberRole(d *httpx.Deps, r *http.Request, user *auth.SessionUser, targetUserID string) (*httpx.Response, error) {
	if !user.IsAdmin() {
		return httpx.Error(http.StatusForbidden, "Forbidden"), nil
	}
	if targetUserID == user.ID {
		return httpx.Error(http.StatusBadRequest, "Cannot change your own role"), nil
	}
	ctx := r.Context()
	householdID := *user.HouseholdID

	// `body?.role`: a null body is fine here.
	body, _ := hhReadBodyOrEmpty(r)
	role, _ := body["role"].(string)
	if role != "admin" && role != "member" {
		return httpx.Error(http.StatusBadRequest, "Invalid role"), nil
	}

	member, err := hhTargetIsMember(ctx, d, householdID, targetUserID)
	if err != nil {
		return nil, err
	}
	if !member {
		return httpx.Error(http.StatusNotFound, "User not in household"), nil
	}
	if _, err := d.DB.ExecContext(ctx,
		"UPDATE household_members SET role = ? WHERE household_id = ? AND user_id = ?", role, householdID, targetUserID); err != nil {
		return nil, fmt.Errorf("update role: %w", err)
	}
	// The role rides in the session cache too.
	auth.InvalidateUserSessionCache(ctx, d, targetUserID)

	Broadcast(d, householdID, hhUpdated, hhEmptyPayload)
	return httpx.JSON(http.StatusOK, authOK{true}), nil
}

// HandleResolveInviteLink is handleResolveInviteLink: GET /api/invite/:id (public).
func HandleResolveInviteLink(d *httpx.Deps, r *http.Request, linkID string) (*httpx.Response, error) {
	var inviteCode, householdName string
	var expiresAt httpx.JSTime
	err := d.DB.QueryRowContext(r.Context(),
		"SELECT il.invite_code, il.expires_at, h.name as household_name FROM invite_links il JOIN households h ON h.id = il.household_id WHERE il.id = ? AND il.expires_at > NOW()",
		linkID).Scan(&inviteCode, &expiresAt, &householdName)
	if errors.Is(err, sql.ErrNoRows) {
		return httpx.Error(http.StatusNotFound, "Invite link expired or invalid"), nil
	}
	if err != nil {
		return nil, fmt.Errorf("resolve invite link: %w", err)
	}
	return httpx.JSON(http.StatusOK, struct {
		InviteCode    string       `json:"invite_code"`
		HouseholdName string       `json:"household_name"`
		ExpiresAt     httpx.JSTime `json:"expires_at"`
	}{inviteCode, householdName, expiresAt}), nil
}

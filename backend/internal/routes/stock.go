// Handlers of src/api/routes/stock.ts. Contract:
// tests/parity/contract/stock-stores-templates-receipts-ws-demo.md §1.
//
// upsertStock / subtractStock / replenishIfLow of the same TS file live where
// they are used: CheckOffItem and HandleUpdateItem (items.go) and
// internal/replenish.

package routes

import (
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"

	"github.com/schaerfl/stockd/backend/internal/auth"
	"github.com/schaerfl/stockd/backend/internal/config"
	"github.com/schaerfl/stockd/backend/internal/httpx"
	"github.com/schaerfl/stockd/backend/internal/middleware"
	"github.com/schaerfl/stockd/backend/internal/replenish"
)

// ---- JS semantics helpers (shared by stock, templates and receipts) -----------

// stockNewUUID is crypto.randomUUID(): a random version 4 UUID, lower-case.
func stockNewUUID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(fmt.Sprintf("crypto/rand: %v", err)) // never fails on supported platforms
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

// stockForbidden and stockNotFound are the 403 / 404 answers of the handlers
// of this file, templates.go and stores.go.
func stockForbidden() *httpx.Response { return httpx.Error(http.StatusForbidden, "Forbidden") }
func stockNotFound() *httpx.Response  { return httpx.Error(http.StatusNotFound, "Not found") }

// stockEmpty is the `{}` payload of the *_UPDATED broadcasts.
type stockEmpty struct{}

// stockOK is Response.json({ ok: true }).
type stockOK struct {
	OK bool `json:"ok"`
}

// errStockNullBody stands for the TypeError the TS handlers threw when the
// body was a JSON null (a property read on null): a 500.
var errStockNullBody = errors.New("request body is null")

// stockLenientBody is `await req.json().catch(() => ({}))` followed by the
// property reads of the handler: an unreadable or invalid body becomes an
// empty object. A JSON null is the one value those reads throw on
// (errStockNullBody); any other non-object (array, string, number, boolean)
// simply has none of the keys, i.e. it is an empty object here.
func stockLenientBody(r *http.Request) (map[string]any, error) {
	v, errRes := httpx.ReadJSON(r)
	if errRes != nil {
		return map[string]any{}, nil
	}
	if v == nil {
		return nil, errStockNullBody
	}
	if m, ok := v.(map[string]any); ok {
		return m, nil
	}
	return map[string]any{}, nil
}

// stockString is `typeof v === 'string'` plus the value.
func stockString(v any) (string, bool) {
	s, ok := v.(string)
	return s, ok
}

// stockTruthy is JS truthiness of a parsed JSON value.
func stockTruthy(v any) bool {
	switch t := v.(type) {
	case nil:
		return false
	case bool:
		return t
	case float64:
		return t != 0 && !math.IsNaN(t)
	case json.Number:
		return stockToNumber(t) != 0
	case string:
		return t != ""
	default: // arrays and objects
		return true
	}
}

// stockToString is String(v) for a parsed JSON value (array elements that are
// null become "", nested arrays are joined with ",").
func stockToString(v any) string {
	switch t := v.(type) {
	case nil:
		return "null"
	case bool:
		return strconv.FormatBool(t)
	case float64:
		return config.FormatJSNumber(t)
	case json.Number:
		return config.FormatJSNumber(stockToNumber(t))
	case string:
		return t
	case []any:
		parts := make([]string, len(t))
		for i, e := range t {
			if e != nil {
				parts[i] = stockToString(e)
			}
		}
		return strings.Join(parts, ",")
	default:
		return "[object Object]"
	}
}

// stockToNumber is Number(v) for a parsed JSON value.
func stockToNumber(v any) float64 {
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
	case json.Number:
		f, _ := strconv.ParseFloat(string(t), 64) // on ErrRange f is ±Inf or ±0, as JSON.parse yields
		return f
	case string:
		return config.JSNumber(t)
	case []any:
		return config.JSNumber(stockToString(t))
	default:
		return math.NaN()
	}
}

// stockFinite is Number.isFinite(n).
func stockFinite(n float64) bool { return !math.IsNaN(n) && !math.IsInf(n, 0) }

// stockParam turns a parsed JSON value into the bind parameter mysql2's
// execute() would have sent: numbers as DOUBLE, booleans as 0/1, arrays and
// objects as their JSON text, strings and null as they are.
func stockParam(v any) any {
	switch t := v.(type) {
	case []any, map[string]any:
		b, err := httpx.Marshal(t)
		if err != nil {
			return nil
		}
		return string(b)
	case json.Number:
		return stockToNumber(t)
	default:
		return v
	}
}

// ---- GET /api/stock --------------------------------------------------------------

type stockRowDTO struct {
	ID             string       `json:"id"`
	Name           string       `json:"name"`
	Quantity       float64      `json:"quantity"`
	TargetQuantity *float64     `json:"target_quantity"`
	MinQuantity    *float64     `json:"min_quantity"`
	AutoReplenish  bool         `json:"auto_replenish"`
	Unit           *string      `json:"unit"`
	CategoryID     *string      `json:"category_id"`
	CategoryName   *string      `json:"category_name"`
	CategoryEmoji  *string      `json:"category_emoji"`
	UpdatedAt      httpx.JSTime `json:"updated_at"`
}

// stockNullNumber is `v === null ? null : Number(v)` for a DECIMAL column.
func stockNullNumber(s sql.NullString) *float64 {
	if !s.Valid {
		return nil
	}
	f := config.JSNumber(s.String)
	return &f
}

func stockNullStr(s sql.NullString) *string {
	if !s.Valid {
		return nil
	}
	v := s.String
	return &v
}

// HandleGetStock is handleGetStock: GET /api/stock (session required).
func HandleGetStock(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return httpx.JSON(http.StatusOK, []stockRowDTO{}), nil
	}

	rows, err := d.DB.QueryContext(r.Context(),
		`SELECT s.id, s.name, s.quantity, s.target_quantity, s.min_quantity, s.auto_replenish, s.unit, s.category_id,
            c.name, c.emoji, s.updated_at
     FROM stock s
     LEFT JOIN categories c ON c.id = s.category_id
     WHERE s.household_id = ?
     ORDER BY c.sort_order, s.name`,
		*user.HouseholdID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]stockRowDTO, 0)
	for rows.Next() {
		var (
			row                              stockRowDTO
			quantity                         string
			target, minimum                  sql.NullString
			auto                             int64
			unit, categoryID, catName, emoji sql.NullString
		)
		if err := rows.Scan(&row.ID, &row.Name, &quantity, &target, &minimum, &auto, &unit, &categoryID, &catName, &emoji, &row.UpdatedAt); err != nil {
			return nil, err
		}
		row.Quantity = config.JSNumber(quantity)
		row.TargetQuantity = stockNullNumber(target)
		row.MinQuantity = stockNullNumber(minimum)
		row.AutoReplenish = auto == 1
		row.Unit = stockNullStr(unit)
		row.CategoryID = stockNullStr(categoryID)
		row.CategoryName = stockNullStr(catName)
		row.CategoryEmoji = stockNullStr(emoji)
		out = append(out, row)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return httpx.JSON(http.StatusOK, out), nil
}

// ---- POST /api/stock -------------------------------------------------------------

type stockAdded struct {
	ID       string  `json:"id"`
	Name     string  `json:"name"`
	Quantity float64 `json:"quantity"`
}

// HandleAddStock is handleAddStock: POST /api/stock (session required).
func HandleAddStock(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return httpx.Error(http.StatusBadRequest, "Join a household first"), nil
	}
	hh := *user.HouseholdID

	// sanitiseStrings(await req.json().catch(() => ({})))
	raw, errRes := httpx.ReadJSON(r)
	var body map[string]any
	switch {
	case errRes != nil:
		body = map[string]any{}
	case raw == nil:
		return nil, errStockNullBody
	default:
		body, _ = middleware.SanitiseStrings(raw).(map[string]any)
	}

	name, _ := stockString(body["name"])
	if name == "" || strings.Trim(name, config.JSWhitespace) == "" {
		return httpx.Error(http.StatusBadRequest, "Name is required"), nil
	}

	id := stockNewUUID()
	name = strings.Trim(name, config.JSWhitespace)
	quantity := stockToNumber(body["quantity"])
	if quantity == 0 || math.IsNaN(quantity) { // Number(q) || 1
		quantity = 1
	}
	quantity = math.Max(0, quantity)
	var unit, categoryID any // body.unit || null
	if stockTruthy(body["unit"]) {
		unit = stockParam(body["unit"])
	}
	if stockTruthy(body["category_id"]) {
		categoryID = stockParam(body["category_id"])
	}

	// Use upsert: if same name already exists, add to quantity
	if _, err := d.DB.ExecContext(r.Context(),
		`INSERT INTO stock (id, household_id, name, quantity, unit, category_id)
     VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE quantity = quantity + VALUES(quantity), unit = COALESCE(VALUES(unit), unit), category_id = COALESCE(VALUES(category_id), category_id)`,
		id, hh, name, quantity, unit, categoryID,
	); err != nil {
		return nil, err
	}

	Broadcast(d, hh, "STOCK_UPDATED", stockEmpty{})
	return httpx.JSON(http.StatusCreated, stockAdded{ID: id, Name: name, Quantity: quantity}), nil
}

// ---- PATCH /api/stock/:id --------------------------------------------------------

// HandleUpdateStock is handleUpdateStock: PATCH /api/stock/:id (session required).
func HandleUpdateStock(d *httpx.Deps, r *http.Request, user *auth.SessionUser, stockID string) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return stockForbidden(), nil
	}
	ctx := r.Context()
	hh := *user.HouseholdID

	var stockName string
	err := d.DB.QueryRowContext(ctx, "SELECT name FROM stock WHERE id = ? AND household_id = ?", stockID, hh).Scan(&stockName)
	if errors.Is(err, sql.ErrNoRows) {
		return stockNotFound(), nil
	}
	if err != nil {
		return nil, err
	}

	body, err := stockLenientBody(r)
	if err != nil {
		return nil, err
	}
	var updates []string
	var values []any

	invalidNumber := func() (*httpx.Response, error) { return httpx.Error(http.StatusBadRequest, "Invalid number"), nil }

	if v, ok := body["quantity"]; ok {
		n := stockToNumber(v)
		if !stockFinite(n) {
			return invalidNumber()
		}
		updates = append(updates, "quantity = ?")
		values = append(values, math.Max(0, n))
	}
	// null clears the target and returns the item to the low/ok indicator.
	for _, col := range []string{"target_quantity", "min_quantity"} {
		if v, ok := body[col]; ok {
			if v != nil && !stockFinite(stockToNumber(v)) {
				return invalidNumber()
			}
			updates = append(updates, col+" = ?")
			if v == nil {
				values = append(values, nil)
			} else {
				values = append(values, math.Max(0, stockToNumber(v)))
			}
		}
	}
	if v, ok := body["auto_replenish"]; ok {
		updates = append(updates, "auto_replenish = ?")
		if stockTruthy(v) {
			values = append(values, float64(1))
		} else {
			values = append(values, float64(0))
		}
	}
	if v, ok := body["unit"]; ok {
		updates = append(updates, "unit = ?")
		values = append(values, stockParam(v))
	}
	if v, ok := body["category_id"]; ok {
		updates = append(updates, "category_id = ?")
		values = append(values, stockParam(v))
	}

	if len(updates) == 0 {
		return httpx.Error(http.StatusBadRequest, "No fields to update"), nil
	}

	values = append(values, stockID)
	if _, err := d.DB.ExecContext(ctx, "UPDATE stock SET "+strings.Join(updates, ", ")+" WHERE id = ?", values...); err != nil {
		return nil, err
	}

	if _, ok := body["quantity"]; ok {
		// A replenish failure must never fail the quantity update itself.
		broadcast := func(householdID, msgType string, payload any) { Broadcast(d, householdID, msgType, payload) }
		_ = replenish.ReplenishIfLow(ctx, d.DB, hh, stockName, user.ID, broadcast)
	}

	Broadcast(d, hh, "STOCK_UPDATED", stockEmpty{})
	return httpx.JSON(http.StatusOK, stockOK{OK: true}), nil
}

// ---- DELETE /api/stock/:id -------------------------------------------------------

// HandleDeleteStock is handleDeleteStock: DELETE /api/stock/:id (session required).
func HandleDeleteStock(d *httpx.Deps, r *http.Request, user *auth.SessionUser, stockID string) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return stockForbidden(), nil
	}
	hh := *user.HouseholdID
	if _, err := d.DB.ExecContext(r.Context(), "DELETE FROM stock WHERE id = ? AND household_id = ?", stockID, hh); err != nil {
		return nil, err
	}
	Broadcast(d, hh, "STOCK_UPDATED", stockEmpty{})
	return httpx.JSON(http.StatusOK, stockOK{OK: true}), nil
}

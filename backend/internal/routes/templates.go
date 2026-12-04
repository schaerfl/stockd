// Handlers of src/api/routes/templates.ts. Contract:
// tests/parity/contract/stock-stores-templates-receipts-ws-demo.md §3.

package routes

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/schaerfl/stockd/backend/internal/auth"
	"github.com/schaerfl/stockd/backend/internal/config"
	"github.com/schaerfl/stockd/backend/internal/db"
	"github.com/schaerfl/stockd/backend/internal/httpx"
)

// errTplNullItem stands for the TypeError the TS handlers threw on a null
// entry of the `items` array (`item.name` on null) inside the transaction.
var errTplNullItem = errors.New("template item is null")

type tplItemDTO struct {
	ID            string  `json:"id"`
	Name          string  `json:"name"`
	Quantity      float64 `json:"quantity"`
	Unit          *string `json:"unit"`
	CategoryID    *string `json:"category_id"`
	CategoryName  *string `json:"category_name"`
	CategoryEmoji *string `json:"category_emoji"`
}

type tplDTO struct {
	ID        string           `json:"id"`
	Name      string           `json:"name"`
	Emoji     *string          `json:"emoji"`
	ItemCount int              `json:"item_count"`
	Items     []tplItemDTO     `json:"items"`
	CreatedAt httpx.NullJSTime `json:"created_at"`
}

// HandleGetTemplates is handleGetTemplates: GET /api/templates (session required).
func HandleGetTemplates(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return httpx.JSON(http.StatusOK, []tplDTO{}), nil
	}
	ctx := r.Context()

	templates := make([]tplDTO, 0)
	rows, err := d.DB.QueryContext(ctx,
		"SELECT id, name, emoji, created_at FROM templates WHERE household_id = ? ORDER BY created_at DESC",
		*user.HouseholdID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var t tplDTO
		var emoji sql.NullString
		if err := rows.Scan(&t.ID, &t.Name, &emoji, &t.CreatedAt); err != nil {
			return nil, err
		}
		t.Emoji = stockNullStr(emoji)
		templates = append(templates, t)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()

	for i := range templates {
		items, err := tplLoadItems(ctx, d, templates[i].ID)
		if err != nil {
			return nil, err
		}
		templates[i].Items = items
		templates[i].ItemCount = len(items)
	}
	return httpx.JSON(http.StatusOK, templates), nil
}

func tplLoadItems(ctx context.Context, d *httpx.Deps, templateID string) ([]tplItemDTO, error) {
	rows, err := d.DB.QueryContext(ctx,
		"SELECT ti.id, ti.name, ti.quantity, ti.unit, ti.category_id, c.name, c.emoji FROM template_items ti LEFT JOIN categories c ON c.id = ti.category_id WHERE ti.template_id = ? ORDER BY ti.sort_order",
		templateID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]tplItemDTO, 0)
	for rows.Next() {
		var it tplItemDTO
		var quantity string
		var unit, categoryID, catName, catEmoji sql.NullString
		if err := rows.Scan(&it.ID, &it.Name, &quantity, &unit, &categoryID, &catName, &catEmoji); err != nil {
			return nil, err
		}
		it.Quantity = config.JSNumber(quantity)
		it.Unit = stockNullStr(unit)
		it.CategoryID = stockNullStr(categoryID)
		it.CategoryName = stockNullStr(catName)
		it.CategoryEmoji = stockNullStr(catEmoji)
		items = append(items, it)
	}
	return items, rows.Err()
}

// tplDropForeignCategories is the loop of the create and update handlers: a
// category id (a string) that the household cannot use is replaced by null,
// not rejected. Entries that are not objects, and non-string ids, are left
// alone.
func tplDropForeignCategories(ctx context.Context, d *httpx.Deps, hh string, items []any) error {
	for _, it := range items {
		m, ok := it.(map[string]any)
		if !ok {
			continue
		}
		id, ok := m["category_id"].(string)
		if !ok {
			continue
		}
		var one int
		err := d.DB.QueryRowContext(ctx,
			"SELECT 1 FROM categories WHERE id = ? AND (household_id = ? OR household_id IS NULL)", id, hh).Scan(&one)
		if errors.Is(err, sql.ErrNoRows) {
			m["category_id"] = nil
			continue
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// tplInsertItems inserts the usable entries of a request's `items` array;
// the position is the request index, so skipped entries leave gaps.
func tplInsertItems(ctx context.Context, tx db.Querier, templateID string, items []any) error {
	for i, it := range items {
		if it == nil {
			return errTplNullItem // item.name on null throws
		}
		m, ok := it.(map[string]any)
		if !ok {
			continue // no .name on a number, string, boolean or array
		}
		name, isString := m["name"].(string)
		if !isString || name == "" {
			continue // !item.name || typeof item.name !== 'string'
		}
		quantity, unit, categoryID := any(float64(1)), any(nil), any(nil) // ?? 1, ?? null, ?? null
		if v := m["quantity"]; v != nil {
			quantity = stockParam(v)
		}
		if v := m["unit"]; v != nil {
			unit = stockParam(v)
		}
		if v := m["category_id"]; v != nil {
			categoryID = stockParam(v)
		}
		if _, err := tx.ExecContext(ctx,
			"INSERT INTO template_items (id, template_id, name, quantity, unit, category_id, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)",
			stockNewUUID(), templateID, strings.Trim(name, config.JSWhitespace), quantity, unit, categoryID, float64(i),
		); err != nil {
			return err
		}
	}
	return nil
}

type tplCreated struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Emoji any    `json:"emoji"`
}

// HandleCreateTemplate is handleCreateTemplate: POST /api/templates (session required).
func HandleCreateTemplate(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return httpx.Error(http.StatusBadRequest, "Join a household first"), nil
	}
	hh := *user.HouseholdID
	ctx := r.Context()

	body, errRes := stockBody(r, true)
	if errRes != nil {
		return errRes, nil
	}
	name, _ := body["name"].(string)
	name = strings.Trim(name, config.JSWhitespace)
	if name == "" {
		return httpx.Error(http.StatusBadRequest, "Name is required"), nil
	}

	items, hasItems := body["items"].([]any)
	if hasItems {
		if err := tplDropForeignCategories(ctx, d, hh, items); err != nil {
			return nil, err
		}
	}

	var emoji any = "📋" // body.emoji || '📋'
	if stockTruthy(body["emoji"]) {
		emoji = body["emoji"]
	}

	id := stockNewUUID()
	err := d.DB.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx,
			"INSERT INTO templates (id, household_id, name, emoji, created_by) VALUES (?, ?, ?, ?, ?)",
			id, hh, name, stockParam(emoji), user.ID,
		); err != nil {
			return err
		}
		// Add items if provided
		if hasItems {
			return tplInsertItems(ctx, tx, id, items)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	Broadcast(d, hh, "TEMPLATES_UPDATED", stockEmpty{})
	return httpx.JSON(http.StatusCreated, tplCreated{ID: id, Name: name, Emoji: emoji}), nil
}

// HandleUpdateTemplate is handleUpdateTemplate: PATCH /api/templates/:id (session required).
func HandleUpdateTemplate(d *httpx.Deps, r *http.Request, user *auth.SessionUser, templateID string) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return stockForbidden(), nil
	}
	hh := *user.HouseholdID
	ctx := r.Context()

	var existing string
	err := d.DB.QueryRowContext(ctx, "SELECT id FROM templates WHERE id = ? AND household_id = ?", templateID, hh).Scan(&existing)
	if errors.Is(err, sql.ErrNoRows) {
		return stockNotFound(), nil
	}
	if err != nil {
		return nil, err
	}

	body, errRes := stockBody(r, true)
	if errRes != nil {
		return errRes, nil
	}
	var updates []string
	var values []any

	if name, ok := body["name"].(string); ok {
		if name = strings.Trim(name, config.JSWhitespace); name != "" {
			updates = append(updates, "name = ?")
			values = append(values, name)
		}
	}
	if v, ok := body["emoji"]; ok {
		updates = append(updates, "emoji = ?")
		values = append(values, stockParam(v))
	}

	items, hasItems := body["items"].([]any)
	if hasItems {
		if err := tplDropForeignCategories(ctx, d, hh, items); err != nil {
			return nil, err
		}
	}

	err = d.DB.WithTx(ctx, func(tx *sql.Tx) error {
		if len(updates) > 0 {
			args := append(values, templateID)
			if _, err := tx.ExecContext(ctx, "UPDATE templates SET "+strings.Join(updates, ", ")+" WHERE id = ?", args...); err != nil {
				return err
			}
		}
		// Replace items if provided
		if hasItems {
			if _, err := tx.ExecContext(ctx, "DELETE FROM template_items WHERE template_id = ?", templateID); err != nil {
				return err
			}
			return tplInsertItems(ctx, tx, templateID, items)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	Broadcast(d, hh, "TEMPLATES_UPDATED", stockEmpty{})
	return httpx.JSON(http.StatusOK, stockOK{OK: true}), nil
}

// HandleDeleteTemplate is handleDeleteTemplate: DELETE /api/templates/:id (session required).
func HandleDeleteTemplate(d *httpx.Deps, r *http.Request, user *auth.SessionUser, templateID string) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return stockForbidden(), nil
	}
	hh := *user.HouseholdID
	if _, err := d.DB.ExecContext(r.Context(), "DELETE FROM templates WHERE id = ? AND household_id = ?", templateID, hh); err != nil {
		return nil, err
	}
	Broadcast(d, hh, "TEMPLATES_UPDATED", stockEmpty{})
	return httpx.JSON(http.StatusOK, stockOK{OK: true}), nil
}

type tplListCreated struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Emoji      any    `json:"emoji"`
	ItemsAdded int    `json:"items_added"`
}

type tplListUpdated struct {
	ID string `json:"id"`
}

// HandleCreateListFromTemplate is handleCreateListFromTemplate: POST /api/templates/:id/create-list (session required).
func HandleCreateListFromTemplate(d *httpx.Deps, r *http.Request, user *auth.SessionUser, templateID string) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return httpx.Error(http.StatusBadRequest, "Join a household first"), nil
	}
	hh := *user.HouseholdID
	ctx := r.Context()

	var tplName string
	var tplEmoji sql.NullString
	err := d.DB.QueryRowContext(ctx, "SELECT name, emoji FROM templates WHERE id = ? AND household_id = ?", templateID, hh).Scan(&tplName, &tplEmoji)
	if errors.Is(err, sql.ErrNoRows) {
		return httpx.Error(http.StatusNotFound, "Template not found"), nil
	}
	if err != nil {
		return nil, err
	}

	type tplCopy struct {
		name, quantity string
		unit, category sql.NullString
		sortOrder      int64
	}
	var items []tplCopy
	rows, err := d.DB.QueryContext(ctx, "SELECT name, quantity, unit, category_id, sort_order FROM template_items WHERE template_id = ? ORDER BY sort_order", templateID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var it tplCopy
		if err := rows.Scan(&it.name, &it.quantity, &it.unit, &it.category, &it.sortOrder); err != nil {
			return nil, err
		}
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()

	// const body = await req.json().catch(() => ({})); body?.name?.trim() || tpl.name
	// Not sanitised. An empty body, a JSON null and a body without that key
	// use the defaults (a body that is not valid JSON is a 400 since 2026-12);
	// a name that is not a string (and not null) has no .trim(): TypeError.
	bodyMap, errRes := tplOptionalBody(r)
	if errRes != nil {
		return errRes, nil
	}
	listName := tplName
	if v := bodyMap["name"]; v != nil {
		s, ok := v.(string)
		if !ok {
			return nil, errors.New("body.name.trim is not a function")
		}
		if s = strings.Trim(s, config.JSWhitespace); s != "" {
			listName = s
		}
	}
	var listEmoji any // body?.emoji || tpl.emoji
	if stockTruthy(bodyMap["emoji"]) {
		listEmoji = bodyMap["emoji"]
	} else if tplEmoji.Valid {
		listEmoji = tplEmoji.String
	}

	// Create list
	listID := stockNewUUID()
	err = d.DB.WithTx(ctx, func(tx *sql.Tx) error {
		// New lists go on top, same as a list created by hand.
		var minSort float64
		if err := tx.QueryRowContext(ctx,
			"SELECT COALESCE(MIN(sort_order), 0) AS min_sort FROM lists WHERE household_id = ?", hh,
		).Scan(&minSort); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx,
			"INSERT INTO lists (id, household_id, created_by, name, emoji, share_mode, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)",
			listID, hh, user.ID, listName, stockParam(listEmoji), "household", minSort-1,
		); err != nil {
			return err
		}

		// Copy template items into list
		for _, it := range items {
			if _, err := tx.ExecContext(ctx,
				"INSERT INTO items (id, list_id, name, quantity, unit, category_id, added_by, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
				stockNewUUID(), listID, it.name, config.JSNumber(it.quantity), stockNullStr(it.unit), stockNullStr(it.category), user.ID, float64(it.sortOrder),
			); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	Broadcast(d, hh, "LIST_UPDATED", tplListUpdated{ID: listID})
	return httpx.JSON(http.StatusCreated, tplListCreated{ID: listID, Name: listName, Emoji: listEmoji, ItemsAdded: len(items)}), nil
}

// tplOptionalBody reads the optional body of create-list: no body (or only
// whitespace) and a JSON null mean "no overrides" (nil map, which reads as
// empty), a non-empty body that is not valid JSON is 400 {"error":"Invalid
// JSON"} (fixed after the Go port, 2026-12; it used to be taken as {}).
func tplOptionalBody(r *http.Request) (map[string]any, *httpx.Response) {
	if r.Body == nil {
		return nil, nil
	}
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		return nil, httpx.Error(http.StatusBadRequest, "Invalid JSON")
	}
	if len(bytes.TrimSpace(bytes.TrimPrefix(raw, []byte("\xef\xbb\xbf")))) == 0 {
		return nil, nil
	}
	r.Body = io.NopCloser(bytes.NewReader(raw))
	v, errRes := httpx.ReadJSON(r)
	if errRes != nil {
		return nil, errRes
	}
	m, _ := v.(map[string]any)
	return m, nil
}

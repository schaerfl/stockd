// Handlers of src/api/routes/lists.ts. Contract:
// tests/parity/contract/lists-items.md §1.

package routes

import (
	"context"
	"crypto/rand"
	"database/sql"
	"fmt"
	"net/http"
	"strings"

	"github.com/schaerfl/stockd/backend/internal/auth"
	"github.com/schaerfl/stockd/backend/internal/db"
	"github.com/schaerfl/stockd/backend/internal/httpx"
	"github.com/schaerfl/stockd/backend/internal/middleware"
)

// ---- schemas (validate.ts) ----------------------------------------------------

var listsCreateSchema = middleware.Object(
	middleware.Field("name", middleware.String().Min(1).Max(100)),
	middleware.Field("emoji", middleware.String().Max(8).Optional().Default("🛒")),
	middleware.Field("store", middleware.String().Max(100).Optional()),
	middleware.Field("store_ids", middleware.Array(middleware.String().GUID()).Optional()),
)

var listsUpdateSchema = middleware.Object(
	middleware.Field("name", middleware.String().Min(1).Max(100).Optional()),
	middleware.Field("emoji", middleware.String().Max(8).Optional()),
	middleware.Field("store", middleware.String().Max(100).Nullable().Optional()),
	middleware.Field("store_ids", middleware.Array(middleware.String().GUID()).Optional()),
	middleware.Field("is_archived", middleware.Bool().Optional()),
)

// listsUpdateKeys is listsUpdateSchema's key order: the order of the parsed
// object's keys when it is spread into the LIST_UPDATED payload.
var listsUpdateKeys = []string{"name", "emoji", "store", "store_ids", "is_archived"}

// listsReorderSchema is shared by PUT /api/lists/order and PUT /api/lists/:id/items/order.
var listsReorderSchema = middleware.Object(
	middleware.Field("ids", middleware.Array(middleware.String().GUID()).Min(1).Max(500)),
)

// ---- small helpers shared with items.go ----------------------------------------

// listsNewUUID is crypto.randomUUID(): a random version 4 UUID, lower-case.
func listsNewUUID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(fmt.Sprintf("crypto/rand: %v", err)) // never fails on supported platforms
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

// listsForbidden is the 403 every handler but POST /api/lists answers
// without a household.
func listsForbidden() *httpx.Response { return httpx.Error(http.StatusForbidden, "Forbidden") }

func listsNotFound() *httpx.Response { return httpx.Error(http.StatusNotFound, "Not found") }

// listsExists reports whether the query returns at least one row.
func listsExists(ctx context.Context, q db.Querier, query string, args ...any) (bool, error) {
	rows, err := q.QueryContext(ctx, query, args...)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	found := rows.Next()
	return found, rows.Err()
}

// listsOwnList is `SELECT id FROM lists WHERE id = ? AND household_id = ?`.
func listsOwnList(ctx context.Context, d *httpx.Deps, listID, householdID string) (bool, error) {
	return listsExists(ctx, d.DB, "SELECT id FROM lists WHERE id = ? AND household_id = ?", listID, householdID)
}

// listsPlaceholders is "?, ?, …" for n values (what mysql2's IN (?) expands to).
func listsPlaceholders(n int) string {
	return strings.TrimSuffix(strings.Repeat("?, ", n), ", ")
}

// listsOwnedStoreIDs is ownedStoreIds (lib/ownership.ts): the subset of ids
// that are stores of the household, in request order, duplicates kept. The
// membership test is exact string equality on the stored id (a JS Set),
// although MySQL matched the IN case-insensitively.
func listsOwnedStoreIDs(ctx context.Context, d *httpx.Deps, householdID string, ids []string) ([]string, error) {
	if len(ids) == 0 {
		return []string{}, nil
	}
	args := make([]any, 0, len(ids)+1)
	args = append(args, householdID)
	for _, id := range ids {
		args = append(args, id)
	}
	rows, err := d.DB.QueryContext(ctx, "SELECT id FROM stores WHERE household_id = ? AND id IN ("+listsPlaceholders(len(ids))+")", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	owned := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		owned[id] = true
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := []string{}
	for _, id := range ids {
		if owned[id] {
			out = append(out, id)
		}
	}
	return out, nil
}

// listsStrings converts a parsed array of strings.
func listsStrings(v any) []string {
	arr, _ := v.([]any)
	out := make([]string, 0, len(arr))
	for _, e := range arr {
		s, _ := e.(string)
		out = append(out, s)
	}
	return out
}

// listsSanitise is sanitiseStrings(parsed.data) for a parsed body.
func listsSanitise(body map[string]any) map[string]any {
	return middleware.SanitiseStrings(body).(map[string]any)
}

// listsBodyObj is `{...data}` for a parsed body: the present keys in schema order.
func listsBodyObj(body map[string]any, keys []string) httpx.Obj {
	var o httpx.Obj
	for _, k := range keys {
		if v, ok := body[k]; ok {
			o = append(o, httpx.KV{K: k, V: v})
		}
	}
	return o
}

// ---- handlers -------------------------------------------------------------------

type listsStoreRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type listsMember struct {
	ID       string `json:"id"`
	Username string `json:"username"`
}

type listsDTO struct {
	ID           string          `json:"id"`
	Name         string          `json:"name"`
	Emoji        string          `json:"emoji"`
	Store        *string         `json:"store"`
	Stores       []listsStoreRef `json:"stores"`
	TotalItems   int64           `json:"total_items"`
	CheckedItems int64           `json:"checked_items"`
	CreatedAt    httpx.JSTime    `json:"created_at"`
	UpdatedAt    httpx.JSTime    `json:"updated_at"`
	Members      []listsMember   `json:"members"`
}

// HandleGetLists is handleGetLists: GET /api/lists (session required).
func HandleGetLists(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return httpx.JSON(http.StatusOK, []any{}), nil
	}
	ctx := r.Context()
	hh := *user.HouseholdID

	rows, err := d.DB.QueryContext(ctx,
		`SELECT l.id, l.name, l.emoji, l.store, l.created_at, l.updated_at,
       (SELECT COUNT(*) FROM items i WHERE i.list_id = l.id) as total_items,
       (SELECT COUNT(*) FROM items i WHERE i.list_id = l.id AND i.is_checked = 1) as checked_items
     FROM lists l
     WHERE l.household_id = ? AND l.is_archived = 0
     ORDER BY l.sort_order, l.updated_at DESC`, hh)
	if err != nil {
		return nil, err
	}
	lists := []listsDTO{}
	for rows.Next() {
		var l listsDTO
		var store sql.NullString
		if err := rows.Scan(&l.ID, &l.Name, &l.Emoji, &store, &l.CreatedAt, &l.UpdatedAt, &l.TotalItems, &l.CheckedItems); err != nil {
			rows.Close()
			return nil, err
		}
		if store.Valid {
			l.Store = &store.String
		}
		lists = append(lists, l)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	// Members are identical for every list and the stores come back in a
	// single IN-query.
	members := []listsMember{}
	mrows, err := d.DB.QueryContext(ctx,
		"SELECT u.id, u.username FROM household_members hm JOIN users u ON u.id = hm.user_id WHERE hm.household_id = ?", hh)
	if err != nil {
		return nil, err
	}
	for mrows.Next() {
		var m listsMember
		if err := mrows.Scan(&m.ID, &m.Username); err != nil {
			mrows.Close()
			return nil, err
		}
		members = append(members, m)
	}
	mrows.Close()
	if err := mrows.Err(); err != nil {
		return nil, err
	}

	storesByList := map[string][]listsStoreRef{}
	if len(lists) > 0 {
		args := make([]any, len(lists))
		for i, l := range lists {
			args[i] = l.ID
		}
		srows, err := d.DB.QueryContext(ctx,
			"SELECT ls.list_id, s.id, s.name FROM list_stores ls JOIN stores s ON s.id = ls.store_id WHERE ls.list_id IN ("+listsPlaceholders(len(lists))+")", args...)
		if err != nil {
			return nil, err
		}
		for srows.Next() {
			var listID string
			var s listsStoreRef
			if err := srows.Scan(&listID, &s.ID, &s.Name); err != nil {
				srows.Close()
				return nil, err
			}
			storesByList[listID] = append(storesByList[listID], s)
		}
		srows.Close()
		if err := srows.Err(); err != nil {
			return nil, err
		}
	}

	for i := range lists {
		lists[i].Stores = storesByList[lists[i].ID]
		if lists[i].Stores == nil {
			lists[i].Stores = []listsStoreRef{}
		}
		lists[i].Members = members
	}
	return httpx.JSON(http.StatusOK, lists), nil
}

type listsArchivedDTO struct {
	ID           string       `json:"id"`
	Name         string       `json:"name"`
	Emoji        string       `json:"emoji"`
	TotalItems   int64        `json:"total_items"`
	CheckedItems int64        `json:"checked_items"`
	ArchivedAt   httpx.JSTime `json:"archived_at"`
}

// HandleGetArchivedLists is handleGetArchivedLists: GET /api/lists/archived (session required).
func HandleGetArchivedLists(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return httpx.JSON(http.StatusOK, []any{}), nil
	}
	rows, err := d.DB.QueryContext(r.Context(),
		`SELECT l.id, l.name, l.emoji, l.archived_at, l.updated_at,
       (SELECT COUNT(*) FROM items i WHERE i.list_id = l.id) as total_items,
       (SELECT COUNT(*) FROM items i WHERE i.list_id = l.id AND i.is_checked = 1) as checked_items
     FROM lists l
     WHERE l.household_id = ? AND l.is_archived = 1
     ORDER BY COALESCE(l.archived_at, l.updated_at) DESC`, *user.HouseholdID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []listsArchivedDTO{}
	for rows.Next() {
		var l listsArchivedDTO
		var archivedAt httpx.NullJSTime
		var updatedAt httpx.JSTime
		if err := rows.Scan(&l.ID, &l.Name, &l.Emoji, &archivedAt, &updatedAt, &l.TotalItems, &l.CheckedItems); err != nil {
			return nil, err
		}
		// archived_at || updated_at
		l.ArchivedAt = updatedAt
		if archivedAt.Valid {
			l.ArchivedAt = httpx.JSTime(archivedAt.Time)
		}
		out = append(out, l)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return httpx.JSON(http.StatusOK, out), nil
}

type listsCreatedDTO struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Emoji string `json:"emoji"`
}

type listsUpdatedCreated struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// HandleCreateList is handleCreateList: POST /api/lists (session required).
func HandleCreateList(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return httpx.Error(http.StatusBadRequest, "Join a household first"), nil
	}
	body, errRes := middleware.ParseBody(r, listsCreateSchema)
	if errRes != nil {
		return errRes, nil
	}
	data := listsSanitise(body)
	ctx := r.Context()
	id := listsNewUUID()
	hh := *user.HouseholdID
	name := data["name"].(string)
	emoji := data["emoji"].(string)
	var store any // data.store ?? null
	if s, ok := data["store"].(string); ok {
		store = s
	}

	// Store ids from another household are silently dropped.
	var storeIDs []string
	if raw, ok := data["store_ids"]; ok {
		var err error
		if storeIDs, err = listsOwnedStoreIDs(ctx, d, hh, listsStrings(raw)); err != nil {
			return nil, err
		}
	}

	err := d.DB.WithTx(ctx, func(tx *sql.Tx) error {
		// New lists go above every existing one.
		var minSort float64
		if err := tx.QueryRowContext(ctx,
			"SELECT COALESCE(MIN(sort_order), 0) AS min_sort FROM lists WHERE household_id = ?", hh,
		).Scan(&minSort); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx,
			"INSERT INTO lists (id, household_id, created_by, name, emoji, store, share_mode, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
			id, hh, user.ID, name, emoji, store, "household", minSort-1,
		); err != nil {
			return err
		}
		for _, storeID := range storeIDs {
			if _, err := tx.ExecContext(ctx, "INSERT INTO list_stores (list_id, store_id) VALUES (?, ?)", id, storeID); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	Broadcast(d, hh, "LIST_UPDATED", listsUpdatedCreated{ID: id, Name: name})
	return httpx.JSON(http.StatusCreated, listsCreatedDTO{ID: id, Name: name, Emoji: emoji}), nil
}

// HandleUpdateList is handleUpdateList: PATCH /api/lists/:id (session required).
func HandleUpdateList(d *httpx.Deps, r *http.Request, user *auth.SessionUser, listID string) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return listsForbidden(), nil
	}
	ctx := r.Context()
	hh := *user.HouseholdID
	found, err := listsOwnList(ctx, d, listID, hh)
	if err != nil {
		return nil, err
	}
	if !found {
		return listsNotFound(), nil
	}

	body, errRes := middleware.ParseBody(r, listsUpdateSchema)
	if errRes != nil {
		return errRes, nil
	}
	data := listsSanitise(body)

	var updates []string
	var values []any
	for _, col := range []string{"name", "emoji", "store"} {
		if v, ok := data[col]; ok {
			updates = append(updates, col+" = ?")
			values = append(values, v) // string or nil (store: null)
		}
	}
	if v, ok := data["is_archived"]; ok {
		updates = append(updates, "is_archived = ?")
		if v.(bool) {
			values = append(values, float64(1))
		} else {
			values = append(values, float64(0))
		}
	}

	rawStoreIDs, hasStoreIDs := data["store_ids"]
	var storeIDs []string
	if hasStoreIDs {
		if storeIDs, err = listsOwnedStoreIDs(ctx, d, hh, listsStrings(rawStoreIDs)); err != nil {
			return nil, err
		}
	}

	err = d.DB.WithTx(ctx, func(tx *sql.Tx) error {
		if len(updates) > 0 {
			args := append(values, listID, hh)
			if _, err := tx.ExecContext(ctx, "UPDATE lists SET "+strings.Join(updates, ", ")+" WHERE id = ? AND household_id = ?", args...); err != nil {
				return err
			}
		}
		if hasStoreIDs {
			if _, err := tx.ExecContext(ctx, "DELETE FROM list_stores WHERE list_id = ?", listID); err != nil {
				return err
			}
			for _, storeID := range storeIDs {
				if _, err := tx.ExecContext(ctx, "INSERT INTO list_stores (list_id, store_id) VALUES (?, ?)", listID, storeID); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	if len(updates) == 0 && !hasStoreIDs {
		return httpx.Error(http.StatusBadRequest, "No fields to update"), nil
	}

	payload := append(httpx.Obj{{K: "id", V: listID}}, listsBodyObj(data, listsUpdateKeys)...)
	Broadcast(d, hh, "LIST_UPDATED", payload)
	return httpx.JSON(http.StatusOK, listsOK{OK: true}), nil
}

// listsOK is {"ok":true}.
type listsOK struct {
	OK bool `json:"ok"`
}

// HandleReorderLists is handleReorderLists: PUT /api/lists/order (session
// required). Ids outside the household are ignored rather than rejected.
func HandleReorderLists(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return listsForbidden(), nil
	}
	body, errRes := middleware.ParseBody(r, listsReorderSchema)
	if errRes != nil {
		return errRes, nil
	}
	ctx := r.Context()
	hh := *user.HouseholdID
	ids := listsStrings(body["ids"])
	err := d.DB.WithTx(ctx, func(tx *sql.Tx) error {
		for index, listID := range ids {
			if _, err := tx.ExecContext(ctx,
				"UPDATE lists SET sort_order = ?, updated_at = updated_at WHERE id = ? AND household_id = ?",
				float64(index), listID, hh,
			); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	Broadcast(d, hh, "LIST_UPDATED", httpx.Obj{{K: "reordered", V: true}})
	return httpx.JSON(http.StatusOK, listsOK{OK: true}), nil
}

// HandleDeleteList is handleDeleteList: DELETE /api/lists/:id (session required).
func HandleDeleteList(d *httpx.Deps, r *http.Request, user *auth.SessionUser, listID string) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return listsForbidden(), nil
	}
	ctx := r.Context()
	hh := *user.HouseholdID
	found, err := listsOwnList(ctx, d, listID, hh)
	if err != nil {
		return nil, err
	}
	if !found {
		return listsNotFound(), nil
	}
	if _, err := d.DB.ExecContext(ctx, "DELETE FROM lists WHERE id = ? AND household_id = ?", listID, hh); err != nil {
		return nil, err
	}
	Broadcast(d, hh, "LIST_DELETED", httpx.Obj{{K: "id", V: listID}})
	return httpx.JSON(http.StatusOK, listsOK{OK: true}), nil
}

// HandleArchiveList is handleArchiveList: POST /api/lists/:id/archive (session required).
func HandleArchiveList(d *httpx.Deps, r *http.Request, user *auth.SessionUser, listID string) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return listsForbidden(), nil
	}
	ctx := r.Context()
	hh := *user.HouseholdID
	found, err := listsOwnList(ctx, d, listID, hh)
	if err != nil {
		return nil, err
	}
	if !found {
		return listsNotFound(), nil
	}
	if _, err := d.DB.ExecContext(ctx, "UPDATE lists SET is_archived = 1, archived_at = NOW() WHERE id = ?", listID); err != nil {
		return nil, err
	}
	Broadcast(d, hh, "LIST_UPDATED", httpx.Obj{{K: "id", V: listID}, {K: "archived", V: true}})
	return httpx.JSON(http.StatusOK, listsOK{OK: true}), nil
}

// HandleClearList is handleClearList: POST /api/lists/:id/clear (session
// required): uncheck every item, without touching stock.
func HandleClearList(d *httpx.Deps, r *http.Request, user *auth.SessionUser, listID string) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return listsForbidden(), nil
	}
	ctx := r.Context()
	hh := *user.HouseholdID
	found, err := listsOwnList(ctx, d, listID, hh)
	if err != nil {
		return nil, err
	}
	if !found {
		return listsNotFound(), nil
	}
	if _, err := d.DB.ExecContext(ctx,
		"UPDATE items SET is_checked = 0, checked_by = NULL, checked_at = NULL WHERE list_id = ?", listID); err != nil {
		return nil, err
	}
	Broadcast(d, hh, "LIST_UPDATED", httpx.Obj{{K: "id", V: listID}, {K: "cleared", V: true}})
	Broadcast(d, hh, "ITEM_UPDATED", httpx.Obj{{K: "listId", V: listID}})
	return httpx.JSON(http.StatusOK, listsOK{OK: true}), nil
}

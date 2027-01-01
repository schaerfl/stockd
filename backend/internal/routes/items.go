// Handlers of src/api/routes/items.ts (items, categories, item history,
// search) plus the Quickwit hooks. Contract:
// tests/parity/contract/lists-items.md §2–§6.

package routes

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/schaerfl/stockd/backend/internal/auth"
	"github.com/schaerfl/stockd/backend/internal/config"
	"github.com/schaerfl/stockd/backend/internal/fuzzy"
	"github.com/schaerfl/stockd/backend/internal/httpx"
	"github.com/schaerfl/stockd/backend/internal/middleware"
	"github.com/schaerfl/stockd/backend/internal/quickwit"
	"github.com/schaerfl/stockd/backend/internal/replenish"
)

// ---- schemas (validate.ts) ----------------------------------------------------

var itemsAddSchema = middleware.Object(
	middleware.Field("name", middleware.String().Min(1).Max(200)),
	middleware.Field("quantity", middleware.Number().Positive().Max(99999).Optional().Default(1)),
	middleware.Field("unit", middleware.String().Max(20).Optional()),
	middleware.Field("category_id", middleware.String().Max(36).Optional()),
	middleware.Field("note", middleware.String().Max(500).Optional()),
	middleware.Field("store_id", middleware.String().GUID().Optional()),
	middleware.Field("price", middleware.Number().Min(0).Max(99999).Optional().Default(0)),
)

var itemsUpdateSchema = middleware.Object(
	middleware.Field("name", middleware.String().Min(1).Max(200).Optional()),
	middleware.Field("quantity", middleware.Number().Positive().Max(99999).Optional()),
	middleware.Field("unit", middleware.String().Max(20).Nullable().Optional()),
	middleware.Field("category_id", middleware.String().Max(36).Nullable().Optional()),
	middleware.Field("note", middleware.String().Max(500).Nullable().Optional()),
	middleware.Field("store_id", middleware.String().GUID().Nullable().Optional()),
	middleware.Field("price", middleware.Number().Min(0).Max(99999).Optional()),
	middleware.Field("is_checked", middleware.Bool().Optional()),
	middleware.Field("sort_order", middleware.Number().Int().Optional()),
)

var itemsCreateHistorySchema = middleware.Object(
	middleware.Field("name", middleware.String().Min(1).Max(200)),
	middleware.Field("description", middleware.String().Max(500).Optional()),
	middleware.Field("category_id", middleware.String().Max(36).Optional()),
	middleware.Field("quantity", middleware.Number().Positive().Max(99999).Optional().Default(1)),
	middleware.Field("unit", middleware.String().Max(20).Optional()),
	middleware.Field("store_id", middleware.String().GUID().Optional()),
	middleware.Field("price", middleware.Number().Min(0).Max(99999).Optional().Default(0)),
)

var itemsUpdateHistorySchema = middleware.Object(
	middleware.Field("name", middleware.String().Min(1).Max(200).Optional()),
	middleware.Field("description", middleware.String().Max(500).Nullable().Optional()),
	middleware.Field("category_id", middleware.String().Max(36).Nullable().Optional()),
	middleware.Field("quantity", middleware.Number().Min(0).Max(99999).Optional()),
	middleware.Field("unit", middleware.String().Max(20).Nullable().Optional()),
	middleware.Field("store_id", middleware.String().GUID().Nullable().Optional()),
	middleware.Field("price", middleware.Number().Min(0).Max(99999).Optional()),
)

var itemsCreateCategorySchema = middleware.Object(
	middleware.Field("name", middleware.String().Min(1).Max(50)),
	middleware.Field("emoji", middleware.String().Min(1).Max(8)),
)

var itemsUpdateCategorySchema = middleware.Object(
	middleware.Field("name", middleware.String().Min(1).Max(50).Optional()),
	middleware.Field("emoji", middleware.String().Min(1).Max(8).Optional()),
)

var itemsSetupCategoriesSchema = middleware.Object(
	middleware.Field("categories", middleware.Array(middleware.Object(
		middleware.Field("id", middleware.String().Max(36)),
		middleware.Field("name", middleware.String().Max(100)),
	)).Min(0).Max(50)),
)

// ---- helpers ----------------------------------------------------------------------

// itemsNumber is Number(v) for a DECIMAL column (mysql2 returned a string).
func itemsNumber(s string) float64 { return config.JSNumber(s) }

// itemsNullStr turns a nullable column into *string (null in JSON).
func itemsNullStr(s sql.NullString) *string {
	if !s.Valid {
		return nil
	}
	v := s.String
	return &v
}

// itemsArg is `v ?? null` for an optional parsed body field.
func itemsArg(body map[string]any, key string) any {
	if v, ok := body[key]; ok {
		return v
	}
	return nil
}

// itemsInvalidate is redisInvalidateQueryCache(householdId).
func itemsInvalidate(ctx context.Context, d *httpx.Deps, hh string) {
	d.Redis.InvalidateQueryCache(ctx, hh)
}

// itemsIsOwnedCategory is isOwnedCategory: a category of the household or
// a global default.
func itemsIsOwnedCategory(ctx context.Context, d *httpx.Deps, hh, id string) (bool, error) {
	return listsExists(ctx, d.DB, "SELECT 1 FROM categories WHERE id = ? AND (household_id = ? OR household_id IS NULL)", id, hh)
}

// itemsIsOwnedStore is isOwnedStore: a store of the household.
func itemsIsOwnedStore(ctx context.Context, d *httpx.Deps, hh, id string) (bool, error) {
	return listsExists(ctx, d.DB, "SELECT 1 FROM stores WHERE id = ? AND household_id = ?", id, hh)
}

// itemsCheckCategory is the category half of itemsCheckOwnership: a string
// category_id must be a category of the household or a global default, else
// 400 Invalid category (null clears the field). Also used by the item history
// handlers.
func itemsCheckCategory(ctx context.Context, d *httpx.Deps, hh string, data map[string]any) (*httpx.Response, error) {
	if id, ok := data["category_id"].(string); ok {
		owned, err := itemsIsOwnedCategory(ctx, d, hh, id)
		if err != nil {
			return nil, err
		}
		if !owned {
			return httpx.Error(http.StatusBadRequest, "Invalid category"), nil
		}
	}
	return nil, nil
}

// itemsCheckOwnership runs the category, then the store check of the add and
// update handlers (only for string values; null clears the field).
func itemsCheckOwnership(ctx context.Context, d *httpx.Deps, hh string, data map[string]any) (*httpx.Response, error) {
	if res, err := itemsCheckCategory(ctx, d, hh, data); res != nil || err != nil {
		return res, err
	}
	if id, ok := data["store_id"].(string); ok {
		owned, err := itemsIsOwnedStore(ctx, d, hh, id)
		if err != nil {
			return nil, err
		}
		if !owned {
			return httpx.Error(http.StatusBadRequest, "Invalid store"), nil
		}
	}
	return nil, nil
}

// jsObjectOrder is the iteration order of a plain JS object used as a map
// (Object.keys / Object.values): array-index keys ("0".."4294967294" in
// canonical form) first in ascending numeric order, then every other key in
// insertion order.
type jsObjectOrder struct {
	keys []string
}

func (o *jsObjectOrder) add(key string) { o.keys = append(o.keys, key) }

func (o *jsObjectOrder) ordered() []string {
	var idx, rest []string
	for _, k := range o.keys {
		if jsArrayIndex(k) {
			idx = append(idx, k)
		} else {
			rest = append(rest, k)
		}
	}
	slices.SortFunc(idx, func(a, b string) int {
		x, _ := strconv.ParseUint(a, 10, 64)
		y, _ := strconv.ParseUint(b, 10, 64)
		return cmp.Compare(x, y)
	})
	return append(idx, rest...)
}

func jsArrayIndex(k string) bool {
	if k == "" || len(k) > 10 || (len(k) > 1 && k[0] == '0') {
		return false
	}
	for i := 0; i < len(k); i++ {
		if k[i] < '0' || k[i] > '9' {
			return false
		}
	}
	n, err := strconv.ParseUint(k, 10, 64)
	return err == nil && n < 4294967295
}

// jsInheritedKey reports whether a lower-cased key names a property every
// plain object inherits: `grouped[key]` is then truthy without an own entry.
func jsInheritedKey(k string) bool { return k == "constructor" || k == "__proto__" }

// ---- URLSearchParams -------------------------------------------------------------

// itemsSearchParam is new URL(req.url).searchParams.get(name) || ”: the
// first value of name in the query (WHATWG form-urlencoded parsing: '&'
// separators, '+' as space, lenient percent-decoding, UTF-8 with U+FFFD).
func itemsSearchParam(r *http.Request, name string) string {
	raw := r.RequestURI
	i := strings.IndexByte(raw, '?')
	if i < 0 {
		return ""
	}
	query := raw[i+1:]
	if j := strings.IndexByte(query, '#'); j >= 0 {
		query = query[:j]
	}
	for _, seq := range strings.Split(query, "&") {
		if seq == "" {
			continue
		}
		k, v, _ := strings.Cut(seq, "=")
		if itemsFormDecode(k) == name {
			return itemsFormDecode(v)
		}
	}
	return ""
}

func itemsFormDecode(s string) string {
	b := []byte(strings.ReplaceAll(s, "+", " "))
	out := make([]byte, 0, len(b))
	for i := 0; i < len(b); i++ {
		if b[i] == '%' && i+2 < len(b) && isHex(b[i+1]) && isHex(b[i+2]) {
			out = append(out, unhex(b[i+1])<<4|unhex(b[i+2]))
			i += 2
			continue
		}
		out = append(out, b[i])
	}
	return itemsUTF8Decode(out)
}

func isHex(c byte) bool {
	return '0' <= c && c <= '9' || 'a' <= c && c <= 'f' || 'A' <= c && c <= 'F'
}

func unhex(c byte) byte {
	switch {
	case c <= '9':
		return c - '0'
	case c >= 'a':
		return c - 'a' + 10
	default:
		return c - 'A' + 10
	}
}

// itemsUTF8Decode is the WHATWG UTF-8 decoder (no BOM stripping): each
// maximal ill-formed subpart becomes one U+FFFD.
func itemsUTF8Decode(b []byte) string {
	if utf8.Valid(b) {
		return string(b)
	}
	var sb strings.Builder
	for i := 0; i < len(b); {
		r, size := utf8.DecodeRune(b[i:])
		if r != utf8.RuneError || size > 1 {
			sb.WriteRune(r)
			i += size
			continue
		}
		sb.WriteRune(utf8.RuneError)
		i += itemsIllFormedLen(b[i:])
	}
	return sb.String()
}

func itemsIllFormedLen(b []byte) int {
	c := b[0]
	need := 0
	lo, hi := byte(0x80), byte(0xBF)
	switch {
	case c >= 0xC2 && c <= 0xDF:
		need = 1
	case c >= 0xE0 && c <= 0xEF:
		need = 2
		if c == 0xE0 {
			lo = 0xA0
		} else if c == 0xED {
			hi = 0x9F
		}
	case c >= 0xF0 && c <= 0xF4:
		need = 3
		if c == 0xF0 {
			lo = 0x90
		} else if c == 0xF4 {
			hi = 0x8F
		}
	default:
		return 1
	}
	n := 1
	for k := 0; k < need && n < len(b); k++ {
		if b[n] < lo || b[n] > hi {
			break
		}
		lo, hi = 0x80, 0xBF
		n++
	}
	return n
}

// ---- Quickwit ---------------------------------------------------------------------

var (
	itemsSearchIndexOnce sync.Once
	itemsSearchIndexC    *quickwit.Client
)

// itemsSearchIndex is the process-wide Quickwit client (lib/quickwit.ts
// module state: one failure log per process).
func itemsSearchIndex(d *httpx.Deps) *quickwit.Client {
	itemsSearchIndexOnce.Do(func() {
		itemsSearchIndexC = quickwit.New(d.Cfg.QuickwitURL, d.Cfg.DemoMode)
	})
	return itemsSearchIndexC
}

// itemsIndexInQuickwit is indexInQuickwit: fire-and-forget, the response
// never waits on (or fails because of) the optional index.
func itemsIndexInQuickwit(d *httpx.Deps, hh, name, description string) {
	c := itemsSearchIndex(d)
	if !c.Enabled() {
		return
	}
	trimmed := fuzzy.JSTrim(name)
	doc := quickwit.Doc{
		DocID:        hh + ":" + fuzzy.JSLower(trimmed),
		HouseholdID:  hh,
		Name:         trimmed,
		Description:  description,
		CategoryName: "",
	}
	go c.IndexItems(context.Background(), []quickwit.Doc{doc}) // bounded by quickwit.RequestTimeout
}

// InitSearch is the initQuickwit hook (lib/quickwit.ts), called once at
// startup after the WebSocket init. A no-op (no connection attempt, no log
// line) without QUICKWIT_URL; failures are logged once and never returned.
func InitSearch(ctx context.Context, d *httpx.Deps) error {
	itemsSearchIndex(d).Init(ctx)
	return nil
}

// reindexBatchSize is BATCH_SIZE of scripts/reindex-quickwit.ts.
const reindexBatchSize = 500

// ReindexSearch backs the `stockd reindex-quickwit` subcommand
// (src/api/scripts/reindex-quickwit.ts): one document per distinct
// (household, lower-cased trimmed name) from item_history and the items on
// active lists, sent in batches. Quickwit failures are logged once and do
// not fail the run; a database error does.
func ReindexSearch(ctx context.Context, d *httpx.Deps) error {
	c := itemsSearchIndex(d)
	if !c.Enabled() {
		fmt.Println("[reindex-quickwit] QUICKWIT_URL is not set — nothing to do.")
		return nil
	}
	c.Init(ctx)

	rows, err := d.DB.QueryContext(ctx,
		`SELECT household_id, name, description, category_name FROM (
       SELECT ih.household_id, ih.name, ih.description, c.name as category_name
       FROM item_history ih
       LEFT JOIN categories c ON c.id = ih.category_id
       UNION
       SELECT l.household_id, i.name, NULL as description, c.name as category_name
       FROM items i
       JOIN lists l ON l.id = i.list_id AND l.is_archived = 0
       LEFT JOIN categories c ON c.id = i.category_id
     ) all_items`)
	if err != nil {
		return fmt.Errorf("reindex-quickwit: query: %w", err)
	}
	defer rows.Close()
	seen := map[string]bool{}
	var docs []quickwit.Doc
	for rows.Next() {
		var hh, name string
		var description, categoryName sql.NullString
		if err := rows.Scan(&hh, &name, &description, &categoryName); err != nil {
			return fmt.Errorf("reindex-quickwit: scan: %w", err)
		}
		key := hh + ":" + fuzzy.JSTrim(fuzzy.JSLower(name))
		if seen[key] {
			continue
		}
		seen[key] = true
		docs = append(docs, quickwit.Doc{
			DocID:        key,
			HouseholdID:  hh,
			Name:         fuzzy.JSTrim(name),
			Description:  description.String,
			CategoryName: categoryName.String,
		})
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("reindex-quickwit: rows: %w", err)
	}
	for i := 0; i < len(docs); i += reindexBatchSize {
		c.IndexItems(ctx, docs[i:min(i+reindexBatchSize, len(docs))])
	}
	fmt.Printf("[reindex-quickwit] Sent %d documents.\n", len(docs))
	return nil
}

// ---- items ------------------------------------------------------------------------

type itemsCategoryRef struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Emoji string `json:"emoji"`
}

type itemsItemDTO struct {
	ID        string           `json:"id"`
	Name      string           `json:"name"`
	Quantity  float64          `json:"quantity"`
	Unit      *string          `json:"unit"`
	Note      *string          `json:"note"`
	StoreID   *string          `json:"store_id"`
	StoreName *string          `json:"store_name"`
	Price     float64          `json:"price"`
	IsChecked bool             `json:"is_checked"`
	CheckedAt httpx.NullJSTime `json:"checked_at"`
	CheckedBy *string          `json:"checked_by"`
	AddedBy   *string          `json:"added_by"`
	SortOrder int64            `json:"sort_order"`
	CreatedAt httpx.JSTime     `json:"created_at"`
}

type itemsGroupDTO struct {
	Category itemsCategoryRef `json:"category"`
	Items    []itemsItemDTO   `json:"items"`
}

// HandleGetItems is handleGetItems: GET /api/lists/:id/items (session required).
func HandleGetItems(d *httpx.Deps, r *http.Request, user *auth.SessionUser, listID string) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return listsForbidden(), nil
	}
	ctx := r.Context()
	found, err := listsOwnList(ctx, d, listID, *user.HouseholdID)
	if err != nil {
		return nil, err
	}
	if !found {
		return listsNotFound(), nil
	}

	rows, err := d.DB.QueryContext(ctx,
		`SELECT i.id, i.name, i.quantity, i.unit, i.note, i.store_id, i.price, i.is_checked, i.checked_at,
            i.sort_order, i.created_at, i.category_id,
            c.name as category_name, c.emoji as category_emoji,
            u_add.username as added_by_name, u_check.username as checked_by_name,
            s.name as store_name
     FROM items i
     LEFT JOIN categories c ON c.id = i.category_id
     LEFT JOIN users u_add ON u_add.id = i.added_by
     LEFT JOIN users u_check ON u_check.id = i.checked_by
     LEFT JOIN stores s ON s.id = i.store_id
     WHERE i.list_id = ?
     ORDER BY c.sort_order, i.sort_order, i.created_at`, listID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	grouped := map[string]*itemsGroupDTO{}
	var order jsObjectOrder
	for rows.Next() {
		var (
			it                                    itemsItemDTO
			quantity, price                       string
			unit, note, storeID, storeName        sql.NullString
			categoryID, categoryName, categoryEmo sql.NullString
			addedBy, checkedBy                    sql.NullString
			isChecked                             int64
		)
		if err := rows.Scan(&it.ID, &it.Name, &quantity, &unit, &note, &storeID, &price, &isChecked, &it.CheckedAt,
			&it.SortOrder, &it.CreatedAt, &categoryID, &categoryName, &categoryEmo, &addedBy, &checkedBy, &storeName); err != nil {
			return nil, err
		}
		catKey := "uncategorized"
		if categoryID.Valid {
			catKey = categoryID.String
		}
		g, ok := grouped[catKey]
		if !ok {
			g = &itemsGroupDTO{Category: itemsCategoryRef{ID: catKey, Name: "Other", Emoji: "🛒"}, Items: []itemsItemDTO{}}
			if categoryName.Valid {
				g.Category.Name = categoryName.String
			}
			if categoryEmo.Valid {
				g.Category.Emoji = categoryEmo.String
			}
			grouped[catKey] = g
			order.add(catKey)
		}
		it.Quantity = itemsNumber(quantity)
		it.Price = itemsNumber(price)
		it.Unit = itemsNullStr(unit)
		it.Note = itemsNullStr(note)
		it.StoreID = itemsNullStr(storeID)
		it.StoreName = itemsNullStr(storeName)
		it.IsChecked = isChecked == 1
		it.CheckedBy = itemsNullStr(checkedBy)
		it.AddedBy = itemsNullStr(addedBy)
		g.Items = append(g.Items, it)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]*itemsGroupDTO, 0, len(order.keys))
	for _, k := range order.ordered() {
		out = append(out, grouped[k])
	}
	return httpx.JSON(http.StatusOK, out), nil
}

// HandleAddItem is handleAddItem: POST /api/lists/:id/items (session required).
func HandleAddItem(d *httpx.Deps, r *http.Request, user *auth.SessionUser, listID string) (*httpx.Response, error) {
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

	body, errRes := middleware.ParseBody(r, itemsAddSchema)
	if errRes != nil {
		return errRes, nil
	}
	data := listsSanitise(body)

	if res, err := itemsCheckOwnership(ctx, d, hh, data); res != nil || err != nil {
		return res, err
	}

	id := listsNewUUID()
	name := data["name"].(string)
	quantity := data["quantity"].(float64)
	price := data["price"].(float64)

	// Append below everything already on the list.
	var maxSort float64
	if err := d.DB.QueryRowContext(ctx,
		"SELECT COALESCE(MAX(sort_order), -1) AS max_sort FROM items WHERE list_id = ?", listID,
	).Scan(&maxSort); err != nil {
		return nil, err
	}

	if _, err := d.DB.ExecContext(ctx,
		"INSERT INTO items (id, list_id, category_id, added_by, name, quantity, unit, note, store_id, price, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
		id, listID, itemsArg(data, "category_id"), user.ID, name, quantity, itemsArg(data, "unit"), itemsArg(data, "note"),
		itemsArg(data, "store_id"), price, maxSort+1,
	); err != nil {
		return nil, err
	}

	// Record in item_history so it shows up in the Items tab even if removed later.
	if _, err := d.DB.ExecContext(ctx,
		`INSERT INTO item_history (id, household_id, user_id, name, category_id, quantity, unit, store_id, price)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE name = VALUES(name)`,
		listsNewUUID(), hh, user.ID, fuzzy.JSTrim(name), itemsArg(data, "category_id"), quantity, itemsArg(data, "unit"),
		itemsArg(data, "store_id"), price,
	); err != nil {
		return nil, err
	}

	// { id, list_id, name, quantity, unit, is_checked }: unit is undefined
	// (so omitted) when it was not sent.
	item := httpx.Obj{{K: "id", V: id}, {K: "list_id", V: listID}, {K: "name", V: name}, {K: "quantity", V: quantity}}
	if unit, ok := data["unit"]; ok {
		item = append(item, httpx.KV{K: "unit", V: unit})
	}
	item = append(item, httpx.KV{K: "is_checked", V: false})

	itemsIndexInQuickwit(d, hh, name, "")
	Broadcast(d, hh, "ITEM_ADDED", append(slices.Clone(item), httpx.KV{K: "listId", V: listID}))
	itemsInvalidate(ctx, d, hh)
	return httpx.JSON(http.StatusCreated, item), nil
}

// ItemRow is the part of an items row checkOffItem reads, with the values
// mysql2 produced (DECIMAL columns as strings). Select ItemRowColumns and
// scan with Scan.
type ItemRow struct {
	ID         string
	Name       string
	CategoryID sql.NullString
	Quantity   string
	Unit       sql.NullString
	StoreID    sql.NullString
	Price      string
}

// ItemRowColumns are the items columns ItemRow.Scan expects, in order.
const ItemRowColumns = "id, name, category_id, quantity, unit, store_id, price"

// Scan reads ItemRowColumns from a row.
func (it *ItemRow) Scan(row interface{ Scan(dest ...any) error }) error {
	return row.Scan(&it.ID, &it.Name, &it.CategoryID, &it.Quantity, &it.Unit, &it.StoreID, &it.Price)
}

type itemsToggled struct {
	ItemID    string `json:"itemId"`
	ListID    string `json:"listId"`
	IsChecked bool   `json:"is_checked"`
	CheckedBy string `json:"checked_by"`
}

// CheckOffItem is checkOffItem (items.ts), the single code path shared by
// the manual toggle and the receipt auto-tick: the item row is marked
// checked with the price written back, item_history is upserted (bought
// count + 1), the household stock is incremented (only when this call really
// moved the item from unchecked to checked) and ITEM_TOGGLED is broadcast.
// price overrides the item's stored price (receipt write-back); nil keeps it.
// Cache invalidation is left to the caller.
func CheckOffItem(ctx context.Context, d *httpx.Deps, user *auth.SessionUser, listID string, item ItemRow, price *float64) error {
	hh := *user.HouseholdID
	effectivePrice := itemsOrZero(item.Price) // price ?? (Number(item.price) || 0)
	if price != nil {
		effectivePrice = *price
	}

	// The stock follows real state transitions only: the conditional UPDATE
	// decides (race-safe, rows affected) whether this call is the one that
	// moved the item from unchecked to checked.
	checkedAt := time.Now().UTC().Format("2006-01-02 15:04:05") // toISOString().slice(0, 19) with a space
	res, err := d.DB.ExecContext(ctx,
		"UPDATE items SET is_checked = 1, checked_by = ?, checked_at = ?, price = ? WHERE id = ? AND is_checked = 0",
		user.ID, checkedAt, effectivePrice, item.ID,
	)
	if err != nil {
		return err
	}
	transitioned, err := res.RowsAffected()
	if err != nil {
		return err
	}

	if _, err := d.DB.ExecContext(ctx,
		`INSERT INTO item_history (id, household_id, user_id, name, category_id, quantity, unit, store_id, price)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), name = VALUES(name), quantity = VALUES(quantity), unit = VALUES(unit),
       store_id = VALUES(store_id), price = VALUES(price), bought_count = bought_count + 1, last_bought_at = NOW()`,
		listsNewUUID(), hh, user.ID, fuzzy.JSTrim(item.Name), item.CategoryID, item.Quantity, item.Unit, item.StoreID, effectivePrice,
	); err != nil {
		return err
	}

	// upsertStock (stock.ts): add to household stock, once per real check.
	if transitioned > 0 {
		if _, err := d.DB.ExecContext(ctx,
			`INSERT INTO stock (id, household_id, name, quantity, unit, category_id)
     VALUES (UUID(), ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE `+stockMergeExpiry+`, `+stockMergeAmount+`, category_id = COALESCE(VALUES(category_id), category_id)`,
			hh, fuzzy.JSTrim(item.Name), itemsNumber(item.Quantity), item.Unit, item.CategoryID,
		); err != nil {
			return err
		}
	}

	itemsIndexInQuickwit(d, hh, item.Name, "")
	Broadcast(d, hh, "ITEM_TOGGLED", itemsToggled{ItemID: item.ID, ListID: listID, IsChecked: true, CheckedBy: user.Username})
	return nil
}

// HandleUpdateItem is handleUpdateItem: PATCH /api/lists/:id/items/:itemId (session required).
func HandleUpdateItem(d *httpx.Deps, r *http.Request, user *auth.SessionUser, listID string, itemID string) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return listsForbidden(), nil
	}
	ctx := r.Context()
	hh := *user.HouseholdID

	var item ItemRow
	err := item.Scan(d.DB.QueryRowContext(ctx,
		"SELECT i.id, i.name, i.category_id, i.quantity, i.unit, i.store_id, i.price FROM items i JOIN lists l ON l.id = i.list_id WHERE i.id = ? AND i.list_id = ? AND l.household_id = ?",
		itemID, listID, hh))
	if errors.Is(err, sql.ErrNoRows) {
		return listsNotFound(), nil
	}
	if err != nil {
		return nil, err
	}

	body, errRes := middleware.ParseBody(r, itemsUpdateSchema)
	if errRes != nil {
		return errRes, nil
	}
	data := listsSanitise(body)

	if res, err := itemsCheckOwnership(ctx, d, hh, data); res != nil || err != nil {
		return res, err
	}

	var updates []string
	var values []any
	for _, col := range []string{"name", "quantity", "unit", "category_id", "note", "store_id", "price", "sort_order"} {
		if v, ok := data[col]; ok {
			updates = append(updates, col+" = ?")
			values = append(values, v)
		}
	}

	isChecked, hasChecked := data["is_checked"].(bool)

	if len(updates) == 0 && !hasChecked {
		return httpx.Error(http.StatusBadRequest, "No fields to update"), nil
	}

	// One transaction: the unchecked flip, the stock subtraction that goes
	// with it and the other fields stand or fall together.
	err = d.DB.WithTx(ctx, func(tx *sql.Tx) error {
		if hasChecked && !isChecked {
			// Only a real checked -> unchecked transition subtracts stock; the
			// conditional UPDATE decides it race-safely (rows affected).
			res, err := tx.ExecContext(ctx,
				"UPDATE items SET is_checked = 0, checked_by = NULL, checked_at = NULL WHERE id = ? AND is_checked = 1", itemID)
			if err != nil {
				return err
			}
			transitioned, err := res.RowsAffected()
			if err != nil {
				return err
			}
			if transitioned > 0 {
				// subtractStock (stock.ts): never below 0.
				amount := "? * COALESCE(" + stockUnitFactor("?") + ", 1)"
				if _, err := tx.ExecContext(ctx,
					"UPDATE stock SET expires_on = IF(quantity <= "+amount+", NULL, expires_on), quantity = GREATEST(0, quantity - "+amount+") WHERE household_id = ? AND name = ?",
					itemsNumber(item.Quantity), item.Unit, itemsNumber(item.Quantity), item.Unit, hh, fuzzy.JSTrim(item.Name),
				); err != nil {
					return err
				}
			}
		}
		if len(updates) > 0 {
			args := append(values, itemID)
			if _, err := tx.ExecContext(ctx, "UPDATE items SET "+strings.Join(updates, ", ")+" WHERE id = ?", args...); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	switch {
	case hasChecked && isChecked:
		var price *float64
		if p, ok := data["price"].(float64); ok {
			price = &p
		}
		if err := CheckOffItem(ctx, d, user, listID, item, price); err != nil {
			return nil, err
		}
	case hasChecked:
		// After the row is unchecked, never before: replenishIfLow skips an
		// item already sitting unchecked on the target list.
		broadcast := func(householdID, msgType string, payload any) { Broadcast(d, householdID, msgType, payload) }
		_ = replenish.ReplenishIfLow(ctx, d.DB, hh, item.Name, user.ID, broadcast) // try { … } catch {}: errors are swallowed in TS
		Broadcast(d, hh, "ITEM_TOGGLED", itemsToggled{ItemID: itemID, ListID: listID, IsChecked: false, CheckedBy: user.Username})
	case len(updates) > 0:
		Broadcast(d, hh, "ITEM_UPDATED", httpx.Obj{{K: "itemId", V: itemID}, {K: "listId", V: listID}})
	}

	itemsInvalidate(ctx, d, hh)
	return httpx.JSON(http.StatusOK, listsOK{OK: true}), nil
}

// HandleReorderItems is handleReorderItems: PUT /api/lists/:id/items/order
// (session required). Foreign ids are ignored.
func HandleReorderItems(d *httpx.Deps, r *http.Request, user *auth.SessionUser, listID string) (*httpx.Response, error) {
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
	body, errRes := middleware.ParseBody(r, listsReorderSchema)
	if errRes != nil {
		return errRes, nil
	}
	ids := listsStrings(body["ids"])
	err = d.DB.WithTx(ctx, func(tx *sql.Tx) error {
		for index, id := range ids {
			if _, err := tx.ExecContext(ctx, "UPDATE items SET sort_order = ? WHERE id = ? AND list_id = ?", float64(index), id, listID); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	Broadcast(d, hh, "ITEM_UPDATED", httpx.Obj{{K: "listId", V: listID}})
	itemsInvalidate(ctx, d, hh)
	return httpx.JSON(http.StatusOK, listsOK{OK: true}), nil
}

// HandleDeleteItem is handleDeleteItem: DELETE /api/lists/:id/items/:itemId
// (session required). An unknown id, or one of another household or list, is
// a 404 without side effects (fixed after the Go port, 2026-12).
func HandleDeleteItem(d *httpx.Deps, r *http.Request, user *auth.SessionUser, listID string, itemID string) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return listsForbidden(), nil
	}
	ctx := r.Context()
	hh := *user.HouseholdID

	var (
		name, quantity, price string
		categoryID, unit, sid sql.NullString
	)
	err := d.DB.QueryRowContext(ctx,
		"SELECT i.name, i.category_id, i.quantity, i.unit, i.store_id, i.price FROM items i JOIN lists l ON l.id = i.list_id WHERE i.id = ? AND i.list_id = ? AND l.household_id = ?",
		itemID, listID, hh,
	).Scan(&name, &categoryID, &quantity, &unit, &sid, &price)
	if errors.Is(err, sql.ErrNoRows) {
		return listsNotFound(), nil
	}
	if err != nil {
		return nil, err
	}

	// Ensure the item exists in history before deleting it from the list.
	p := itemsOrZero(price) // Number(item.price) || 0
	if _, err := d.DB.ExecContext(ctx,
		`INSERT INTO item_history (id, household_id, user_id, name, category_id, quantity, unit, store_id, price)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name = VALUES(name)`,
		listsNewUUID(), hh, user.ID, fuzzy.JSTrim(name), categoryID, quantity, unit, sid, p,
	); err != nil {
		return nil, err
	}

	if _, err := d.DB.ExecContext(ctx,
		"DELETE i FROM items i JOIN lists l ON l.id = i.list_id WHERE i.id = ? AND i.list_id = ? AND l.household_id = ?",
		itemID, listID, hh,
	); err != nil {
		return nil, err
	}

	Broadcast(d, hh, "ITEM_DELETED", httpx.Obj{{K: "itemId", V: itemID}, {K: "listId", V: listID}})
	itemsInvalidate(ctx, d, hh)
	return httpx.JSON(http.StatusOK, listsOK{OK: true}), nil
}

// ---- item history -------------------------------------------------------------------

type itemsHistoryDTO struct {
	ID            string       `json:"id"`
	Name          string       `json:"name"`
	CategoryID    *string      `json:"category_id"`
	CategoryName  *string      `json:"category_name"`
	CategoryEmoji *string      `json:"category_emoji"`
	Quantity      float64      `json:"quantity"`
	Unit          *string      `json:"unit"`
	BoughtCount   int64        `json:"bought_count"`
	LastBoughtAt  httpx.JSTime `json:"last_bought_at"`
}

// HandleGetHistory is handleGetHistory: GET /api/households/me/history (session required).
func HandleGetHistory(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return httpx.JSON(http.StatusOK, []any{}), nil
	}
	q := itemsSearchParam(r, "q")

	query := "SELECT ih.id, ih.name, ih.category_id, c.name as category_name, c.emoji as category_emoji, ih.quantity, ih.unit, ih.bought_count, ih.last_bought_at FROM item_history ih LEFT JOIN categories c ON c.id = ih.category_id WHERE ih.household_id = ?"
	args := []any{*user.HouseholdID}
	if q != "" {
		query += " AND ih.name LIKE ?"
		args = append(args, "%"+q+"%")
	}
	query += " ORDER BY ih.bought_count DESC, ih.last_bought_at DESC LIMIT 20"

	rows, err := d.DB.QueryContext(r.Context(), query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []itemsHistoryDTO{}
	for rows.Next() {
		var h itemsHistoryDTO
		var categoryID, categoryName, categoryEmoji, unit sql.NullString
		var quantity string
		if err := rows.Scan(&h.ID, &h.Name, &categoryID, &categoryName, &categoryEmoji, &quantity, &unit, &h.BoughtCount, &h.LastBoughtAt); err != nil {
			return nil, err
		}
		h.CategoryID = itemsNullStr(categoryID)
		h.CategoryName = itemsNullStr(categoryName)
		h.CategoryEmoji = itemsNullStr(categoryEmoji)
		h.Quantity = itemsNumber(quantity)
		h.Unit = itemsNullStr(unit)
		out = append(out, h)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return httpx.JSON(http.StatusOK, out), nil
}

type itemsCreatedHistoryDTO struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	CategoryID any    `json:"category_id"`
}

// HandleCreateHistoryItem is handleCreateHistoryItem: POST /api/items/history (session required).
func HandleCreateHistoryItem(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return listsForbidden(), nil
	}
	body, errRes := middleware.ParseBody(r, itemsCreateHistorySchema)
	if errRes != nil {
		return errRes, nil
	}
	data := listsSanitise(body)
	ctx := r.Context()
	hh := *user.HouseholdID
	name := data["name"].(string)

	if res, err := itemsCheckCategory(ctx, d, hh, data); res != nil || err != nil {
		return res, err
	}

	id := listsNewUUID()
	if _, err := d.DB.ExecContext(ctx,
		`INSERT INTO item_history (id, household_id, user_id, name, description, category_id, quantity, unit, store_id, price)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE name = VALUES(name), description = VALUES(description), category_id = VALUES(category_id), quantity = VALUES(quantity), unit = VALUES(unit), store_id = VALUES(store_id), price = VALUES(price)`,
		id, hh, user.ID, fuzzy.JSTrim(name), itemsArg(data, "description"), itemsArg(data, "category_id"), data["quantity"],
		itemsArg(data, "unit"), itemsArg(data, "store_id"), data["price"],
	); err != nil {
		return nil, err
	}

	description, _ := data["description"].(string)
	itemsIndexInQuickwit(d, hh, name, description)
	itemsInvalidate(ctx, d, hh)
	return httpx.JSON(http.StatusCreated, itemsCreatedHistoryDTO{ID: id, Name: name, CategoryID: itemsArg(data, "category_id")}), nil
}

// HandleUpdateHistoryItem is handleUpdateHistoryItem: PATCH /api/items/history/:id (session required).
func HandleUpdateHistoryItem(d *httpx.Deps, r *http.Request, user *auth.SessionUser, itemID string) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return listsForbidden(), nil
	}
	ctx := r.Context()
	hh := *user.HouseholdID
	var oldName string
	var oldDescription sql.NullString
	err := d.DB.QueryRowContext(ctx, "SELECT name, description FROM item_history WHERE id = ? AND household_id = ?", itemID, hh).
		Scan(&oldName, &oldDescription)
	if errors.Is(err, sql.ErrNoRows) {
		return listsNotFound(), nil
	}
	if err != nil {
		return nil, err
	}

	body, errRes := middleware.ParseBody(r, itemsUpdateHistorySchema)
	if errRes != nil {
		return errRes, nil
	}
	data := listsSanitise(body)

	if res, err := itemsCheckCategory(ctx, d, hh, data); res != nil || err != nil {
		return res, err
	}

	var updates []string
	var values []any
	for _, col := range []string{"name", "description", "category_id", "quantity", "unit", "store_id", "price"} {
		v, ok := data[col]
		if !ok {
			continue
		}
		if col == "name" {
			v = fuzzy.JSTrim(v.(string))
		}
		updates = append(updates, col+" = ?")
		values = append(values, v)
	}
	if len(updates) == 0 {
		return httpx.Error(http.StatusBadRequest, "No fields to update"), nil
	}
	values = append(values, itemID)
	if _, err := d.DB.ExecContext(ctx, "UPDATE item_history SET "+strings.Join(updates, ", ")+" WHERE id = ?", values...); err != nil {
		return nil, err
	}

	// data.name ?? rows[0].name, data.description ?? rows[0].description ?? ''
	name := oldName
	if v, ok := data["name"].(string); ok {
		name = v
	}
	description := oldDescription.String
	if v, ok := data["description"].(string); ok {
		description = v
	}
	itemsIndexInQuickwit(d, hh, name, description)

	itemsInvalidate(ctx, d, hh)
	return httpx.JSON(http.StatusOK, listsOK{OK: true}), nil
}

type itemsDeletedHistoryDTO struct {
	OK               bool  `json:"ok"`
	RemovedFromLists int64 `json:"removed_from_lists"`
	RemovedFromStock int64 `json:"removed_from_stock"`
}

// HandleDeleteHistoryItem is handleDeleteHistoryItem: DELETE /api/items/history/:id
// (session required). The catalog entry, the stock row and the rows on
// active lists go together (matched by household and name); archived lists
// are kept as a record.
func HandleDeleteHistoryItem(d *httpx.Deps, r *http.Request, user *auth.SessionUser, itemID string) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return listsForbidden(), nil
	}
	ctx := r.Context()
	hh := *user.HouseholdID
	var rawName string
	err := d.DB.QueryRowContext(ctx, "SELECT name FROM item_history WHERE id = ? AND household_id = ?", itemID, hh).Scan(&rawName)
	if errors.Is(err, sql.ErrNoRows) {
		return listsNotFound(), nil
	}
	if err != nil {
		return nil, err
	}
	name := fuzzy.JSTrim(rawName)

	var listIDs []string
	var fromLists, fromStock int64
	err = d.DB.WithTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx,
			`SELECT DISTINCT i.list_id FROM items i JOIN lists l ON l.id = i.list_id
       WHERE l.household_id = ? AND l.is_archived = 0 AND i.name = ?`, hh, name)
		if err != nil {
			return err
		}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return err
			}
			listIDs = append(listIDs, id)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx,
			`DELETE i FROM items i JOIN lists l ON l.id = i.list_id
       WHERE l.household_id = ? AND l.is_archived = 0 AND i.name = ?`, hh, name)
		if err != nil {
			return err
		}
		if fromLists, err = res.RowsAffected(); err != nil {
			return err
		}
		res, err = tx.ExecContext(ctx, "DELETE FROM stock WHERE household_id = ? AND name = ?", hh, name)
		if err != nil {
			return err
		}
		if fromStock, err = res.RowsAffected(); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "DELETE FROM item_history WHERE household_id = ? AND name = ?", hh, name)
		return err
	})
	if err != nil {
		return nil, err
	}

	itemsInvalidate(ctx, d, hh)

	// One event per affected list, plus a stock event.
	for _, listID := range listIDs {
		Broadcast(d, hh, "ITEM_DELETED", httpx.Obj{{K: "listId", V: listID}})
	}
	if fromStock > 0 {
		Broadcast(d, hh, "STOCK_UPDATED", httpx.Obj{})
	}
	return httpx.JSON(http.StatusOK, itemsDeletedHistoryDTO{OK: true, RemovedFromLists: fromLists, RemovedFromStock: fromStock}), nil
}

// ---- search -------------------------------------------------------------------------

type itemsSearchList struct {
	ItemID    string  `json:"item_id"`
	ListID    string  `json:"list_id"`
	ListName  string  `json:"list_name"`
	ListEmoji string  `json:"list_emoji"`
	IsChecked bool    `json:"is_checked"`
	Quantity  float64 `json:"quantity"`
	Unit      *string `json:"unit"`
}

type itemsSearchEntry struct {
	HistoryID     *string           `json:"history_id"`
	Name          string            `json:"name"`
	Description   *string           `json:"description"`
	CategoryID    *string           `json:"category_id"`
	CategoryName  *string           `json:"category_name"`
	CategoryEmoji *string           `json:"category_emoji"`
	Quantity      float64           `json:"quantity"`
	Unit          *string           `json:"unit"`
	StoreID       *string           `json:"store_id"`
	Price         float64           `json:"price"`
	Lists         []itemsSearchList `json:"lists"`
}

// itemsOrOne is `Number(v) || 1`, itemsOrZero `Number(v) || 0`.
func itemsOrOne(s string) float64 {
	if f := itemsNumber(s); f == f && f != 0 {
		return f
	}
	return 1
}

func itemsOrZero(s string) float64 {
	if f := itemsNumber(s); f == f {
		return f
	}
	return 0
}

// HandleSearchItems is handleSearchItems: GET /api/search/items (session
// required). Never cached: search must reflect writes immediately.
func HandleSearchItems(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return httpx.JSON(http.StatusOK, []any{}), nil
	}
	q := itemsSearchParam(r, "q")
	categoryID := itemsSearchParam(r, "category_id")
	entries, err := itemsSearch(r.Context(), d, *user.HouseholdID, q, categoryID)
	if err != nil {
		return nil, err
	}
	return httpx.JSON(http.StatusOK, entries), nil
}

// itemsSearch is searchItems: the hydrated catalog for an empty query, else
// every entry scored with fuzzy.Score (name, or 0.6 × description), best
// 50, ties in hydration order.
func itemsSearch(ctx context.Context, d *httpx.Deps, hh, q, categoryID string) ([]*itemsSearchEntry, error) {
	query := fuzzy.JSTrim(q)
	if query == "" {
		return itemsHydrate(ctx, d, hh, categoryID, nil, 200, 50)
	}

	// Quickwit only narrows the candidate set; nil (off/failing) and empty
	// (no candidates) both mean "hydrate everything".
	var nameFilter []string
	if names := itemsSearchIndex(d).SearchNames(ctx, hh, query); len(names) > 0 {
		nameFilter = names
	}
	entries, err := itemsHydrate(ctx, d, hh, categoryID, nameFilter, 2000, 2000)
	if err != nil {
		return nil, err
	}

	type scored struct {
		entry *itemsSearchEntry
		score float64
	}
	var hits []scored
	for _, e := range entries {
		score := fuzzy.Score(query, e.Name)
		if e.Description != nil && *e.Description != "" {
			score = max(score, fuzzy.Score(query, *e.Description)*0.6)
		}
		if score > 0 {
			hits = append(hits, scored{e, score})
		}
	}
	// Stable ranking: equal scores keep the hydration order.
	slices.SortStableFunc(hits, func(a, b scored) int { return cmp.Compare(b.score, a.score) })
	out := make([]*itemsSearchEntry, 0, min(len(hits), 50))
	for _, h := range hits[:min(len(hits), 50)] {
		out = append(out, h.entry)
	}
	return out, nil
}

// itemsHydrate is hydrate: list rows of active lists grouped by
// name.toLowerCase().trim(), filled from item_history, plus history-only
// rows. nameFilter (non-empty) restricts both queries to those names.
func itemsHydrate(ctx context.Context, d *httpx.Deps, hh, categoryID string, nameFilter []string, itemsLimit, historyLimit int) ([]*itemsSearchEntry, error) {
	filterArgs := make([]any, len(nameFilter))
	for i, n := range nameFilter {
		filterArgs[i] = fuzzy.JSTrim(fuzzy.JSLower(n))
	}

	query := `SELECT i.id, i.name, i.quantity, i.unit, i.is_checked, i.list_id,
                    l.name as list_name, l.emoji as list_emoji,
                    c.name as category_name, c.emoji as category_emoji, c.id as category_id
             FROM items i
             JOIN lists l ON l.id = i.list_id
             LEFT JOIN categories c ON c.id = i.category_id
             WHERE l.household_id = ? AND l.is_archived = 0`
	args := []any{hh}
	if len(nameFilter) > 0 {
		query += " AND LOWER(TRIM(i.name)) IN (" + strings.TrimSuffix(strings.Repeat("?,", len(nameFilter)), ",") + ")"
		args = append(args, filterArgs...)
	}
	if categoryID != "" {
		query += " AND i.category_id = ?"
		args = append(args, categoryID)
	}
	query += " ORDER BY i.name, i.created_at DESC LIMIT " + strconv.Itoa(itemsLimit)

	grouped := map[string]*itemsSearchEntry{}
	var order jsObjectOrder
	rows, err := d.DB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var (
			l                              itemsSearchList
			name, quantity                 string
			unit, catName, catEmoji, catID sql.NullString
			isChecked                      int64
		)
		if err := rows.Scan(&l.ItemID, &name, &quantity, &unit, &isChecked, &l.ListID, &l.ListName, &l.ListEmoji, &catName, &catEmoji, &catID); err != nil {
			rows.Close()
			return nil, err
		}
		key := fuzzy.JSTrim(fuzzy.JSLower(name))
		if jsInheritedKey(key) {
			// grouped[key] is an inherited Object.prototype member, so the TS
			// `grouped[key].lists.push(...)` throws: the request fails.
			rows.Close()
			return nil, fmt.Errorf("search: item name %q collides with an Object.prototype member", key)
		}
		g, ok := grouped[key]
		if !ok {
			g = &itemsSearchEntry{
				Name: name, CategoryID: itemsNullStr(catID), CategoryName: itemsNullStr(catName), CategoryEmoji: itemsNullStr(catEmoji),
				Quantity: 1, Lists: []itemsSearchList{},
			}
			grouped[key] = g
			order.add(key)
		}
		l.IsChecked = isChecked == 1
		l.Quantity = itemsNumber(quantity)
		l.Unit = itemsNullStr(unit)
		g.Lists = append(g.Lists, l)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	keyArgs := make([]any, len(order.keys))
	for i, k := range order.keys {
		keyArgs[i] = k
	}
	inKeys := strings.TrimSuffix(strings.Repeat("?,", len(order.keys)), ",")

	// History ids (and defaults) for the names on lists.
	if len(order.keys) > 0 {
		rows, err := d.DB.QueryContext(ctx,
			"SELECT id, name, description, quantity, unit, store_id, price FROM item_history WHERE household_id = ? AND LOWER(TRIM(name)) IN ("+inKeys+")",
			append([]any{hh}, keyArgs...)...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var (
				id, name, quantity, price  string
				description, unit, storeID sql.NullString
			)
			if err := rows.Scan(&id, &name, &description, &quantity, &unit, &storeID, &price); err != nil {
				rows.Close()
				return nil, err
			}
			g, ok := grouped[fuzzy.JSTrim(fuzzy.JSLower(name))]
			if !ok {
				continue
			}
			g.HistoryID = &id
			g.Description = itemsNullStr(description)
			g.Quantity = itemsOrOne(quantity)
			g.Unit = itemsNullStr(unit)
			g.StoreID = itemsNullStr(storeID)
			g.Price = itemsOrZero(price)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}

	// History entries not on any active list.
	historyQuery := `SELECT ih.id as history_id, ih.name, ih.description, ih.category_id, ih.quantity, ih.unit, ih.store_id, ih.price, c.name as category_name, c.emoji as category_emoji
                    FROM item_history ih
                    LEFT JOIN categories c ON c.id = ih.category_id
                    WHERE ih.household_id = ?`
	historyArgs := []any{hh}
	if len(order.keys) > 0 {
		historyQuery += " AND LOWER(TRIM(ih.name)) NOT IN (" + inKeys + ")"
		historyArgs = append(historyArgs, keyArgs...)
	}
	if len(nameFilter) > 0 {
		historyQuery += " AND LOWER(TRIM(ih.name)) IN (" + strings.TrimSuffix(strings.Repeat("?,", len(nameFilter)), ",") + ")"
		historyArgs = append(historyArgs, filterArgs...)
	}
	if categoryID != "" {
		historyQuery += " AND ih.category_id = ?"
		historyArgs = append(historyArgs, categoryID)
	}
	historyQuery += " ORDER BY ih.bought_count DESC LIMIT " + strconv.Itoa(historyLimit)

	hrows, err := d.DB.QueryContext(ctx, historyQuery, historyArgs...)
	if err != nil {
		return nil, err
	}
	defer hrows.Close()
	for hrows.Next() {
		var (
			id, name, quantity, price                            string
			description, catID, unit, storeID, catName, catEmoji sql.NullString
		)
		if err := hrows.Scan(&id, &name, &description, &catID, &quantity, &unit, &storeID, &price, &catName, &catEmoji); err != nil {
			return nil, err
		}
		key := fuzzy.JSTrim(fuzzy.JSLower(name))
		if _, ok := grouped[key]; ok || jsInheritedKey(key) {
			continue
		}
		grouped[key] = &itemsSearchEntry{
			HistoryID: &id, Name: name, Description: itemsNullStr(description), CategoryID: itemsNullStr(catID),
			CategoryName: itemsNullStr(catName), CategoryEmoji: itemsNullStr(catEmoji),
			Quantity: itemsOrOne(quantity), Unit: itemsNullStr(unit), StoreID: itemsNullStr(storeID), Price: itemsOrZero(price),
			Lists: []itemsSearchList{},
		}
		order.add(key)
	}
	if err := hrows.Err(); err != nil {
		return nil, err
	}

	out := make([]*itemsSearchEntry, 0, len(order.keys))
	for _, k := range order.ordered() {
		out = append(out, grouped[k])
	}
	return out, nil
}

// ---- categories -----------------------------------------------------------------------

type itemsCategoryDTO struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Emoji     string `json:"emoji"`
	SortOrder int64  `json:"sort_order"`
}

func itemsQueryCategories(ctx context.Context, d *httpx.Deps, query string, args ...any) ([]itemsCategoryDTO, error) {
	rows, err := d.DB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []itemsCategoryDTO{}
	for rows.Next() {
		var c itemsCategoryDTO
		if err := rows.Scan(&c.ID, &c.Name, &c.Emoji, &c.SortOrder); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// HandleGetCategories is handleGetCategories: GET /api/categories (session
// required), through the Redis query cache (cache:<hh>:categories).
func HandleGetCategories(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return httpx.JSON(http.StatusOK, []any{}), nil
	}
	ctx := r.Context()
	hh := *user.HouseholdID
	return httpx.CachedJSON(ctx, d.Redis, "cache:"+hh+":categories", func() (any, error) {
		return itemsQueryCategories(ctx, d, "SELECT id, name, emoji, sort_order FROM categories WHERE household_id = ? ORDER BY sort_order", hh)
	})
}

// HandleCreateCategory is handleCreateCategory: POST /api/categories (session required).
func HandleCreateCategory(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return listsForbidden(), nil
	}
	body, errRes := middleware.ParseBody(r, itemsCreateCategorySchema)
	if errRes != nil {
		return errRes, nil
	}
	data := listsSanitise(body)
	name, emoji := data["name"].(string), data["emoji"].(string)
	ctx := r.Context()
	hh := *user.HouseholdID

	id := listsNewUUID()
	var maxSort sql.NullInt64
	if err := d.DB.QueryRowContext(ctx, "SELECT MAX(sort_order) as max_sort FROM categories WHERE household_id = ?", hh).Scan(&maxSort); err != nil {
		return nil, err
	}
	sortOrder := int64(99) // (max_sort ?? 99) + 1
	if maxSort.Valid {
		sortOrder = maxSort.Int64
	}
	sortOrder++

	if _, err := d.DB.ExecContext(ctx,
		"INSERT INTO categories (id, name, emoji, household_id, sort_order) VALUES (?, ?, ?, ?, ?)",
		id, name, emoji, hh, float64(sortOrder),
	); err != nil {
		return nil, err
	}

	itemsInvalidate(ctx, d, hh)
	Broadcast(d, hh, "CATEGORIES_UPDATED", httpx.Obj{})
	return httpx.JSON(http.StatusCreated, itemsCategoryDTO{ID: id, Name: name, Emoji: emoji, SortOrder: sortOrder}), nil
}

// HandleGetDefaultCategories is handleGetDefaultCategories: GET
// /api/categories/defaults (session required, no household check).
func HandleGetDefaultCategories(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	cats, err := itemsQueryCategories(r.Context(), d,
		"SELECT id, name, emoji, sort_order FROM categories WHERE household_id IS NULL ORDER BY sort_order")
	if err != nil {
		return nil, err
	}
	return httpx.JSON(http.StatusOK, cats), nil
}

// HandleSetupCategories is handleSetupCategories: POST /api/categories/setup
// (session required). Clones the selected global categories into the
// household under the given (unsanitised) names, one statement each.
func HandleSetupCategories(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return listsForbidden(), nil
	}
	body, errRes := middleware.ParseBody(r, itemsSetupCategoriesSchema)
	if errRes != nil {
		return errRes, nil
	}
	ctx := r.Context()
	hh := *user.HouseholdID
	cats, _ := body["categories"].([]any)
	for _, c := range cats {
		cat := c.(map[string]any)
		if _, err := d.DB.ExecContext(ctx,
			`INSERT INTO categories (id, household_id, name, emoji, sort_order)
       SELECT UUID(), ?, ?, emoji, sort_order
       FROM categories WHERE household_id IS NULL AND id = ?
       AND NOT EXISTS (SELECT 1 FROM categories c2 WHERE c2.household_id = ? AND c2.name = ?)`,
			hh, cat["name"], cat["id"], hh, cat["name"],
		); err != nil {
			return nil, err
		}
	}
	itemsInvalidate(ctx, d, hh)
	Broadcast(d, hh, "CATEGORIES_UPDATED", httpx.Obj{})
	return httpx.JSON(http.StatusCreated, listsOK{OK: true}), nil
}

// HandleUpdateCategory is handleUpdateCategory: PATCH /api/categories/:id (session required).
func HandleUpdateCategory(d *httpx.Deps, r *http.Request, user *auth.SessionUser, categoryID string) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return listsForbidden(), nil
	}
	ctx := r.Context()
	hh := *user.HouseholdID
	found, err := listsExists(ctx, d.DB, "SELECT id FROM categories WHERE id = ? AND household_id = ?", categoryID, hh)
	if err != nil {
		return nil, err
	}
	if !found {
		return listsNotFound(), nil
	}

	body, errRes := middleware.ParseBody(r, itemsUpdateCategorySchema)
	if errRes != nil {
		return errRes, nil
	}
	data := listsSanitise(body)
	var updates []string
	var values []any
	for _, col := range []string{"name", "emoji"} {
		if v, ok := data[col]; ok {
			updates = append(updates, col+" = ?")
			values = append(values, v)
		}
	}
	if len(updates) == 0 {
		return httpx.Error(http.StatusBadRequest, "No fields to update"), nil
	}
	values = append(values, categoryID, hh)
	if _, err := d.DB.ExecContext(ctx, "UPDATE categories SET "+strings.Join(updates, ", ")+" WHERE id = ? AND household_id = ?", values...); err != nil {
		return nil, err
	}

	itemsInvalidate(ctx, d, hh)
	Broadcast(d, hh, "CATEGORIES_UPDATED", httpx.Obj{})
	return httpx.JSON(http.StatusOK, listsOK{OK: true}), nil
}

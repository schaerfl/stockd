// Handlers of src/api/routes/stores.ts. Contract:
// tests/parity/contract/stock-stores-templates-receipts-ws-demo.md §2.

package routes

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/schaerfl/stockd/backend/internal/auth"
	"github.com/schaerfl/stockd/backend/internal/httpx"
	"github.com/schaerfl/stockd/backend/internal/middleware"
)

var storeCreateSchema = middleware.Object(
	middleware.Field("name", middleware.String().Min(1).Max(100)),
)

// storeOrderSchema: category ids in walking order. Not GUID(): the built-in
// categories have ids like cat-produce. An empty array clears the order.
var storeOrderSchema = middleware.Object(
	middleware.Field("ids", middleware.Array(middleware.String().Min(1).Max(36)).Max(500)),
)

type storeRowDTO struct {
	ID            string           `json:"id"`
	Name          string           `json:"name"`
	CategoryOrder []string         `json:"category_order"`
	CreatedAt     httpx.NullJSTime `json:"created_at"`
}

type storeDTO struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// HandleGetStores is handleGetStores: GET /api/stores (session required).
func HandleGetStores(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return httpx.JSON(http.StatusOK, []storeRowDTO{}), nil
	}
	hh := *user.HouseholdID
	ctx := r.Context()

	return httpx.CachedJSON(ctx, d.Redis, "cache:"+hh+":stores", func() (any, error) {
		rows, err := d.DB.QueryContext(ctx, "SELECT id, name, category_order, created_at FROM stores WHERE household_id = ? ORDER BY name", hh)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		out := make([]storeRowDTO, 0)
		for rows.Next() {
			var s storeRowDTO
			var order sql.NullString
			if err := rows.Scan(&s.ID, &s.Name, &order, &s.CreatedAt); err != nil {
				return nil, err
			}
			if order.Valid {
				if err := json.Unmarshal([]byte(order.String), &s.CategoryOrder); err != nil {
					return nil, err
				}
			}
			out = append(out, s)
		}
		return out, rows.Err()
	})
}

// HandleCreateStore is handleCreateStore: POST /api/stores (session required).
func HandleCreateStore(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return httpx.Error(http.StatusBadRequest, "Join a household first"), nil
	}
	hh := *user.HouseholdID

	body, errRes := middleware.ParseBody(r, storeCreateSchema)
	if errRes != nil {
		return errRes, nil
	}
	name := middleware.SanitiseString(body["name"].(string))
	ctx := r.Context()

	// Check for duplicate name
	var existingID string
	err := d.DB.QueryRowContext(ctx, "SELECT id FROM stores WHERE household_id = ? AND name = ?", hh, name).Scan(&existingID)
	if err == nil {
		return httpx.JSON(http.StatusOK, storeDTO{ID: existingID, Name: name}), nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}

	id := stockNewUUID()
	if _, err := d.DB.ExecContext(ctx, "INSERT INTO stores (id, household_id, name) VALUES (?, ?, ?)", id, hh, name); err != nil {
		return nil, err
	}

	d.Redis.InvalidateQueryCache(ctx, hh)
	Broadcast(d, hh, "STORES_UPDATED", stockEmpty{})
	return httpx.JSON(http.StatusCreated, storeDTO{ID: id, Name: name}), nil
}

// HandleDeleteStore is handleDeleteStore: DELETE /api/stores/:id (session required).
func HandleDeleteStore(d *httpx.Deps, r *http.Request, user *auth.SessionUser, storeID string) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return stockForbidden(), nil
	}
	hh := *user.HouseholdID
	ctx := r.Context()

	if _, err := d.DB.ExecContext(ctx, "DELETE FROM stores WHERE id = ? AND household_id = ?", storeID, hh); err != nil {
		return nil, err
	}

	d.Redis.InvalidateQueryCache(ctx, hh)
	Broadcast(d, hh, "STORES_UPDATED", stockEmpty{})
	return httpx.JSON(http.StatusOK, stockOK{OK: true}), nil
}

// HandleSetStoreOrder is PUT /api/stores/:id/category-order (session required,
// since 0.4.0). Repeated ids and ids of foreign or unknown categories are
// dropped; if nothing is left the store goes back to the usual order.
func HandleSetStoreOrder(d *httpx.Deps, r *http.Request, user *auth.SessionUser, storeID string) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return stockForbidden(), nil
	}
	hh := *user.HouseholdID
	ctx := r.Context()

	found, err := listsExists(ctx, d.DB, "SELECT 1 FROM stores WHERE id = ? AND household_id = ?", storeID, hh)
	if err != nil {
		return nil, err
	}
	if !found {
		return listsNotFound(), nil
	}
	body, errRes := middleware.ParseBody(r, storeOrderSchema)
	if errRes != nil {
		return errRes, nil
	}

	known, err := storeCategoryIDs(r, d, hh)
	if err != nil {
		return nil, err
	}
	order := make([]string, 0, len(known))
	for _, id := range listsStrings(body["ids"]) {
		if known[id] {
			order = append(order, id)
			delete(known, id) // the first mention counts
		}
	}
	var value any // NULL
	if len(order) > 0 {
		raw, err := json.Marshal(order)
		if err != nil {
			return nil, err
		}
		value = string(raw)
	}
	if _, err := d.DB.ExecContext(ctx, "UPDATE stores SET category_order = ? WHERE id = ? AND household_id = ?", value, storeID, hh); err != nil {
		return nil, err
	}

	d.Redis.InvalidateQueryCache(ctx, hh)
	Broadcast(d, hh, "STORES_UPDATED", stockEmpty{})
	return httpx.JSON(http.StatusOK, stockOK{OK: true}), nil
}

// storeCategoryIDs are the ids a household may use: its own and the built-in ones.
func storeCategoryIDs(r *http.Request, d *httpx.Deps, hh string) (map[string]bool, error) {
	rows, err := d.DB.QueryContext(r.Context(), "SELECT id FROM categories WHERE household_id = ? OR household_id IS NULL", hh)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := make(map[string]bool)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids[id] = true
	}
	return ids, rows.Err()
}

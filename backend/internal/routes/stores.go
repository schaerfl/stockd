// Handlers of src/api/routes/stores.ts. Contract:
// tests/parity/contract/stock-stores-templates-receipts-ws-demo.md §2.

package routes

import (
	"database/sql"
	"errors"
	"net/http"

	"github.com/schaerfl/stockd/backend/internal/auth"
	"github.com/schaerfl/stockd/backend/internal/httpx"
	"github.com/schaerfl/stockd/backend/internal/middleware"
)

var storeCreateSchema = middleware.Object(
	middleware.Field("name", middleware.String().Min(1).Max(100)),
)

type storeRowDTO struct {
	ID        string           `json:"id"`
	Name      string           `json:"name"`
	CreatedAt httpx.NullJSTime `json:"created_at"`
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
		rows, err := d.DB.QueryContext(ctx, "SELECT id, name, created_at FROM stores WHERE household_id = ? ORDER BY name", hh)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		out := make([]storeRowDTO, 0)
		for rows.Next() {
			var s storeRowDTO
			if err := rows.Scan(&s.ID, &s.Name, &s.CreatedAt); err != nil {
				return nil, err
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

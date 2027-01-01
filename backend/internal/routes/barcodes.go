package routes

import (
	"database/sql"
	"errors"
	"net/http"

	"github.com/schaerfl/stockd/backend/internal/auth"
	"github.com/schaerfl/stockd/backend/internal/httpx"
	"github.com/schaerfl/stockd/backend/internal/middleware"
	"github.com/schaerfl/stockd/backend/internal/product"
)

var barcodeSchema = middleware.Object(
	middleware.Field("name", middleware.String().Min(1).Max(200)),
)

type barcodeDTO struct {
	Code string `json:"code"`
	// Source is "household" for a name this household chose, else "openfoodfacts".
	Source string `json:"source"`
	product.Product
}

func barcodeInvalid() *httpx.Response {
	return httpx.Error(http.StatusBadRequest, "Not a product barcode")
}

// HandleGetBarcode names a scanned product: GET /api/barcodes/:code (household
// required). The household's own name wins; only without one is Open Food
// Facts asked, unless PRODUCT_LOOKUP=off.
func HandleGetBarcode(d *httpx.Deps, r *http.Request, user *auth.SessionUser, raw string) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return stockForbidden(), nil
	}
	code, ok := product.Normalise(raw)
	if !ok {
		return barcodeInvalid(), nil
	}
	var name string
	err := d.DB.QueryRowContext(r.Context(), "SELECT name FROM barcodes WHERE household_id = ? AND code = ?", *user.HouseholdID, code).Scan(&name)
	if err == nil {
		return httpx.JSON(http.StatusOK, barcodeDTO{Code: code, Source: "household", Product: product.Product{Name: name}}), nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	if !d.Cfg.ProductLookup {
		return httpx.Error(http.StatusNotFound, "Unknown barcode"), nil
	}

	lang := "en"
	if r.URL.Query().Get("lang") == "de" {
		lang = "de"
	}
	p, err := product.Lookup(r.Context(), code, lang)
	switch {
	case errors.Is(err, product.ErrUnknown):
		return httpx.Error(http.StatusNotFound, "Unknown barcode"), nil
	case err != nil:
		return httpx.Error(http.StatusBadGateway, "The product lookup is not available"), nil
	}
	return httpx.JSON(http.StatusOK, barcodeDTO{Code: code, Source: "openfoodfacts", Product: *p}), nil
}

// HandleSetBarcode remembers what the household calls the product:
// PUT /api/barcodes/:code (household required).
func HandleSetBarcode(d *httpx.Deps, r *http.Request, user *auth.SessionUser, raw string) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return stockForbidden(), nil
	}
	code, ok := product.Normalise(raw)
	if !ok {
		return barcodeInvalid(), nil
	}
	body, errRes := middleware.ParseBody(r, barcodeSchema)
	if errRes != nil {
		return errRes, nil
	}
	name := middleware.SanitiseString(body["name"].(string))
	if name == "" {
		return httpx.Error(http.StatusBadRequest, "Name is required"), nil
	}
	if _, err := d.DB.ExecContext(r.Context(),
		"INSERT INTO barcodes (household_id, code, name) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name)",
		*user.HouseholdID, code, name,
	); err != nil {
		return nil, err
	}
	return httpx.JSON(http.StatusOK, stockOK{OK: true}), nil
}

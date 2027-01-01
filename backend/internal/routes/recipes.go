package routes

import (
	"errors"
	"net/http"

	"github.com/schaerfl/stockd/backend/internal/auth"
	"github.com/schaerfl/stockd/backend/internal/httpx"
	"github.com/schaerfl/stockd/backend/internal/middleware"
	"github.com/schaerfl/stockd/backend/internal/recipe"
)

var recipesImportSchema = middleware.Object(
	middleware.Field("url", middleware.String().Min(1).Max(2048)),
)

// HandleImportRecipe reads the recipe behind a link: POST /api/recipes/import
// (household required). It stores nothing; the app shows the ingredients and
// adds the chosen ones through the normal item routes.
func HandleImportRecipe(_ *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return httpx.Error(http.StatusBadRequest, "Join a household first"), nil
	}
	body, errRes := middleware.ParseBody(r, recipesImportSchema)
	if errRes != nil {
		return errRes, nil
	}
	u, err := recipe.ParseURL(body["url"].(string))
	if err != nil {
		return httpx.Error(http.StatusBadRequest, "Not a valid web address"), nil
	}
	rec, err := recipe.Import(r.Context(), u)
	switch {
	case errors.Is(err, recipe.ErrNoRecipe):
		return httpx.Error(http.StatusUnprocessableEntity, "No recipe found on this page"), nil
	case err != nil:
		return httpx.Error(http.StatusBadGateway, "The page could not be loaded"), nil
	}
	return httpx.JSON(http.StatusOK, rec), nil
}

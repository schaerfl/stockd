// Package demo is DEMO_MODE (src/api/demo): an unauthenticated,
// database-free instance for UI work and demos.
//
// SECURITY: this bypasses authentication completely. Every request is treated
// as the baked-in demo user. It is off unless DEMO_MODE is exactly "true", and
// startup prints a loud banner when it is on. Never enable it on an instance
// holding real household data.
//
// Writes are accepted and discarded so the UI's optimistic updates behave, but
// nothing persists: a reload returns the original fixtures. The one exception
// is drag-and-drop reordering, kept in memory for the life of the process.
package demo

import (
	"errors"
	"log"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/schaerfl/stockd/backend/internal/httpx"
)

// state is the only mutable demo data: the order of the lists, the basket and
// each store's categories.
var state = struct {
	mu        sync.Mutex
	lists     []list
	listItems []itemGroup
	stores    []storeRow
}{lists: newDemoLists(), listItems: newDemoListItems(), stores: newDemoStoreRows()}

// gets are the static GET responses keyed by "METHOD /path" (GETS); nil
// entries are the reorderable fixtures, read under the state lock.
var gets = map[string]any{
	"GET /api/auth/me":               demoUser,
	"GET /api/households/me":         demoHousehold,
	"GET /api/households/me/history": demoHistory,
	"GET /api/categories":            demoCategories,
	"GET /api/categories/defaults":   demoCategories,
	"GET /api/lists":                 nil,
	"GET /api/lists/archived":        demoArchivedLists,
	"GET /api/templates":             demoTemplates,
	"GET /api/search/items":          demoSearchItems,
}

var (
	itemsOrderPath = regexp.MustCompile(`^/api/lists/[^/]+/items/order$`)
	listItemsPath  = regexp.MustCompile(`^/api/lists/[^/]+/items$`)
	storeOrderPath = regexp.MustCompile(`^/api/stores/([^/]+)/category-order$`)
)

type okBody struct {
	OK bool `json:"ok"`
}

type okDemoBody struct {
	OK   bool `json:"ok"`
	Demo bool `json:"demo"`
}

var errNullBody = errors.New("demo: cannot destructure 'ids' of a null body")

// Handle is handleDemoRequest: called by the router for every /api path when
// DEMO_MODE=true, after the static-file branch and before the body-size
// guard and auth. It returns (nil, nil) when the path is not part of the
// demo surface (does not start with "/api/") so the router falls through.
func Handle(_ *httpx.Deps, r *http.Request, path, method string) (*httpx.Response, error) {
	if !strings.HasPrefix(path, "/api/") {
		return nil, nil
	}

	storeOrder := storeOrderPath.FindStringSubmatch(path)
	if method == http.MethodPut && (path == "/api/lists/order" || itemsOrderPath.MatchString(path) || storeOrder != nil) {
		// const { ids } = await req.json().catch(() => ({}))
		var body any = map[string]any{}
		if v, errRes := httpx.ReadJSON(r); errRes == nil {
			body = v
		}
		if body == nil {
			return nil, errNullBody // destructuring null throws (Q-D6)
		}
		obj, _ := body.(map[string]any) // other non-objects have no ids either
		ids, ok := obj["ids"].([]any)
		if !ok {
			return httpx.Error(http.StatusBadRequest, "Invalid body"), nil
		}
		state.mu.Lock()
		if path == "/api/lists/order" {
			state.lists = applyOrder(state.lists, func(l list) string { return l.ID }, ids)
		} else if storeOrder != nil {
			for i := range state.stores {
				if state.stores[i].ID == storeOrder[1] {
					state.stores[i].CategoryOrder = categoryOrder(ids)
				}
			}
		} else {
			// Every list shares the one basket, so this reorders it for all of them.
			for i := range state.listItems {
				state.listItems[i].Items = applyOrder(state.listItems[i].Items, func(it listItem) string { return it.ID }, ids)
			}
		}
		state.mu.Unlock()
		return httpx.JSON(http.StatusOK, okDemoBody{OK: true, Demo: true}), nil
	}

	if method == http.MethodGet && path == "/api/stock" {
		return httpx.JSON(http.StatusOK, demoStockToday(time.Now())), nil
	}

	if method == http.MethodGet && path == "/api/stores" {
		state.mu.Lock()
		defer state.mu.Unlock()
		return httpx.JSON(http.StatusOK, state.stores), nil
	}

	if fixture, ok := gets[method+" "+path]; ok {
		if fixture == nil { // GET /api/lists
			state.mu.Lock()
			defer state.mu.Unlock()
			return httpx.JSON(http.StatusOK, state.lists), nil
		}
		return httpx.JSON(http.StatusOK, fixture), nil
	}

	// /api/lists/:id/items — every list shows the same basket.
	if method == http.MethodGet && listItemsPath.MatchString(path) {
		state.mu.Lock()
		defer state.mu.Unlock()
		return httpx.JSON(http.StatusOK, state.listItems), nil
	}

	// Avatars are never stored in demo mode; the UI falls back to initials.
	if method == http.MethodGet && strings.HasPrefix(path, "/api/avatars/") {
		return httpx.RoutedText(http.StatusNotFound, "Not found"), nil
	}

	if method == http.MethodPost && path == "/api/auth/logout" {
		return httpx.JSON(http.StatusOK, okBody{OK: true}), nil
	}

	// The demo never goes online: every link leads to the same recipe.
	if method == http.MethodPost && path == "/api/recipes/import" {
		return httpx.JSON(http.StatusOK, demoRecipe), nil
	}

	// So does every barcode.
	if method == http.MethodGet && strings.HasPrefix(path, "/api/barcodes/") {
		return httpx.JSON(http.StatusOK, demoProduct), nil
	}

	// Anything that mutates: accept, change nothing. The body is never read.
	switch method {
	case http.MethodPost, http.MethodPatch, http.MethodPut, http.MethodDelete:
		return httpx.JSON(http.StatusOK, okDemoBody{OK: true, Demo: true}), nil
	}

	// Unknown GET under /api — an empty list keeps the UI from throwing.
	return httpx.JSON(http.StatusOK, []any{}), nil
}

// categoryOrder keeps the ids of demo categories, each once. nil when none is left.
func categoryOrder(ids []any) []string {
	var order []string
	for _, v := range ids {
		id, _ := v.(string)
		known := slices.ContainsFunc(demoCategories, func(c category) bool { return c.ID == id })
		if known && !slices.Contains(order, id) {
			order = append(order, id)
		}
	}
	return order
}

// applyOrder is applyOrder from demo/index.ts: rows named in ids take that
// order, the rest keep theirs after them. Only string ids can match
// (Array.includes / Map.get are strict). Like the TS, an id named twice
// moves its row in twice.
func applyOrder[T any](rows []T, idOf func(T) string, ids []any) []T {
	includes := func(id string) bool {
		for _, x := range ids {
			if s, ok := x.(string); ok && s == id {
				return true
			}
		}
		return false
	}
	matched := false
	for _, row := range rows {
		if includes(idOf(row)) {
			matched = true
			break
		}
	}
	if !matched {
		return rows
	}
	byID := make(map[string]T, len(rows)) // new Map(rows.map(...)): the last row of an id wins
	for _, row := range rows {
		byID[idOf(row)] = row
	}
	out := make([]T, 0, len(rows))
	for _, x := range ids {
		if s, ok := x.(string); ok {
			if row, ok := byID[s]; ok {
				out = append(out, row)
			}
		}
	}
	for _, row := range rows {
		if !includes(idOf(row)) {
			out = append(out, row)
		}
	}
	return out
}

// LogBanner is logDemoBanner, printed at startup instead of migrating.
func LogBanner() {
	for _, line := range []string{
		"",
		"  ┌────────────────────────────────────────────────────────┐",
		"  │  DEMO MODE — AUTHENTICATION IS DISABLED                │",
		"  │  Every request runs as the built-in demo user and all  │",
		"  │  data is in-memory fixtures. No database is used and   │",
		"  │  no changes are saved. Do not expose real data here.   │",
		"  └────────────────────────────────────────────────────────┘",
		"",
	} {
		log.Print(line)
	}
}

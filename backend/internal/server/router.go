package server

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/schaerfl/stockd/backend/internal/auth"
	"github.com/schaerfl/stockd/backend/internal/demo"
	"github.com/schaerfl/stockd/backend/internal/httpx"
	"github.com/schaerfl/stockd/backend/internal/middleware"
	"github.com/schaerfl/stockd/backend/internal/routes"
)

// ServeHTTP is handleRequest (server.ts) + router (router.ts), in the same
// order (contract §3):
//
//	/api/ws → DDoS guard, then routes.HandleWS (no headers) · DDoS guard ·
//	OPTIONS 204 · GET /health · non-/api → static · demo hook · body-size
//	guard (non-GET, not avatar/receipts) · timeout wrapper around routeAPI.
//
// Unlike Bun, /api/ws is behind the DDoS guard (fixed after the Go port,
// 2026-12): the upgrade request counts towards rl:<ip>, and a blocked IP gets
// the guard's 429 instead of an upgrade.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	path := requestPathname(r)
	method := r.Method

	if path == "/api/ws" {
		if res := s.ddos.Check(context.WithoutCancel(r.Context()), middleware.ClientIP(r)); res != nil {
			res.WriteTo(w)
			return
		}
		routes.HandleWS(s.deps, w, r)
		return
	}

	// Bun's maxRequestBodySize: refused before the app sees the request.
	if r.ContentLength > middleware.MaxRequestBodySize {
		httpx.PlainText(http.StatusRequestEntityTooLarge, "Payload Too Large").WithHeader("Connection", "close").WriteTo(w)
		return
	}

	body := middleware.NewBody(w, r.Body)
	defer body.Finish()
	req := r.Clone(context.WithoutCancel(r.Context()))
	req.Body = body
	ctx := req.Context()

	if res := s.ddos.Check(ctx, middleware.ClientIP(req)); res != nil {
		res.WriteTo(w)
		return
	}

	if method == http.MethodOptions {
		s.writeRouted(w, httpx.Empty(http.StatusNoContent))
		return
	}

	if path == "/health" && method == http.MethodGet {
		s.writeRouted(w, httpx.JSON(http.StatusOK, healthBody{
			Status: "ok",
			DB:     map[bool]string{true: "connected", false: "disconnected"}[s.deps.DB.CheckConnection(ctx)],
			Uptime: time.Since(s.started).Seconds(),
		}))
		return
	}

	if !strings.HasPrefix(path, "/api") {
		s.serveFrontend(w, path)
		return
	}

	if s.deps.Cfg.DemoMode {
		res, err := demo.Handle(s.deps, req, path, method)
		if err != nil {
			// handleDemoRequest ran outside the router's try/catch: Bun's own
			// error page. Not reachable in practice; answer like routeAPI.
			res = s.internalError(err)
		}
		if res != nil {
			s.writeRouted(w, res)
			return
		}
	}

	if method != http.MethodGet && path != "/api/auth/avatar" && path != "/api/receipts" {
		guarded, tooLarge, err := middleware.BodySizeGuard(req, s.deps.Cfg.MaxBodyBytes)
		if err != nil {
			// The body could not be read (client gone, idle timeout):
			// drop the connection without an answer, as Bun did.
			panic(http.ErrAbortHandler)
		}
		if tooLarge != nil {
			tooLarge.WriteTo(w)
			return
		}
		req = guarded
	}

	res := middleware.RunWithTimeout(req, body, s.timeout, func(r *http.Request) *httpx.Response {
		res, err := s.routeAPI(r, path, method)
		if err != nil {
			log.Printf("[router] Error: %v", err)
			return s.internalError(err)
		}
		if res == nil {
			return s.internalError(errors.New("handler returned no response"))
		}
		return res
	}, func(p any) *httpx.Response {
		return s.internalError(fmt.Errorf("%v", p))
	})
	s.writeRouted(w, res)
}

type healthBody struct {
	Status string  `json:"status"`
	DB     string  `json:"db"`
	Uptime float64 `json:"uptime"`
}

// internalError is the catch block of router.ts: generic body in
// production, String(err) otherwise.
func (s *Server) internalError(err error) *httpx.Response {
	if s.deps.Cfg.Production {
		return httpx.Error(http.StatusInternalServerError, "Internal server error")
	}
	return httpx.Error(http.StatusInternalServerError, "Error: "+err.Error())
}

func (s *Server) setSecurityHeaders(h http.Header) {
	middleware.SetSecurityHeaders(h, s.deps.Cfg.AllowedOrigin)
}

// writeRouted is addHeaders + send: every response from the router's steps
// 3–12 carries the security headers.
func (s *Server) writeRouted(w http.ResponseWriter, res *httpx.Response) {
	h := res.Header.Clone()
	if h == nil {
		h = http.Header{}
	}
	s.setSecurityHeaders(h)
	out := *res
	out.Header = h
	out.WriteTo(w)
}

// idParam is the TS `([a-f0-9-]{36})` capture: lower-case hex and dashes,
// exactly 36 characters.
const idParam = `([a-f0-9-]{36})`

var (
	reInvite        = regexp.MustCompile(`^/api/invite/` + idParam + `$`)
	reAvatar        = regexp.MustCompile(`^/api/avatars/` + idParam + `$`)
	reMember        = regexp.MustCompile(`^/api/households/members/` + idParam + `$`)
	reCategory      = regexp.MustCompile(`^/api/categories/` + idParam + `$`)
	reHistoryItem   = regexp.MustCompile(`^/api/items/history/` + idParam + `$`)
	reStock         = regexp.MustCompile(`^/api/stock/` + idParam + `$`)
	reStore         = regexp.MustCompile(`^/api/stores/` + idParam + `$`)
	reStoreOrder    = regexp.MustCompile(`^/api/stores/` + idParam + `/category-order$`)
	reBarcode       = regexp.MustCompile(`^/api/barcodes/([0-9]{8,13})$`)
	reTemplate      = regexp.MustCompile(`^/api/templates/` + idParam + `$`)
	reTemplateList  = regexp.MustCompile(`^/api/templates/` + idParam + `/create-list$`)
	reListArchive   = regexp.MustCompile(`^/api/lists/` + idParam + `/archive$`)
	reListClear     = regexp.MustCompile(`^/api/lists/` + idParam + `/clear$`)
	reList          = regexp.MustCompile(`^/api/lists/` + idParam + `$`)
	reListItems     = regexp.MustCompile(`^/api/lists/` + idParam + `/items$`)
	reListItemOrder = regexp.MustCompile(`^/api/lists/` + idParam + `/items/order$`)
	reListItem      = regexp.MustCompile(`^/api/lists/` + idParam + `/items/` + idParam + `$`)
)

// routeAPI is routeAPI from router.ts, same order: public routes, then the
// session check (401 before any 404), then the route table, then 404.
func (s *Server) routeAPI(r *http.Request, path, method string) (*httpx.Response, error) {
	d := s.deps
	const (
		GET, POST, PUT, PATCH, DELETE = http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete
	)
	is := func(p, m string) bool { return path == p && method == m }

	// Public routes (no auth required)
	switch {
	case is("/api/auth/register", POST):
		return routes.HandleRegister(d, r)
	case is("/api/auth/login", POST):
		return routes.HandleLogin(d, r)
	case is("/api/auth/2fa/challenge", POST):
		return routes.Handle2faChallenge(d, r)
	case is("/api/auth/forgot-password", POST):
		return routes.HandleForgotPassword(d, r)
	case is("/api/auth/reset-password", POST):
		return routes.HandleResetPassword(d, r)
	}
	if m := reInvite.FindStringSubmatch(path); m != nil && method == GET {
		return routes.HandleResolveInviteLink(d, r, m[1])
	}

	// Auth-required routes
	user, err := auth.GetSessionUser(r.Context(), d, r)
	if err != nil {
		return nil, err
	}
	if res := auth.RequireAuth(user); res != nil {
		return res, nil
	}

	switch {
	// Auth
	case is("/api/auth/logout", POST):
		return routes.HandleLogout(d, r)
	case is("/api/auth/me", GET):
		return routes.HandleMe(d, r, user)
	case is("/api/auth/2fa/setup", POST):
		return routes.Handle2faSetup(d, r, user)
	case is("/api/auth/2fa/verify", POST):
		return routes.Handle2faVerify(d, r, user)
	case is("/api/auth/2fa", DELETE):
		return routes.Handle2faDisable(d, r, user)
	case is("/api/auth/account", DELETE):
		return routes.HandleDeleteAccount(d, r, user)
	case is("/api/auth/profile", PATCH):
		return routes.HandleUpdateProfile(d, r, user)
	case is("/api/auth/password", POST):
		return routes.HandleChangePassword(d, r, user)
	case is("/api/auth/avatar", POST):
		return routes.HandleUploadAvatar(d, r, user)
	}
	if m := reAvatar.FindStringSubmatch(path); m != nil && method == GET {
		return routes.HandleGetAvatar(d, r, m[1])
	}

	switch {
	// Households
	case is("/api/households", POST):
		return routes.HandleCreateHousehold(d, r, user)
	case is("/api/households/join", POST):
		return routes.HandleJoinHousehold(d, r, user)
	case is("/api/households/me", GET):
		return routes.HandleGetHousehold(d, r, user)
	case is("/api/households/invite/rotate", POST):
		return routes.HandleRotateInvite(d, r, user)
	case is("/api/households/invite/link", POST):
		return routes.HandleCreateInviteLink(d, r, user)
	case is("/api/households/leave", POST):
		return routes.HandleLeaveHousehold(d, r, user)
	case is("/api/households/me", PATCH):
		return routes.HandleUpdateHouseholdSettings(d, r, user)
	}
	if m := reMember.FindStringSubmatch(path); m != nil {
		switch method {
		case DELETE:
			return routes.HandleKickMember(d, r, user, m[1])
		case PATCH:
			return routes.HandleUpdateMemberRole(d, r, user, m[1])
		}
	}

	switch {
	// Lists
	case is("/api/lists", GET):
		return routes.HandleGetLists(d, r, user)
	case is("/api/lists/archived", GET):
		return routes.HandleGetArchivedLists(d, r, user)
	case is("/api/lists", POST):
		return routes.HandleCreateList(d, r, user)
	case is("/api/lists/order", PUT):
		return routes.HandleReorderLists(d, r, user)

	// Categories & History
	case is("/api/categories", GET):
		return routes.HandleGetCategories(d, r, user)
	case is("/api/categories", POST):
		return routes.HandleCreateCategory(d, r, user)
	case is("/api/categories/defaults", GET):
		return routes.HandleGetDefaultCategories(d, r, user)
	case is("/api/categories/setup", POST):
		return routes.HandleSetupCategories(d, r, user)
	case is("/api/households/me/history", GET):
		return routes.HandleGetHistory(d, r, user)
	case is("/api/search/items", GET):
		return routes.HandleSearchItems(d, r, user)
	case is("/api/items/history", POST):
		return routes.HandleCreateHistoryItem(d, r, user)
	}
	if m := reCategory.FindStringSubmatch(path); m != nil && method == PATCH {
		return routes.HandleUpdateCategory(d, r, user, m[1])
	}
	if m := reHistoryItem.FindStringSubmatch(path); m != nil {
		switch method {
		case PATCH:
			return routes.HandleUpdateHistoryItem(d, r, user, m[1])
		case DELETE:
			return routes.HandleDeleteHistoryItem(d, r, user, m[1])
		}
	}

	switch {
	// Stock
	case is("/api/stock", GET):
		return routes.HandleGetStock(d, r, user)
	case is("/api/stock", POST):
		return routes.HandleAddStock(d, r, user)
	}
	if m := reStock.FindStringSubmatch(path); m != nil {
		switch method {
		case PATCH:
			return routes.HandleUpdateStock(d, r, user, m[1])
		case DELETE:
			return routes.HandleDeleteStock(d, r, user, m[1])
		}
	}

	switch {
	// Stores
	case is("/api/stores", GET):
		return routes.HandleGetStores(d, r, user)
	case is("/api/stores", POST):
		return routes.HandleCreateStore(d, r, user)
	// Receipts
	case is("/api/receipts", POST):
		return routes.HandleUploadReceipt(d, r, user)
	// Recipes
	case is("/api/recipes/import", POST):
		return routes.HandleImportRecipe(d, r, user)
	}
	if m := reBarcode.FindStringSubmatch(path); m != nil {
		switch method {
		case GET:
			return routes.HandleGetBarcode(d, r, user, m[1])
		case PUT:
			return routes.HandleSetBarcode(d, r, user, m[1])
		}
	}
	if m := reStore.FindStringSubmatch(path); m != nil && method == DELETE {
		return routes.HandleDeleteStore(d, r, user, m[1])
	}
	if m := reStoreOrder.FindStringSubmatch(path); m != nil && method == PUT {
		return routes.HandleSetStoreOrder(d, r, user, m[1])
	}

	switch {
	// Templates
	case is("/api/templates", GET):
		return routes.HandleGetTemplates(d, r, user)
	case is("/api/templates", POST):
		return routes.HandleCreateTemplate(d, r, user)
	}
	if m := reTemplate.FindStringSubmatch(path); m != nil {
		switch method {
		case PATCH:
			return routes.HandleUpdateTemplate(d, r, user, m[1])
		case DELETE:
			return routes.HandleDeleteTemplate(d, r, user, m[1])
		}
	}
	if m := reTemplateList.FindStringSubmatch(path); m != nil && method == POST {
		return routes.HandleCreateListFromTemplate(d, r, user, m[1])
	}

	// List archive/clear routes
	if m := reListArchive.FindStringSubmatch(path); m != nil && method == POST {
		return routes.HandleArchiveList(d, r, user, m[1])
	}
	if m := reListClear.FindStringSubmatch(path); m != nil && method == POST {
		return routes.HandleClearList(d, r, user, m[1])
	}

	// Parameterized list routes
	if m := reList.FindStringSubmatch(path); m != nil {
		switch method {
		case PATCH:
			return routes.HandleUpdateList(d, r, user, m[1])
		case DELETE:
			return routes.HandleDeleteList(d, r, user, m[1])
		}
	}

	// Items routes
	if m := reListItems.FindStringSubmatch(path); m != nil {
		switch method {
		case GET:
			return routes.HandleGetItems(d, r, user, m[1])
		case POST:
			return routes.HandleAddItem(d, r, user, m[1])
		}
	}
	if m := reListItemOrder.FindStringSubmatch(path); m != nil && method == PUT {
		return routes.HandleReorderItems(d, r, user, m[1])
	}
	if m := reListItem.FindStringSubmatch(path); m != nil {
		switch method {
		case PATCH:
			return routes.HandleUpdateItem(d, r, user, m[1], m[2])
		case DELETE:
			return routes.HandleDeleteItem(d, r, user, m[1], m[2])
		}
	}

	return httpx.Error(http.StatusNotFound, "Not found"), nil
}

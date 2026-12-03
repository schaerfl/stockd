# stockd Go backend

The stockd backend: a single static Go binary that serves the HTTP API, the
WebSocket, the built frontend (`dist/`) and the uploads. It replaced the
TypeScript/Bun backend (`src/api`, deleted; last present in commit `22b4ab4`)
as a 1:1 drop-in: same routes, status codes, bodies, headers, cookies,
WebSocket messages, MySQL schema and Redis keys. The behavior is pinned by the
black-box parity suite in `tests/parity` (contract: `tests/parity/contract/`).
The suite wins: reproduce quirks, never "fix" them without changing the suite
and contract. The "TS source" columns and comments below name the TypeScript
files each part was ported from (`git show 22b4ab4:<path>`).

## Build, run, test

```bash
cd backend
go build -o bin/stockd ./cmd/stockd             # server: 443 (TLS) + 80, PORT is ignored
go vet ./... && gofmt -l . && go test ./...
GOOS=linux GOARCH=arm64 CGO_ENABLED=0 go build -o /dev/null ./cmd/stockd

# parity suite against Go (builds bin/stockd itself; needs `go` and `bun`)
bash scripts/parity/run.sh go [--no-redis | --demo] [-- tests/parity/<file>.test.ts]
```

Subcommands:

| Command | What |
|---|---|
| `stockd` / `stockd serve` | run the server (default) |
| `stockd migrate` | apply the pending migrations and exit (`bun run migrate` from the repo root) |
| `stockd reindex-quickwit` | rebuild the Quickwit search index from MySQL (`bun run reindex:quickwit`) |

Configuration is the environment only; no `.env` file is ever read. The binary
is started from the app root (the repo root locally, `/app` in the image):
`dist/` and the default upload dir `src/uploads` are resolved against the
working directory.

### Local development

Build the frontend once (`bun run build`, produces `dist/`), start MySQL
(`docker compose -f docker-compose.db.yml up -d`, or use the dev stack), then
from the repo root run `bun run dev` (Go backend plus the Vite dev server) or
just `bun run dev:api` for the backend. The Go binary has no file watcher
(restart it after a change) and reads no `.env` file: export `DB_*`,
`SESSION_SECRET`, `REDIS_URL` etc. in the shell that starts it. In production the image is built by the repo's
`Dockerfile` (frontend with Bun, backend cross-compiled with `CGO_ENABLED=0`).

## Layout

| Path | What | TS source |
|---|---|---|
| `cmd/stockd` | entry point, subcommands | `server.ts`, `db/migrate.ts`, `scripts/` |
| `internal/config` | every env var, JS `Number()` semantics, `FormatJSNumber`, `JSWhitespace` | `process.env` reads |
| `internal/db` | MySQL pool, `WithTx`, `CheckConnection`, migration runner + the embedded migrations (`internal/db/migrations`, the source of truth) | `db/` |
| `internal/redisx` | fail-soft Redis helpers, query-cache invalidation | `lib/redis.ts` |
| `internal/httpx` | `Deps`, `Response` + constructors, JSON encoding, body/cookie helpers, `CachedJSON` | `Response.json`, `lib/redis.ts` |
| `internal/middleware` | client IP, DDoS guard, body guard + body wrapper, timeout, security headers/CORS, login lockout, sanitise, zod-style validation | `middleware/` |
| `internal/auth` | session lookup, session cache, invalidation, `RequireAuth` | `middleware/auth.ts` |
| `internal/server` | pipeline + route table, static `dist`, TLS, listeners, startup, cleanup job | `server.ts`, `router.ts`, `lib/cleanup.ts`, `lib/selfSigned.ts` |
| `internal/routes` | one Go handler per TS handler | `routes/` |
| `internal/demo` | demo mode | `demo/` |

## Request pipeline (internal/server/router.go)

Same order as `server.ts` + `router.ts` (contract §3): `/api/ws` (any method)
→ `routes.HandleWS`, nothing else applies · DDoS guard (429 plain text, no
security headers) · `OPTIONS` anything → 204 · `GET /health` · path not
starting with `/api` → static (any method) · demo hook · body-size guard
(non-GET, not `/api/auth/avatar` / `/api/receipts`; 413 plain text, no
security headers) · timeout wrapper (408 octet-stream, `Connection: close`)
around `routeAPI`: public routes → session check (401 before any 404) →
route table → `404 {"error":"Not found"}`. Every response from the preflight
on gets the nine security headers (`middleware.SetSecurityHeaders`).

The path is the WHATWG `new URL(req.url).pathname` (`requestPathname`):
dot segments resolved, `\` as `/`, percent-escapes left encoded. Route
regexes are the TS ones; ids match `[a-f0-9-]{36}` only. There is no
`http.ServeMux` (no path cleaning, no redirects, no automatic methods).

## Writing a handler

Signatures are fixed by the router. A sketch (not the real stores handler;
follow the area contract):

```go
// public:          func HandleX(d *httpx.Deps, r *http.Request) (*httpx.Response, error)
// authenticated:   func HandleX(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error)
// with path ids:   func HandleX(d *httpx.Deps, r *http.Request, user *auth.SessionUser, listID string) (*httpx.Response, error)

var createStoreSchema = middleware.Object(
	middleware.Field("name", middleware.String().Min(1).Max(100)),
)

func HandleCreateStore(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return httpx.Error(http.StatusForbidden, "Forbidden"), nil
	}
	body, errRes := middleware.ParseBody(r, createStoreSchema) // 400 Invalid JSON / Validation failed
	if errRes != nil {
		return errRes, nil
	}
	name := middleware.SanitiseString(body["name"].(string))
	ctx := r.Context()
	if _, err := d.DB.ExecContext(ctx, "INSERT INTO stores (id, household_id, name) VALUES (?, ?, ?)", id, *user.HouseholdID, name); err != nil {
		return nil, err // → 500, generic body in production
	}
	d.Redis.InvalidateQueryCache(ctx, *user.HouseholdID)
	Broadcast(d, *user.HouseholdID, "store_created", payload) // routes.Broadcast (ws.go)
	return httpx.JSON(http.StatusCreated, storeDTO{ID: id, Name: name}), nil
}
```

Rules:

- **Return, never write.** Handlers return a `*httpx.Response`; they never
  touch an `http.ResponseWriter` (the router races them against the timeout
  and discards a late answer). Returning an `error` (or panicking) is the TS
  `throw`: `500 {"error":"Internal server error"}` in production.
- **Context.** `r.Context()` is never cancelled, on purpose: the Bun handlers
  kept running after a timeout or a client disconnect, and their writes landed.
  Pass it to every DB/Redis call.
- **Responses.** `httpx.JSON(status, v)` = `Response.json` (exact
  `application/json;charset=utf-8`). `httpx.Error(status, msg)` =
  `{"error": msg}`. `httpx.RoutedText` for `new Response('text')` returned
  through the router (the octet-stream quirk). Set cookies with
  `.WithHeader("Set-Cookie", httpx.SessionCookie(d.Cfg, id))` /
  `httpx.ClearSessionCookie`; a second header with `.AddHeader`.
  `httpx.CachedJSON` is `redisCachedJson` (content type `application/json`
  without charset on both paths, a quirk).
- **JSON = JSON.stringify.** Use `httpx.Marshal` (no HTML escaping, raw
  U+2028/2029). Key order is struct field order: use structs, or `httpx.Obj`
  for dynamic keys; never a multi-key `map` (Go sorts keys). Initialise list
  results with `make([]T, 0)` (nil slices encode as `null`). DATETIME columns
  are `time.Time` in UTC; wrap them in `httpx.JSTime` / `httpx.NullJSTime`
  to get `2026-12-02T10:11:12.000Z`. mysql2 returned `TINYINT(1)` as numbers
  and `DECIMAL` as strings: check the area contract for each field's type.
- **Bodies.** `middleware.ParseBody(r, schema)` = `parseBody`: JSON whatever
  the Content-Type, then a zod-compatible schema (`String`, `Number`, `Bool`,
  `Array`, `Object`; `.Min/.Max/.Length/.Regex/.Email/.GUID`, `.Positive/.Int`,
  `.Optional/.Nullable/.Default`). Messages, order and the code-point length
  rule match zod 4; `Validate` exists for already-parsed values,
  `middleware.Bind` copies a result into a struct. `httpx.ReadJSON` alone is
  `req.json()`. `middleware.SanitiseStrings` / `SanitiseString` =
  `sanitise.ts`. JS string helpers: `httpx.JSLength`, `httpx.JSSubstring`
  (UTF-16 semantics), `config.JSWhitespace` for `.trim()`.
- **SQL.** Keep the TS statement text. mysql2 sent every JS number as a
  `DOUBLE` parameter: pass numbers that were JS numbers as `float64` (e.g.
  `d.Cfg.SessionInactivityDays`) so MySQL sees the same types. Multi-table
  writes go through `d.DB.WithTx` (= `withTransaction`). Check `rows.Err()`.
- **Redis.** Only through `d.Redis` (fail-soft, logs once). Key names, values
  and TTLs must stay byte-identical to the Bun backend (mixed fleets share
  Redis). `d.Redis.Raw()` is for pub/sub only.
- **Sessions.** `auth.GetSessionUser`, `auth.SessionID(r)`,
  `auth.InvalidateSessionCache` (one session), `auth.InvalidateUserSessionCache`
  (every cached session of a user) — call them where the TS calls them.
  `middleware.ClientIP(r)` for `sessions.ip_address` / `login_log`;
  `middleware.CheckLoginLockout` / `LogLoginAttempt` port `rateLimit.ts`;
  `httpx.OptionalHeader(r, "User-Agent")` is `req.headers.get(...)`.
- **Numbers from config** are `float64` with JS semantics (NaN possible);
  compare them the way the TS did and render them with
  `config.FormatJSNumber` (e.g. `Max-Age`, `Retry-After`).
- Never log session ids, cookies, tokens or passwords.

## Cross-cutting hooks

| Hook | Called from | TS |
|---|---|---|
| `routes.HandleWS(d, w, r)` | `/api/ws`, any method, before everything else; owns `w` (may hijack) | `server.ts` upgrade branch + `routes/ws.ts` |
| `routes.InitWS(ctx, d)` | startup step 4 | `initRedisPubSub` |
| `routes.Broadcast(d, householdID, type, payload)` | area handlers after writes | `broadcast` |
| `routes.InitSearch(ctx, d)` | startup step 5 | `initQuickwit` |
| `routes.ReindexSearch(ctx, d)` | `stockd reindex-quickwit` | `scripts/reindex-quickwit.ts` |
| `demo.Handle(d, r, path, method)` / `demo.LogBanner()` | router step 6 / startup | `handleDemoRequest` / `logDemoBanner` |

## Behavior notes (reproduced on purpose)

- Bun's server defaults: 10 s idle timeout (headers, keep-alive, and every
  body read: `middleware.Body`), 128 MiB request bodies, HTTP/1.1 only.
  Answers go out at once even when the handler never read the body (full
  duplex), as in Bun.
- Redis is optional and fail-soft: 1 s dial/IO timeouts, no retries, a 2 s
  back-off after a connection failure; the first failure is logged once.
- Migrations: `internal/db/migrations/*.sql` are the migrations
  (source of truth; add new ones as the next numbered file); split on every `;`
  and run one statement at a time; a failure at startup is logged and the
  server keeps running (and then skips the cleanup job, like TS).
- MySQL session: utf8mb4 / `utf8mb4_general_ci` (what mysql2's `charset:
  'utf8mb4'` selects), `time_zone='+00:00'`, `parseTime`, `loc=UTC`.
- Self-signed TLS fallback is generated in Go (P-256, `CN=stockd-self-signed`,
  3650 days), no `openssl` binary needed.

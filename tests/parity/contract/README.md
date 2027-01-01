# Backend contract

> **Historical note:** references to `src/api/...` in this directory describe
> the TypeScript/Bun backend as of commit `22b4ab4`. That backend was deleted
> when the Go server in `backend/` replaced it; use `git show 22b4ab4:<path>`
> to read it.

What the stockd backend does, observed from outside (HTTP, WebSocket, SMTP,
database). The TypeScript backend (`src/api`, now deleted) was the reference
the Go server was built to match exactly. The parity suite in `tests/parity`
is the executable form of this document. Where they disagree, the suite wins and this file gets fixed.

> **Fixed after the Go port (2026-12, v0.1.2):** a set of Bun bugs the port
> first reproduced on purpose were then fixed. The area files mark each one
> "(fixed after the Go port, 2026-12)": password change ends other sessions,
> TOTP replay protection, 2FA setup no longer disables enabled 2FA, passwords
> are hashed unsanitised, login without User-Agent, `PATCH /households/me`
> validation, stock/template JSON body handling, stock merge id, foreign
> category ids, `DELETE` item 404, check/uncheck stock transitions, `/api/ws`
> behind the DDoS guard, WebSocket re-validation, and the WS Redis
> subscription refcount.

Area contracts (written by the route subtasks):

| Area | File |
|---|---|
| Auth, sessions, 2FA, password reset, profile, avatars, households, invites | [auth-households.md](auth-households.md) |
| Lists, items, categories, search, history | [lists-items.md](lists-items.md) |
| Stock, stores, templates, receipts, WebSocket, demo mode | [stock-stores-templates-receipts-ws-demo.md](stock-stores-templates-receipts-ws-demo.md) |

Each area file names the `tests/parity/<area>.test.ts` files that check it.

This file is the **global** contract: configuration, startup, the request
pipeline, headers, cookies, error shapes and quirks that apply to every route.
Tests: `tests/parity/global.test.ts`.

---

## 1. Configuration (environment variables)

All read once at startup unless noted. "Default" is what the code uses when
the variable is unset, which is not always what `.env.example` suggests.

**Empty vs unset.** An empty value (`NAME=`) behaves exactly like an unset
one for every *string, flag and URL* variable: `NODE_ENV`, `DB_*`,
`SESSION_SECRET`, `TLS_CERT_PATH`, `TLS_KEY_PATH`, `UPLOAD_DIR`, `DEMO_MODE`,
`SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`,
`CORS_ORIGIN`, `ADMIN_EMAIL`, `REDIS_URL`, `QUICKWIT_URL`. (The code reads
them with `||` or a truthiness or `=== 'true'` check.) The parity runner
relies on this when it sets `SMTP_USER`, `SMTP_PASS`, `QUICKWIT_URL`,
`TLS_CERT_PATH` and `TLS_KEY_PATH` to empty. **It does not hold** for the
variables read with `??`. There an empty value is taken as given:
`SESSION_MAX_AGE_DAYS`, `SESSION_INACTIVITY_DAYS`, `RATE_LIMIT_RPS`,
`RATE_LIMIT_BLOCK_SECS`, `LOGIN_MAX_PER_15MIN`, `LOGIN_MAX_PER_HOUR`,
`LOGIN_MAX_PER_DAY`, `LOGIN_IP_MAX_PER_15MIN`, `MAX_BODY_BYTES` and
`REQUEST_TIMEOUT_MS` become `Number('') = 0`, and `TOTP_ISSUER` becomes `''`.
The runner never sets these empty. The behavior is checked by reading, not
by tests (§10).

| Variable | Default | Effect |
|---|---|---|
| `NODE_ENV` | unset | `production`: session cookie gets `Secure`; 500 bodies are generic; CORS default is empty; reset links never fall back to the Host header. Anything else counts as development. |
| `PORT` | n/a | **Ignored.** The server always binds 443 (TLS) and 80 (plain). |
| `DB_HOST` / `DB_PORT` / `DB_NAME` / `DB_USER` / `DB_PASSWORD` | `localhost` / `3306` / `stockd` / `stockd_app` / `''` | MySQL pool (10 connections, utf8mb4, session time zone `+00:00`). |
| `SESSION_SECRET` | none | Key for encrypting TOTP secrets (AES-256-GCM). If it is valid hex of ≥ 32 bytes, the first 32 bytes are the key; otherwise the key is SHA-256 of the string. Read lazily, so a missing value only fails 2FA calls (500). |
| `SESSION_MAX_AGE_DAYS` | `30` | Session lifetime and the cookie `Max-Age` (days × 86400). |
| `SESSION_INACTIVITY_DAYS` | `7` | A session whose `last_seen_at` is older than this is rejected. Read on every request. |
| `TLS_CERT_PATH` / `TLS_KEY_PATH` | unset | PEM cert/key for :443. If unset or unreadable, a self-signed P-256 cert (`CN=stockd-self-signed`, 3650 days) is generated at startup with the `openssl` CLI. |
| `RATE_LIMIT_RPS` | `200` | DDoS guard: max requests per client IP per **60 s window** (not per second, despite the name). |
| `RATE_LIMIT_BLOCK_SECS` | `30` | How long an IP stays blocked after exceeding the window. |
| `LOGIN_MAX_PER_15MIN` / `LOGIN_MAX_PER_HOUR` / `LOGIN_MAX_PER_DAY` | `5` / `10` / `20` | Failed-login lockout per user (see auth contract). |
| `LOGIN_IP_MAX_PER_15MIN` | `20` | Failed-login lockout per client IP. |
| `MAX_BODY_BYTES` | `65536` | Cap for non-GET `/api` request bodies, except avatar and receipt uploads (§3). |
| `REQUEST_TIMEOUT_MS` | `10000` | Per-request timeout for API handlers (§3). |
| `UPLOAD_DIR` | `<app>/src/uploads` | Avatars in `$UPLOAD_DIR/avatars`, receipt photos in `$UPLOAD_DIR/receipts`. |
| `DEMO_MODE` | off | Exactly `true` enables demo mode: no migrations, no cleanup job, no Redis, fixture API without auth (demo contract). |
| `TOTP_ISSUER` | `Stockd` | Issuer in the otpauth URI. |
| `SMTP_HOST` / `SMTP_PORT` | `localhost` / `587` | Outgoing mail (password reset only). |
| `SMTP_SECURE` | not `true` | `true` = implicit TLS. Otherwise plain SMTP, upgraded with STARTTLS only if the server offers it. |
| `SMTP_USER` / `SMTP_PASS` | unset | AUTH is used only when `SMTP_USER` is set. |
| `SMTP_FROM` | `Stockd <noreply@stockd.app>` | From header and envelope sender. |
| `CORS_ORIGIN` | `''` in production, `https://localhost:5173` otherwise | The one value sent as `Access-Control-Allow-Origin` on every routed response, and the origin of password-reset links. |
| `ADMIN_EMAIL` | n/a | Listed in `.env.example` but **not read by the backend**. No admin or lockout email is ever sent. |
| `REDIS_URL` | unset | Optional cache and coordination (DDoS counters, session cache, WS pub/sub, WS per-IP counters). Every Redis failure falls back to the in-memory or MySQL path; behavior seen from outside is the same with or without Redis. |
| `QUICKWIT_URL` | unset | Optional search index. Out of scope for the parity suite. |
| `WS_REVALIDATE_MS` | `60000` | Go only (added 2026-12): how often open WebSockets are re-checked against the database; a socket whose session ended or whose user left the household is closed with `4001 Unauthorized`. Empty, `0` or invalid → default. |

The parity runner's fixed values are in `tests/parity/README.md`.

## 2. Startup sequence

1. If `DEMO_MODE=true`: print the demo banner and skip 2–3.
2. Run migrations: create `schema_migrations` if missing, then apply every
   `src/api/db/migrations/*.sql` not yet recorded, in file-name order. Each
   file is split on `;` and run statement by statement, then recorded by
   filename. **If this fails, the server logs the error and keeps going**
   without a working schema (the log line claims a retry on the first request;
   no retry happens).
3. Start the cleanup job: right away, then every 24 h, delete expired
   `sessions`, expired `password_resets` and `login_log` rows older than 30
   days. Each delete runs on its own, so one failure does not stop the others.
4. Redis pub/sub bridge for WebSocket broadcasts (does nothing without Redis).
5. Quickwit init (does nothing without `QUICKWIT_URL`).
6. Load or generate the TLS cert, then listen on **443 (HTTPS)** and **80
   (plain HTTP, no redirect)**. Both serve the identical app: same router, same
   WebSocket endpoint, same state.

`GET /health` answering 200 is the readiness signal the runner waits for.

## 3. Request pipeline (order matters)

For every request on either port:

1. **`/api/ws`** (any method) leaves the pipeline: it goes to the WebSocket
   upgrade handler (per-IP connection cap, demo refusal, session check), after
   the **DDoS guard** of step 2 (fixed after the Go port, 2026-12: Bun skipped
   the guard here). It still gets **no** security headers (WS contract).
2. **DDoS guard** (all other paths, static files included), keyed on the client
   IP (§4). Blocked → `429` (§6), no further processing.
3. **`OPTIONS` on any path** → `204`, empty body, security headers (§5). No
   routing and no auth: a preflight on an unknown path is still 204.
4. **`GET /health`** → `200 {"status":"ok","db":"connected"|"disconnected","uptime":<seconds, float>}`.
   `db` reflects whether a pool connection can be acquired. Other methods on
   `/health` are not the health check (step 5).
5. **Path not starting with `/api`** (any method, any body size) → static
   frontend (§7). Note: `/apifoo` *does* start with `/api` and is routed as API.
6. **Demo mode only:** the fixture handler answers every `/api/...` path it
   knows (demo contract).
7. **Body size guard** for every method except GET, skipped for
   `/api/auth/avatar` and `/api/receipts`:
   - `Content-Length` > `MAX_BODY_BYTES` → `413` (§6);
   - no `Content-Length` (chunked): the body is read, and past
     `MAX_BODY_BYTES` → `413`; otherwise it is buffered and handed on.
   This runs **before** authentication.
8. **Timeout wrapper** (`REQUEST_TIMEOUT_MS`) around the route handler,
   including its auth check and its body read. On timeout → `408`
   `Request Timeout` (§6). The handler is not cancelled. A request whose body
   never finishes arriving gets the 408 (tested by stalling a
   `Content-Length` body).
9. **Public routes** (no session needed): `POST /api/auth/{register,login,2fa/challenge,forgot-password,reset-password}`,
   `GET /api/invite/<uuid-ish>`.
10. **Authentication**: no valid session → `401 {"error":"Unauthorized"}`. So
    **every unknown `/api` path or wrong method is 401 without a session** and
    404 with one.
11. Route table; nothing matched → `404 {"error":"Not found"}`.
12. An exception in a handler → `500 {"error":"Internal server error"}` in
    production, `{"error":"<String(err)>"}` otherwise.
13. Every response from steps 3–12 gets the security headers (§5) added.

Path parameters only match `[a-f0-9-]{36}` (lower-case hex and dashes, exactly
36 characters). Anything else falls through to 404 (with a session).

## 4. Client IP

Changed after the Go port (2026-12); Bun trusted the headers from anyone and
never used the socket address.

- If the connection's peer is **not** in `TRUSTED_PROXIES` (default: loopback
  and the private ranges 10/8, 172.16/12, 192.168/16, fc00::/7; `none` = no
  proxy), the client IP is the peer address. `X-Forwarded-For` and
  `X-Real-IP` are ignored.
- If the peer is a trusted proxy: `X-Forwarded-For` (repeated lines joined
  with `, `) is read **from the right**; the first entry that parses as an IP
  and is not itself a trusted proxy is the client. Unparsable entries are
  skipped; if every entry is trusted, the leftmost is used. No usable
  `X-Forwarded-For` → `X-Real-IP` if it is an IP → else the peer address.
- Addresses are normalised (IPv4-mapped IPv6 unmapped, ports and zones
  dropped).

The DDoS guard, the WS per-IP cap, `login_log.ip_address`,
`sessions.ip_address` and the per-IP login lockout all use this value. The
parity runner sets `TRUSTED_PROXIES=127.0.0.0/8,::1` (the test client connects
from loopback).

## 5. Headers

### Security headers: on every response that passes through the router (steps 3–12)

```
Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' wss:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; worker-src 'self' blob:
X-Frame-Options: DENY
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Permissions-Policy: camera=(self), microphone=(), geolocation=()
Access-Control-Allow-Origin: <CORS_ORIGIN>
Access-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, OPTIONS
Access-Control-Allow-Headers: Content-Type
Access-Control-Allow-Credentials: true
```

- No `Server`, no `X-Powered-By`, no `Strict-Transport-Security`, no `Vary`,
  no compression (`Content-Encoding`) on either listener.
- **CORS never checks the request `Origin`.** `Access-Control-Allow-Origin`
  is always the configured value, for allowed, foreign and missing origins
  alike. With `NODE_ENV=production` and no `CORS_ORIGIN` the header is sent
  with an empty value (checked by reading the code; the suite always sets
  `CORS_ORIGIN`).
- **Not** added to the DDoS `429`, the body-size `413` and the WebSocket
  upgrade refusals: those leave before the router.

### Content-Type values (exact strings, no space before `charset`)

| Response | Content-Type |
|---|---|
| JSON (`Response.json`) | `application/json;charset=utf-8` |
| 413, DDoS 429, WS refusals (plain strings that skip the router) | `text/plain;charset=utf-8` |
| 408 timeout, avatar `Not found` 404 (plain strings re-wrapped by the router) | `application/octet-stream` (quirk) |
| 204 preflight | none |
| Static files | by extension, §7 |

### Stack-generated headers (not part of the contract, never asserted)

`Date`, `Content-Length`, `Connection`, `Keep-Alive`, `Transfer-Encoding`.
Also on static files: `Content-Disposition: filename="<name>"`, which Bun adds
on its own for some types (`.webmanifest`, `.gz`). For those files the Go
server may leave it out. If it sends one, it must match
`^(inline; )?filename="<name>"$` (never `attachment`). On every other response
it must be absent. Range requests on static files
(Bun answers `206`) are stack behavior and not tested. Header order and name
casing are not part of the contract.

## 6. Error bodies

| Status | When | Body | Security headers |
|---|---|---|---|
| 400 | body is not valid JSON (any Content-Type, including empty body) | `{"error":"Invalid JSON"}` | yes |
| 400 | schema validation fails | `{"error":"Validation failed","details":{<field>:[<message>,…]}}` (zod `flattenError().fieldErrors`; messages per area contract) | yes |
| 401 | no valid session | `{"error":"Unauthorized"}` | yes |
| 404 | no route matched (with a session) | `{"error":"Not found"}` | yes |
| 408 | handler exceeded `REQUEST_TIMEOUT_MS` | `Request Timeout` (octet-stream) | yes |
| 413 | body over `MAX_BODY_BYTES` | `Payload Too Large` | **no** (only `content-type: text/plain;charset=utf-8`) |
| 429 | DDoS guard | `Too Many Requests` + `Retry-After` | **no** (only `content-type` and `retry-after`) |
| 500 | unhandled error | `{"error":"Internal server error"}` (production) | yes |

Request bodies are always parsed as JSON, whatever the `Content-Type` says.
Unknown keys are dropped by validation. String fields are sanitised (tags
stripped, NUL removed, trimmed) where the area contract says so.

### DDoS guard

Each IP gets a fixed 60 s window that starts at its first request. Request
number `RATE_LIMIT_RPS + 1` inside the window gets
`429 Too Many Requests` with `Retry-After: <RATE_LIMIT_BLOCK_SECS>` and starts
a block of `RATE_LIMIT_BLOCK_SECS`. While the block lasts, every request from
that IP (any path, either listener) gets `429` with `Retry-After` = seconds
left (Redis `TTL`, or ceil(ms left / 1000) in memory). When the block ends
the window starts over. With Redis the state is shared across pods and
survives restarts (`rl:<ip>`, `block:<ip>`). Block expiry is checked by
reading the code, not by a test (it would need a ≥ 30 s wait).

## 7. Static frontend

Files come from `dist/` (Vite build). `/` maps to `/index.html`. The query
string is ignored. If the file does not exist (directories count as missing),
the server answers with `index.html` (SPA fallback) and status 200. If
`index.html` itself is missing → `404 Not found` (plain text; not tested).
Path traversal (`..`, `%2e%2e`, `%2f`, `%5c`) never reaches outside `dist/`:
URL normalisation and the literal file lookup turn every attempt into the SPA
fallback. Any HTTP method serves static files. `HEAD` returns the GET headers
without a body.

Cache headers:

| Path | Headers |
|---|---|
| `/assets/*` (content-hashed) | `Cache-Control: public, max-age=31536000, immutable` |
| `/index.html` (also every SPA fallback), `*.webmanifest`, `*/sw.js` | `Cache-Control: no-store, no-cache, must-revalidate`, `Pragma: no-cache`, `Expires: 0` |
| everything else (icons, root JS, wasm, …) | `Cache-Control: public, max-age=3600, must-revalidate` |

Content types used by the current build: `.html` `text/html;charset=utf-8`,
`.js` `text/javascript;charset=utf-8`, `.css` `text/css;charset=utf-8`,
`.webmanifest` `application/manifest+json`, `.svg` `image/svg+xml`, `.png`
`image/png`, `.woff2` `font/woff2`, `.wasm` `application/wasm`, `.gz`
`application/gzip` (sent as-is, never with `Content-Encoding`).

## 8. Session cookie

Set by login and by the 2FA challenge:

```
session=<uuid v4>; HttpOnly; SameSite=Lax; Secure; Path=/; Max-Age=<SESSION_MAX_AGE_DAYS*86400>
```

`Secure;` is present only when `NODE_ENV=production`. Without it the
attributes read `HttpOnly; SameSite=Lax; Path=/; Max-Age=…`. Cleared by logout
and account deletion with exactly:

```
session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0
```

(Note `SameSite=Strict` on the clearing cookie, not `Lax`, and no `Secure`.)
The server reads the `session` cookie by splitting `Cookie` on `;` and `=`.
Session validity, expiry, inactivity and 2FA pending state: auth contract.

## 9. Quirks worth keeping

- `PORT` is ignored. Both ports are always bound.
- `/apifoo`, `/api` and other paths with the `/api` prefix are API paths
  (401/404), not static.
- `POST /health` (or any non-GET) serves the SPA index, not the health check.
- Unknown `/api` routes are 401 before 404: auth runs before the route table.
- OPTIONS on any path is a successful preflight.
- CORS `Access-Control-Allow-Origin` is fixed, never the request origin.
- 413 and DDoS 429 carry no security headers.
- 408 and avatar-404 plain-text bodies are `application/octet-stream`.
- The body cap runs before auth and skips `/api/auth/avatar` and `/api/receipts`.
- `RATE_LIMIT_RPS` is per 60 s window.
- Migration failure at startup is not fatal.
- `ADMIN_EMAIL` does nothing.

## 10. Checked by reading, not by tests

- Self-signed cert details (CN, curve, validity) and loading `TLS_CERT_PATH`.
  The suite only checks that :443 speaks TLS and serves the same app.
- Migration failure handling and the 24 h cleanup job.
- DDoS block expiry and window rollover (they need waits of ≥ 30–60 s).
- `CORS_ORIGIN` unset in production (empty header value).
- Empty-string values of the `??`-read numeric variables and `TOTP_ISSUER`
  (§1, "Empty vs unset").
- 500 bodies (no route can be made to throw on purpose from outside).
- Bun server defaults that a Go server should match where it matters:
  `idleTimeout` 10 s (an idle keep-alive or stalled connection is closed) and
  `maxRequestBodySize` 128 MiB (bigger bodies are refused before the router,
  which affects only avatar and receipt uploads).

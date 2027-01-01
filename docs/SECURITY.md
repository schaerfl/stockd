# Security

How stockd protects accounts and data, what you should do when you run it, and
what it does not protect against. Everything here describes the code in
[`backend/internal/routes/auth.go`](../backend/internal/routes/auth.go) and
[`backend/internal/middleware/`](../backend/internal/middleware/).

## Reporting a vulnerability

Please do not open a public issue. Report it privately through
[GitHub security advisories](https://github.com/schaerfl/stockd/security/advisories/new)
with the affected version, steps to reproduce and the impact you see.
stockd is maintained in spare time: expect an answer within a week and a fix
in the next release. Only the latest release receives security fixes.

## Running it safely

- Put a reverse proxy in front that terminates TLS with a real certificate,
  and list it in `TRUSTED_PROXIES` if it is not on a private address (see
  [Client IP](#client-ip)).
- Set a long random `SESSION_SECRET` (`openssl rand -hex 32`) and keep it:
  changing it breaks every two-factor setup.
- Set `CORS_ORIGIN` to the public URL; password-reset links are built from it.
- Never expose MySQL or Redis. The Compose file publishes them on
  `127.0.0.1` only.
- Never set `DEMO_MODE` on an instance with real data.
- Back up the database and the uploads volume, and keep the image up to date.

## Passwords

- Hashed with **argon2id**: 64 MiB memory, 3 iterations, parallelism 1, 16-byte
  random salt, 32-byte hash, stored in PHC format.
- At most two hashes are computed at a time, so a flood of logins cannot
  exhaust memory.
- Length 8 to 128 characters. The password is hashed exactly as typed.
- A login for an unknown email still computes a hash, so the response time
  does not reveal whether the account exists. The error is the same:
  `401 Invalid credentials`.

## Sessions

- A session is a random UUID stored in the `sessions` table. The cookie only
  carries that ID.
- Cookie `session`: `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age` =
  `SESSION_MAX_AGE_DAYS`, and `Secure` when `NODE_ENV=production`.
- A session ends at its absolute expiry (`SESSION_MAX_AGE_DAYS`, default 30)
  or after `SESSION_INACTIVITY_DAYS` (default 7) without use. Both are checked
  on the server. Expired rows are deleted daily.
- Logout deletes the session row. Changing the password ends all other
  sessions of the user (the client can opt out with
  `sign_out_other_sessions: false`). A password reset ends all sessions.
- Setting `users.is_locked = 1` in the database blocks an account: login fails
  and existing sessions stop working (with Redis, within the 5-minute session
  cache). The app never sets it itself.
- Open WebSockets are re-checked every `WS_REVALIDATE_MS` (default 60 s) and
  closed when their session or household membership is gone.

## Two-factor authentication (TOTP)

- RFC 6238: SHA-1, 6 digits, 30 s steps, one step of clock drift accepted.
- The secret is stored encrypted with **AES-256-GCM** (random 12-byte IV) under
  a key derived from `SESSION_SECRET`. Changing `SESSION_SECRET` makes stored
  secrets unreadable.
- **Replay protection:** the last accepted time step is stored per user
  (`totp_last_step`); a code is accepted only for a newer step, so each code
  works once.
- With 2FA on, a correct password creates a pending session valid for 5
  minutes. Only a correct code turns it into a real session.
- Failed codes count toward the login lockout below.
- Enabling 2FA requires confirming a first code. Disabling it requires the
  password and a code.

## Login lockout

Every attempt is written to `login_log` (kept 30 days). Before checking the
password, the server counts failed attempts:

| Scope | Default limit | Locked for (`Retry-After`) |
|---|---|---|
| One IP, any account, last 15 min | 20 (`LOGIN_IP_MAX_PER_15MIN`) | 30 min |
| One account, last 24 h | 20 (`LOGIN_MAX_PER_DAY`) | 24 h |
| One account, last hour | 10 (`LOGIN_MAX_PER_HOUR`) | 1 h |
| One account, last 15 min | 5 (`LOGIN_MAX_PER_15MIN`) | 15 min |

A locked login gets `429` with `Retry-After`. Attempts made while locked count
as failures too.

## Password reset

The reset token is a random UUID. Only its SHA-256 hash is stored. It is
valid for 1 hour and once; requesting a new one invalidates older ones. The
response is the same whether or not the email exists. In production the link
is built from `CORS_ORIGIN` only, never from the request's `Host` header.

## Rate limiting and request limits

- **Per-IP rate limit** on every request, including the WebSocket upgrade:
  more than `RATE_LIMIT_RPS` (default 200) requests in a 60 s window blocks the
  IP for `RATE_LIMIT_BLOCK_SECS` (default 30 s) with `429`. Shared across
  replicas through Redis, in memory otherwise.
- **WebSockets:** at most 5 open per IP.
- **Body size:** JSON bodies up to `MAX_BODY_BYTES` (default 64 KiB), avatars
  5 MB, receipt photos 8 MB, anything above 128 MiB is refused before reading.
- **Time:** API requests time out after `REQUEST_TIMEOUT_MS` (default 10 s);
  connections idle for 10 s are closed.

### Client IP

Rate limits, lockouts and the WebSocket cap are keyed on the client IP:

- A client that connects directly is identified by its connection address.
  Any `X-Forwarded-For` or `X-Real-IP` it sends is ignored.
- Only connections from `TRUSTED_PROXIES` (default: loopback and the private
  ranges 10/8, 172.16/12, 192.168/16, fc00::/7) may name the client. stockd
  reads `X-Forwarded-For` from the right and takes the first address that is
  not a trusted proxy, so entries a client adds in front are ignored.
  Otherwise it uses `X-Real-IP`.

With the default list, clients on your LAN connect from trusted ranges and
could set these headers themselves. Set `TRUSTED_PROXIES` to your proxy's
address (or `none` without a proxy) if LAN clients are not trusted.

## Input handling

- All SQL uses parameterised queries.
- Request bodies are validated against a schema per endpoint (types, lengths,
  formats); unknown fields are dropped.
- Most text input (names, notes) has HTML tags and NUL characters removed and
  is trimmed. The frontend renders all text escaped and uses no raw HTML.
- Uploads must have an `image/*` type. Avatars are stored as
  `<userId>.<jpg|png|webp>`, receipts as `<uuid>.<ext>`; client file names are
  never used as paths.

## Requests to other sites

`POST /api/recipes/import` makes the server download a page a signed-in user
names. So that it cannot be used to reach your own network:

- Only `http`/`https` on ports 80 and 443, and only public IPv4 addresses. The
  check runs on the resolved address right before each connection, so redirects
  and names that point into the network are refused too.
- A refused address gives the same error as a page that does not load.
- At most 5 redirects, 4 MiB, 8 seconds and 3 downloads at once. Nothing is
  stored, and no cookies or user data are sent along.

Scanning a barcode the household has not named asks `world.openfoodfacts.org`,
unless `PRODUCT_LOOKUP=off`. Only the barcode is sent.

The site sees your server's address. To rule all these requests out completely, block
outgoing traffic from the container.

## HTTP headers

Every routed response carries:

| Header | Value |
|---|---|
| `Content-Security-Policy` | `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' wss:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; worker-src 'self' blob:` |
| `X-Frame-Options` | `DENY` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `no-referrer` |
| `Permissions-Policy` | `camera=(self), microphone=(), geolocation=()` |
| `Access-Control-Allow-Origin` | the fixed `CORS_ORIGIN`, never the request's `Origin` |

`'wasm-unsafe-eval'` is needed by the on-device receipt OCR (tesseract.js)
and by the barcode reader (zxing-wasm).
`camera=(self)` lets the app itself, but no embedded page, ask for the camera.
Only the barcode scanner does. Pictures are read on the device and never sent.

## TLS

The server serves HTTPS on 443 (TLS 1.2 or newer) and the same app over plain
HTTP on 80, without a redirect. Without `TLS_CERT_PATH`/`TLS_KEY_PATH` it
generates a self-signed ECDSA certificate at startup. Use a real certificate or
a TLS-terminating proxy for anything outside a trusted LAN.

## Demo mode

`DEMO_MODE=true` disables authentication completely and serves fixture data.
It is off unless the value is exactly `true`, and the server prints a banner
at startup when it is on.

## Known limitations

- **Private networks are trusted proxies by default.** A client on a private
  address can choose the IP its limits are counted under; narrow
  `TRUSTED_PROXIES` if that matters (see [Client IP](#client-ip)).
- **No CSRF token.** Cross-site requests are blocked by the `SameSite=Lax`
  session cookie and the fixed CORS origin, not by a token. Don't host other,
  untrusted apps on the same site (same registrable domain).
- **No email verification.** Anyone who can reach the instance can register an
  account. It starts with no access to existing households until invited.
- **Plain HTTP on port 80** serves the full app without redirecting. Don't
  expose port 80 directly; let the proxy redirect.
- **Account lock is manual.** There is no admin UI; blocking a user means
  setting `users.is_locked = 1` in the database.


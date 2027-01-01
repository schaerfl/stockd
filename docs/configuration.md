# Configuration

The server reads its configuration from environment variables once, at
startup. It never reads a `.env` file itself; Docker Compose passes `.env` to
the container. The authoritative list is
[`backend/internal/config/config.go`](../backend/internal/config/config.go).

String and flag variables treat an empty value like an unset one. **Numeric
variables do not:** `RATE_LIMIT_RPS=` means 0, not the default. Leave a numeric
variable out instead of setting it empty.

## Core

| Variable | Default | Meaning |
|---|---|---|
| `NODE_ENV` | (unset) | `production` makes the session cookie `Secure`, hides error details in 500 responses, drops the CORS default and refuses to build reset links from the `Host` header |
| `CORS_ORIGIN` | `https://localhost:5173`, empty in production | Public origin of the app, e.g. `https://stockd.example.com`. Sent as `Access-Control-Allow-Origin` and used for password-reset links |
| `UPLOAD_DIR` | `<working dir>/src/uploads` | Avatars and receipt photos (`avatars/`, `receipts/`). In the image: `/app/src/uploads`; mount a volume there or point this at one |
| `TLS_CERT_PATH` | (unset) | PEM certificate for port 443. Both paths unset or unreadable: self-signed certificate |
| `TLS_KEY_PATH` | (unset) | PEM private key for port 443 |

The server always listens on ports 80 and 443. `PORT` is not read.

## Database

| Variable | Default | Meaning |
|---|---|---|
| `DB_HOST` | `localhost` | MySQL host |
| `DB_PORT` | `3306` | MySQL port |
| `DB_NAME` | `stockd` | Database name |
| `DB_USER` | `stockd_app` | User; needs full rights on the database (migrations create tables) |
| `DB_PASSWORD` | (empty) | Password |

## Sessions and security

| Variable | Default | Meaning |
|---|---|---|
| `SESSION_SECRET` | (unset) | Key for encrypting TOTP secrets (AES-256-GCM). Use `openssl rand -hex 32`. Without it, enabling 2FA fails. **Changing it locks out every user with 2FA enabled** |
| `SESSION_MAX_AGE_DAYS` | `30` | Absolute session lifetime and cookie `Max-Age` |
| `SESSION_INACTIVITY_DAYS` | `7` | A session unused for this long is no longer accepted |
| `TOTP_ISSUER` | `Stockd` | Issuer name shown in authenticator apps |

Sessions are random IDs stored in MySQL; `SESSION_SECRET` does not sign them.

## Limits

| Variable | Default | Meaning |
|---|---|---|
| `RATE_LIMIT_RPS` | `200` | Requests per client IP per **60 s** window (despite the name). One more and the IP is blocked |
| `RATE_LIMIT_BLOCK_SECS` | `30` | How long a blocked IP gets `429` |
| `LOGIN_MAX_PER_15MIN` | `5` | Failed logins per account in the last 15 min that lock it (`Retry-After` 15 min) |
| `LOGIN_MAX_PER_HOUR` | `10` | Same for the last hour (`Retry-After` 1 h) |
| `LOGIN_MAX_PER_DAY` | `20` | Same for the last 24 h (`Retry-After` 24 h) |
| `LOGIN_IP_MAX_PER_15MIN` | `20` | Failed logins from one IP (any account) in the last 15 min that block logins from it (`Retry-After` 30 min) |
| `MAX_BODY_BYTES` | `65536` | Largest JSON request body. Avatar (5 MB) and receipt (8 MB) uploads have their own limits |
| `REQUEST_TIMEOUT_MS` | `10000` | An API request still running after this gets `408` |
| `WS_REVALIDATE_MS` | `60000` | How often open WebSockets are re-checked against their session and household |
| `TRUSTED_PROXIES` | loopback + private ranges | Proxies allowed to name the client via `X-Forwarded-For` / `X-Real-IP`: comma-separated IPs or CIDRs, or `none`. Others are identified by their connection address. See [SECURITY.md](SECURITY.md#client-ip) |

## Optional services

| Variable | Default | Meaning |
|---|---|---|
| `REDIS_URL` | (unset) | `redis://[:password@]host:6379/0`. Session and query cache, shared rate limits, WebSocket fan-out across replicas. Unset or unreachable: in-memory and MySQL fallbacks |
| `QUICKWIT_URL` | (unset) | `http://host:7280`. Quickwit narrows search candidates; MySQL still supplies the data. Unset or unreachable: MySQL-only search. Run `stockd reindex-quickwit` once after enabling it |
| `PRODUCT_LOOKUP` | `on` | Scanned barcodes the household has not named yet are looked up at `world.openfoodfacts.org`, which sees the barcode and the server's address. `off`: never ask, users type the name themselves |

## Email

Only used for password-reset mails. Without a working SMTP server the
"forgot password" form still answers normally, but no mail arrives.

| Variable | Default | Meaning |
|---|---|---|
| `SMTP_HOST` | `localhost` | SMTP server |
| `SMTP_PORT` | `587` | SMTP port |
| `SMTP_SECURE` | `false` | `true`: TLS from the start (port 465). Otherwise STARTTLS when the server offers it |
| `SMTP_USER` | (unset) | Login; no authentication when unset |
| `SMTP_PASS` | (unset) | Password |
| `SMTP_FROM` | `Stockd <noreply@stockd.app>` | Sender address |

In production the reset link is `CORS_ORIGIN` + `/reset-password?token=…`.
With `CORS_ORIGIN` unset, no reset mail is sent.

## Demo and runtime

| Variable | Default | Meaning |
|---|---|---|
| `DEMO_MODE` | (unset) | Exactly `true`: no database, no login, in-memory sample data, nothing saved. **Disables authentication** |
| `GOMEMLIMIT` | (unset) | Go runtime memory limit. Unset: 80 % of the container's cgroup v2 memory limit, if there is one |


## Compose-only variables

Read by `docker-compose.yml`, not by the server. In the Compose stack
`DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `REDIS_URL` and `UPLOAD_DIR` are
fixed by the Compose file and override `.env`.

| Variable | Default | Meaning |
|---|---|---|
| `DB_PASSWORD` | required | Also creates the MySQL user `stockd_app` |
| `MYSQL_ROOT_PASSWORD` | required | MySQL root password |
| `SESSION_SECRET` | required | Compose refuses to start without it |
| `NODE_ENV` | `production` | Passed to the app |
| `HTTP_PORT` | `80` | Host port for the app's port 80 |
| `HTTPS_PORT` | `443` | Host port for the app's port 443 |
| `MYSQL_PORT` | `3306` | Host port for MySQL, on `127.0.0.1` only |
| `REDIS_PORT` | `6379` | Host port for Redis, on `127.0.0.1` only |
| `TLS_CERT_DIR` | `./tls` | Host directory mounted read-only at `/tls` |

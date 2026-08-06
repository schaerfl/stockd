# Environment Variables

All variables are read at startup. The server will refuse to start if a required variable is absent.

`SESSION_SECRET` must be a 64-character hex string (256 bits). It is used both as the session signing key and as the AES-256-GCM encryption key for TOTP secrets.

---

## Variable Reference

| Variable                  | Required      | Default      | Description                                                                 |
|---------------------------|---------------|--------------|-----------------------------------------------------------------------------|
| PORT                      | no            | `443`        | TCP port the HTTP/HTTPS server listens on                                   |
| NODE_ENV                  | yes           |              | Runtime environment (`development`, `production`)                           |
| DB_HOST                   | yes           |              | MySQL hostname or IP address                                                |
| DB_PORT                   | no            | `3306`       | MySQL port                                                                  |
| DB_NAME                   | yes           |              | MySQL database name                                                         |
| DB_USER                   | yes           |              | MySQL user                                                                  |
| DB_PASSWORD               | yes           |              | MySQL password                                                              |
| SESSION_SECRET            | yes           |              | 64-character hex string used for session signing and TOTP secret encryption |
| SESSION_MAX_AGE_DAYS      | no            | `30`         | Absolute session lifetime in days                                           |
| SESSION_INACTIVITY_DAYS   | no            | `7`          | Session expires after this many days of inactivity                          |
| TLS_CERT_PATH             | no            |              | Path to TLS certificate file (PEM). Falls back to self-signed if absent     |
| TLS_KEY_PATH              | no            |              | Path to TLS private key file (PEM). Falls back to self-signed if absent     |
| RATE_LIMIT_RPS            | no            | `60`         | Sliding-window rate limit: maximum requests per minute per IP               |
| RATE_LIMIT_BLOCK_SECS     | no            | `300`        | Duration in seconds an IP is blocked after exceeding the rate limit         |
| REDIS_URL                 | no            |              | `redis://[:password@]host:6379/db`. Unset = all Redis features off, app behaves exactly as without it |
| QUICKWIT_URL              | no            |              | `http://host:7280`. Unset = search runs on MySQL with fuzzy ranking. When set, Quickwit supplies candidate names and MySQL supplies the data |
| LOGIN_MAX_PER_15MIN       | no            | `5`          | Maximum failed login attempts per user per 15-minute window                 |
| LOGIN_MAX_PER_HOUR        | no            | `10`         | Maximum failed login attempts per user per hour                             |
| LOGIN_MAX_PER_DAY         | no            | `20`         | Maximum failed login attempts per user per 24 hours                         |
| LOGIN_IP_MAX_PER_15MIN    | no            | `20`         | Maximum login attempts (any user) per IP per 15-minute window               |
| MAX_BODY_BYTES            | no            | `65536`      | Maximum request body size in bytes (64 KB)                                  |
| REQUEST_TIMEOUT_MS        | no            | `10000`      | Request processing timeout in milliseconds                                  |
| TOTP_ISSUER               | no            | `Stockd`     | Issuer name shown in authenticator apps                                     |
| CORS_ORIGIN               | yes (prod)    |              | Allowed CORS origin. Required when `NODE_ENV=production`                    |
| ADMIN_EMAIL               | no            |              | Email of the initial admin user (bootstrapping only)                        |
| MYSQL_ROOT_PASSWORD       | docker-compose only |         | MySQL root password injected into the database container                    |

---

## Notes

**TLS fallback.** If `TLS_CERT_PATH` or `TLS_KEY_PATH` are not set, the server generates a self-signed certificate at startup. This is acceptable for local development and internal networks but must not be used for public-facing deployments.

**CORS_ORIGIN.** In production, this must exactly match the origin of the frontend (e.g. `https://stockd.example.com`). Wildcard values (`*`) are not accepted when `NODE_ENV=production`.

**MYSQL_ROOT_PASSWORD.** This variable is consumed only by the `docker-compose.yml` database service. It is not read by the application server.

**SESSION_SECRET generation example**

```sh
openssl rand -hex 32
```

This produces a 64-character hex string suitable for use as `SESSION_SECRET`.

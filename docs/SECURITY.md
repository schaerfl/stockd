# Security

This document describes the security controls implemented in Stockd.

---

## Password Hashing

Passwords are hashed with **Argon2id** before storage. No plain-text or reversibly-encoded password ever touches the database.

Parameters:

| Parameter   | Value  |
|-------------|--------|
| memoryCost  | 65536 (64 MB) |
| timeCost    | 3 iterations  |
| parallelism | 1             |
| outputLen   | 32 bytes       |

Argon2id is preferred over bcrypt and scrypt because it combines resistance to GPU attacks (via memory hardness) with side-channel resistance.

---

## TOTP Secret Encryption

TOTP secrets are never stored in plain text. Before writing to the database, each secret is encrypted with **AES-256-GCM** using a key derived from `SESSION_SECRET`. A random 96-bit IV is generated per encryption operation and stored alongside the ciphertext. The authentication tag produced by GCM is verified on every read, providing both confidentiality and integrity.

---

## Session Cookies

Sessions use **httpOnly**, **SameSite=Strict** cookies. The `Secure` attribute is set in production.

- `httpOnly` prevents client-side JavaScript from reading the session ID.
- `SameSite=Strict` blocks the cookie from being sent in cross-site requests, mitigating CSRF.
- Absolute expiry (`SESSION_MAX_AGE_DAYS`) and inactivity expiry (`SESSION_INACTIVITY_DAYS`) are both enforced server-side; the session record is invalidated even if the cookie is still present.

---

## Login Rate Limiting

Two independent lockout mechanisms protect the login endpoint.

### Per-user lockout (tiered)

Failed attempts against a specific account are counted across three time windows:

| Window    | Maximum failures |
|-----------|-----------------|
| 15 minutes | 5              |
| 1 hour     | 10             |
| 24 hours   | 20             |

Once any threshold is exceeded the account is locked out for the remainder of the corresponding window and the response is identical to an invalid-credentials response to avoid user enumeration.

### Per-IP lockout

All login attempts (regardless of account) from a single IP are counted over a 15-minute window. If the count exceeds `LOGIN_IP_MAX_PER_15MIN` (default 20), the IP is blocked for 30 minutes.

---

## DDoS Protection — Sliding Window Rate Limiter

All routes pass through a sliding-window rate limiter keyed by client IP. The default limit is 60 requests per minute. An IP that exceeds the limit receives a `429 Too Many Requests` response and is blocked for `RATE_LIMIT_BLOCK_SECS` (default 300 seconds).

---

## Body Size Guard

Request bodies are rejected before parsing if their `Content-Length` exceeds `MAX_BODY_BYTES` (default 65536 bytes / 64 KB). This prevents memory exhaustion from oversized payloads.

---

## Request Timeout

Each request is cancelled after `REQUEST_TIMEOUT_MS` (default 10000 ms / 10 seconds) if a response has not been sent. This bounds resource consumption from slow or stalled clients.

---

## SQL Injection Prevention

All database queries use **parameterized statements** (prepared statements via `mysql2`). User-supplied values are never interpolated into query strings.

---

## Input Sanitization

User-supplied strings are sanitized before use:

- HTML and `<script>` tags are stripped.
- Null bytes (`\0`) are removed.
- Leading and trailing whitespace is trimmed.

Sanitization is applied at the boundary (request parsing) so that stored data and downstream consumers are not affected by injection attempts.

---

## Security Headers

The following HTTP response headers are set on every response:

| Header                      | Value / Policy                                      |
|-----------------------------|-----------------------------------------------------|
| Content-Security-Policy     | Restrictive policy; disallows inline scripts and external resources by default |
| X-Frame-Options             | `DENY`                                              |
| X-Content-Type-Options      | `nosniff`                                           |
| Referrer-Policy             | `strict-origin-when-cross-origin`                   |
| Permissions-Policy          | Disables unused browser features (camera, microphone, geolocation, etc.) |

`X-Frame-Options: DENY` prevents the application from being embedded in an iframe, mitigating clickjacking.

`X-Content-Type-Options: nosniff` prevents browsers from MIME-sniffing responses away from the declared content type.

---

## HTTPS

The server runs exclusively over HTTPS. If `TLS_CERT_PATH` and `TLS_KEY_PATH` are not configured, a self-signed certificate is generated at startup (suitable for development and internal use only). In production, a valid certificate issued by a trusted CA must be provided.

Plain HTTP connections are not accepted.

---

## Constant-Time Comparisons

Two operations use constant-time comparison to prevent timing attacks:

- **Invite codes** — household invite codes are compared using a constant-time byte-equality function so that an attacker cannot probe for valid codes by measuring response times.
- **Password verification on unknown users** — when a login attempt is made for an email address that does not exist, a dummy Argon2id verification is performed against a static hash. This ensures that the response time for unknown emails is indistinguishable from the response time for known-but-wrong-password attempts, preventing user enumeration via timing.

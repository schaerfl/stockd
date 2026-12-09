# Contract: auth, sessions, 2FA, password reset, profile, avatars, households, invites

Tests: `tests/parity/auth.test.ts` (part A), `tests/parity/households.test.ts`
(part B). Global rules (pipeline order, security headers, error shapes, the
session cookie) are in [README.md](README.md). Everything here assumes them.

Conventions in this file:

- "JSON" means `Content-Type: application/json;charset=utf-8` plus the 9
  security headers, nothing else (no `Set-Cookie` unless stated).
- `ISO` is a UTC timestamp `YYYY-MM-DDTHH:MM:SS.000Z` (MySQL `DATETIME`,
  second precision, serialised by `JSON.stringify(Date)`).
- `VALIDATION(field: [msg…])` is
  `400 {"error":"Validation failed","details":{"field":["msg",…]}}` (zod 4
  `flattenError().fieldErrors`). Keys appear only for failing fields; a field
  can have several messages in the order the checks are declared. A body that
  is valid JSON but not an object gives `details: {}`.
- `MISSING` = `Invalid input: expected string, received undefined`. Wrong
  JSON type: `Invalid input: expected string, received number` (etc.).
- Body not parseable as JSON (any `Content-Type`, empty body included) →
  `400 {"error":"Invalid JSON"}` wherever a route says "zod body".
- **sanitise** = for every string in the validated body: remove
  `/<[^>]*>/g`, remove NUL, then trim. It runs **after** validation, so
  length rules apply to the raw string.
- `401 Unauthorized` = `401 {"error":"Unauthorized"}` from the auth step.
- Times like "+48 h" are MySQL `DATE_ADD(NOW(), …)` (DB clock, UTC).

Zod messages used below (exact strings):

| Rule | Message |
|---|---|
| `min(n)` | `Too small: expected string to have >=n characters` |
| `max(n)` | `Too big: expected string to have <=n characters` |
| `length(n)` too short / too long | `Too small: expected string to have exactly n characters` / `Too big: expected string to have exactly n characters` |
| `email()` | `Invalid email address` |
| `guid()` | `Invalid GUID` (any 8-4-4-4-12 hex, any version) |
| username regex | `Invalid string: must match pattern /^[a-zA-Z0-9_\- ]+$/` |
| code regex | `Invalid string: must match pattern /^\d+$/` |

---

## A. Auth

### Data model and user DTO

`users`: `id CHAR(36)` (UUID v4), `username VARCHAR(32)` (**not unique**:
duplicates allowed since migration 014), `email VARCHAR(255)` unique, always
stored lower-case, `password_hash`, `avatar_path` (file name or NULL),
`totp_secret` (ciphertext or NULL), `totp_enabled TINYINT`, `is_locked
TINYINT` (no API sets it), `created_at`, `totp_last_step BIGINT NULL`
(migration 021: the last accepted TOTP time step, see "TOTP verification";
NULL after the secret is generated or cleared), `password_hash_raw TINYINT(1)
NOT NULL DEFAULT 0` (migration 021: 1 = `password_hash` is the hash of the
password as typed; 0 = legacy, possibly the hash of the sanitised password,
see "Legacy password hashes"). Neither column is in any response.

User DTO (register, login, 2FA challenge, profile):

```json
{"id":"<uuid>","username":"…","email":"<lower-case>","avatar_url":null | "/api/avatars/<id>","totp_enabled":false,"created_at":"<ISO>"}
```

`avatar_url` is `/api/avatars/<user id>` iff `avatar_path` is non-NULL;
`totp_enabled` is a boolean (`totp_enabled = 1`).

### Stored formats (cross-implementation compatibility)

These are read and written by both implementations against the same database.

**Password hash.** Argon2id, version 19, `m=65536` (KiB), `t=3`, `p=1`,
16-byte random salt, 32-byte output, PHC string with unpadded standard
base64:

```
$argon2id$v=19$m=65536,t=3,p=1$<22 chars salt>$<43 chars hash>
```

Any existing PHC argon2 hash in the column must verify (the Bun library reads
the parameters from the string). Test literal: password `parity-literal-pw-1`,
hash `$argon2id$v=19$m=65536,t=3,p=1$e2gr53c774d2ZgSXLyAnaQ$03bOr3Hy53T86yCdpYQramWybxRRE48RE5oQkKGLc1s`.
Written by register, change-password and reset-password, each of which also
sets `password_hash_raw = 1` (fixed after the Go port, 2026-12).

**TOTP secret at rest.** Plaintext is the base32 secret string (32 chars,
`[A-Z2-7]`, 20 random bytes, no padding). Encryption: AES-256-GCM, random
12-byte IV, 16-byte tag, no AAD. Stored as
`hex(iv) ":" hex(tag) ":" hex(ciphertext)` (lower-case hex; 24 + 1 + 32 + 1 +
64 = 122 chars for a 32-char secret). Key: if `SESSION_SECRET` decoded as hex
(Node `Buffer.from(s,'hex')`: decodes leading hex pairs, stops at the first
non-hex pair) is ≥ 32 bytes, its first 32 bytes; otherwise
`SHA-256(SESSION_SECRET as UTF-8)`. Missing `SESSION_SECRET` throws → 500 on
the 2FA routes. Test literal (runner key
`0123456789abcdef` × 4): plaintext `JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP` ↔
`ccabd94cb7744150de79cdbe:448c7360d4e35f3fb456e9e959167197:986f740c940bfd38a1e4cda80a9dd3dda5d489f5ee336aa5f6bcda225298efbc`.

**TOTP verification.** RFC 6238, SHA-1, 6 digits, 30 s period, window ±1 step
(previous, current, next accepted; ±2 rejected). Replay protection (fixed after the Go port, 2026-12):
every accepted code claims its time step (the HOTP counter `floor(unix/30)`
it matched) with
`UPDATE users SET totp_last_step = <step> WHERE id = ? AND totp_secret = <the
checked ciphertext> AND (totp_last_step IS NULL OR totp_last_step < <step>)`;
when no row changes, the code counts as wrong (same response as a wrong
code). So a code works once, and after a code of step S only codes of a step
> S are accepted. Applies to 2FA verify, the 2FA challenge and 2FA disable.
2FA setup and disable set `totp_last_step = NULL`. (Bun pods in a mixed fleet
neither check nor reset it.)

**Password reset token.** The emailed token is a UUID v4. Stored as
`password_resets.token_hash = lower-case hex SHA-256 of the token string
(UTF-8)`; the token itself is never stored.

**Session id.** UUID v4, stored verbatim as `sessions.id` and sent as the
cookie value.

### Sessions

Cookie (global contract §8): login and 2FA challenge set
`session=<id>; HttpOnly; SameSite=Lax; Secure; Path=/; Max-Age=<SESSION_MAX_AGE_DAYS*86400>`
(Secure only with `NODE_ENV=production`); logout and account deletion set
`session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`. No other route sets
a cookie: authenticated requests (`GET /api/auth/me` included) never refresh
or re-send it.

**Absolute lifetime.** `expires_at` is written only by login and by the 2FA
challenge. Activity updates `last_seen_at` and nothing else: no sliding
expiry, no cookie refresh. A session dies at `expires_at` however active it
is, or earlier after `SESSION_INACTIVITY_DAYS` without a request.

`sessions` row: `id`, `user_id`, `ip_address` (client IP, global §4),
`user_agent` (request `User-Agent` truncated to 512 chars; NULL when the
login request has no `User-Agent` (fixed after the Go port, 2026-12)), `is_pending_2fa`,
`expires_at`, `last_seen_at` (default NOW), `created_at`.

A request is authenticated when the `session` cookie names a row with
`expires_at > NOW()`, `last_seen_at > NOW() - SESSION_INACTIVITY_DAYS days`,
`is_pending_2fa = 0`, joined user with `is_locked = 0`. Otherwise 401. The
session user carries `household_id` / `household_role` from
`household_members` (LEFT JOIN; NULL when none).

On success `last_seen_at = NOW()` is written:

- without Redis: on every authenticated request;
- with Redis: only when `SET seen:<id> 1 NX EX 900` succeeds, i.e. at most
  once per 900 s per session.

**Session cache (Redis only).** The session user JSON is cached as
`sess:<id>` for 300 s after a MySQL lookup. A cache hit skips **all** checks
(expiry, inactivity, lock, pending) and the household fields come from the
cache. Invalidation (delete `sess:*` entries whose user id matches, plus their
`seen:` keys) happens on: logout (that session only), password reset, account
deletion, household create, join, leave (non-last-member path only), kick
(target), role change (target), change-password (every session but the
caller's, fixed after the Go port, 2026-12). Not on: profile update, `is_locked` changes,
settings, rotate, last-member leave.

#### Redis keys (byte-compatible across implementations)

Bun and Go pods share one Redis during a rolling deploy, so these keys are
part of the contract (DB index from `REDIS_URL`, no key prefix):

| Key | Value | TTL | Written | Deleted |
|---|---|---|---|---|
| `sess:<session id>` | `JSON.stringify` of `{"id","username","email","totp_enabled","household_id","household_role"}` in exactly this key order, no whitespace; `totp_enabled` boolean, the household fields string or `null`. Example: `{"id":"…","username":"bob","email":"bob@x.test","totp_enabled":false,"household_id":null,"household_role":null}` | `SET … EX 300` | after every MySQL session lookup (cache miss), i.e. the first authenticated request after login or invalidation | invalidation (below) or TTL |
| `seen:<session id>` | `1` | `SET … NX EX 900` | on every authenticated request (hit or miss); `UPDATE sessions SET last_seen_at = NOW()` runs only when the NX set succeeded | invalidation or TTL |

- Login and the 2FA challenge write no key.
- A cache hit reads `sess:` with `GET` and refreshes neither TTL.
- An entry is trusted as-is: whatever another pod wrote (household id, role)
  is what the request sees. An entry that is not valid JSON is ignored, the
  MySQL lookup runs and overwrites it.
- Invalidation of one session (logout): `DEL sess:<id> seen:<id>`.
  Invalidation of a user (reset-password, account deletion, household create,
  join, non-last leave, kick target, role-change target): `SCAN` for
  `sess:*`, `GET` each, and for every entry whose `id` equals the user id
  `DEL sess:<id> seen:<id>`. Other users' entries stay.
- Change-password (fixed after the Go port, 2026-12): `DEL sess:<id> seen:<id>` for every other
  session row it deletes, then the user invalidation above skipping the
  caller's `sess:<id>` (so entries whose row is already gone go too). The
  caller's entry stays. DEL, SCAN and these GETs ignore the Redis back-off.
- Every Redis error is swallowed and the MySQL path runs (the request behaves
  as without Redis).

Mode-dependent behavior (pinned in both modes):

| Situation | Redis | No Redis |
|---|---|---|
| session used < 300 s ago, then `expires_at` passed or user locked | still 200 (cache) | 401 |
| `last_seen_at` after a second request within 900 s | not rewritten | `NOW()` |
| last member leaves (household deleted), then `GET /api/auth/me` | still shows old `household_id`/`admin` | `null`/`null` |
| … then `GET /api/households/me` | `404 {"error":"Not found"}` | `404 {"error":"Not in a household"}` |

Expiry tests backdate `sessions.expires_at` / `last_seen_at` **before** the
session's first authenticated request, so they hold in both modes.

### POST /api/auth/register (public)

Zod body: `username` string 3..32 matching `^[a-zA-Z0-9_\- ]+$`; `email`
email, max 255; `password` string 8..128. Then sanitise username and email;
the password is hashed exactly as typed (fixed after the Go port, 2026-12; Bun sanitised it too, see
"Legacy password hashes" under login). Email lower-cased.

- Email exists (case-insensitive) → `409 {"error":"Email already taken"}`.
- Insert user (argon2id hash of the raw password) → `201` user DTO. No
  cookie (registration does not log in).

### POST /api/auth/login (public)

Zod body: `email` email; `password` string min 1. Not sanitised. Email
lower-cased for the lookup. Order:

1. Look up user by email.
2. Lockout check (below) for (user id or NULL, client IP). Locked → log
   attempt `(user_id, ip, succeeded=0, reason)` and
   `429 {"error":"Too many login attempts. Please try again later."}` with
   `Retry-After: <secs>` (JSON + `retry-after`).
3. No user → hash a dummy password (timing), log `(NULL, ip, 0, 'not_found')`,
   `401 {"error":"Invalid credentials"}`.
4. `is_locked` → log `'account_locked'`, `401 {"error":"Invalid credentials"}`.
5. Wrong password → log `'wrong_password'`, `401 {"error":"Invalid credentials"}`.
6. Create session. 2FA enabled → `is_pending_2fa = 1`, `expires_at = NOW() +
   5 min`; else `expires_at = NOW() + SESSION_MAX_AGE_DAYS*24*60 min`. Log
   `(user_id, ip, 1, NULL)`. Without a `User-Agent` header the session row
   stores `user_agent = NULL` and the login proceeds normally
   (fixed after the Go port, 2026-12; Bun answered 500 here).
7. 2FA → `202 {"requires2fa":true,"tempToken":"<session id>"}`, no cookie.
   Otherwise `200` user DTO + session cookie.

Timing equalisation (dummy hash) is not observable as a contract beyond
status/body.

**Legacy password hashes** (fixed after the Go port, 2026-12). Accounts
registered by Bun stored the hash of the *sanitised* password; their rows
have `password_hash_raw = 0` (the column default, also for rows a Bun pod
writes during a rollout). Login, change-password (current password), 2FA
disable and account deletion verify the raw input; only when
`password_hash_raw = 0`, that fails and sanitising changes the input, they
also verify the sanitised form. A match counts as a correct password in every
respect (no `wrong_password` row). The stored hash is never rewritten by a
check (no rehash); it becomes raw only through change-password or
reset-password. With `password_hash_raw = 1` only the raw input verifies, so
variants that sanitise to the password (`" pw "`, `"<i>pw"`) are refused.

`login_log` rows: `user_id` (NULL for unknown email), `ip_address`,
`attempted_at` (NOW), `succeeded`, `failure_reason` ∈ {`not_found`,
`account_locked`, `wrong_password`, `2fa_failed`, `ip_blocked`,
`too_many_attempts`, `suspended`, NULL}, `user_agent` (truncated to 512;
NULL when the header is absent).

### Login lockout

Counts **failed** rows (`succeeded = 0`) in `login_log`, including the rows
written by refused (locked) attempts. Successful logins never reset counts.
Checked in this order; the first hit wins:

| Check | Window | Threshold (env, runner value) | Retry-After | Logged reason |
|---|---|---|---|---|
| per IP (`ip_address` = client IP) | 15 min | `>= LOGIN_IP_MAX_PER_15MIN` (19) | `1800` | `ip_blocked` |
| per user | 24 h | `>= LOGIN_MAX_PER_DAY` (19) | `86400` | `suspended` |
| per user | 1 h | `>= LOGIN_MAX_PER_HOUR` (9) | `3600` | `too_many_attempts` |
| per user | 15 min | `>= LOGIN_MAX_PER_15MIN` (4) | `900` | `too_many_attempts` |

Windows are `attempted_at > NOW() - INTERVAL …` (strict). The per-user check
is skipped for unknown emails. Because refused attempts are logged as failed
rows (per user **and** per IP), retrying while locked escalates the lock with
no further wrong password: with the runner values, 4 wrong passwords, then
refused attempts get `900` while the user has 4–8 failed rows, `3600` at
9–18 and `86400` (`suspended`) at 19. From a single client the 19th failed
row also reaches the per-IP limit, and the IP check wins (`1800`,
`ip_blocked`). Ageing out only the original `wrong_password` rows does not
unlock while the refused rows still reach a threshold. The lock applies even to the correct password
and from any IP (per-user) or for any account (per-IP). It lifts when enough
failed rows age out of the window; there is no other unlock. With the runner
values: 3 failures then the correct password → 200; 4 failures → the 5th
attempt is 429 `900`.

### POST /api/auth/2fa/challenge (public)

Zod body: `tempToken` guid; `code` string length 6, `^\d+$`.

1. Pending session: `id = tempToken AND is_pending_2fa = 1 AND expires_at >
   NOW()` (joined to the user). None → `401 {"error":"Invalid or expired 2FA session"}`.
2. Decrypt the user's `totp_secret`, check the code (±1 step) and claim its
   step (replay protection, see "TOTP verification").
3. Wrong or already used code → log `(user_id, client ip, 0, '2fa_failed', ua)`, then run the
   lockout check; locked → **delete the pending session** and `429` (same body
   and `Retry-After` as login); else `401 {"error":"Invalid 2FA code"}` (token
   still usable).
4. Success → `is_pending_2fa = 0`, `expires_at = NOW() + SESSION_MAX_AGE_DAYS
   DAY`; `200` user DTO (`totp_enabled: true`) + session cookie whose value is
   the **tempToken** (same session id). No `login_log` row on success.

The challenge may come from any client (token in body; no cookie needed).
The failure row and the lockout check use the **challenge request's** client
IP and User-Agent; the session row keeps the IP/UA of the login request. The
success path runs **no lockout check and no `is_locked` check**: a user
locked out by failed logins after receiving the token still completes the
challenge (200 + cookie), and for a `users.is_locked` user the session is
promoted and the cookie set, but every later request with it is 401 (the
session lookup rejects locked users).

Not logged to `login_log` (no row, no lockout effect): failed 2FA verify,
failed 2FA disable (password or code), wrong current password on
change-password, wrong password on account deletion.
Quirk: if 2FA was disabled after the login (secret NULL), decryption throws →
`500 {"error":"Internal server error"}`.

### POST /api/auth/logout (auth)

Deletes the session named by the `session` cookie (and its cache entry);
`200 {"ok":true}` + clearing cookie. Other sessions of the user stay valid.
Without a valid session → 401 (no cookie cleared).

### GET /api/auth/me (auth)

`200` user DTO (fresh from `users`) + `"household_id": <uuid|null>,
"household_role": "admin"|"member"|null` (from the session, i.e. possibly
cached). The `404 {"error":"Not found"}` branch (user row gone) is unreachable
from outside: deleting a user cascades its sessions.

### POST /api/auth/2fa/setup (auth)

No body. 2FA enabled (`users.totp_enabled = 1`, read from MySQL) →
`409 {"error":"2FA is already enabled"}`, nothing changes (fixed after the Go port, 2026-12; Bun
silently turned 2FA off). Otherwise generates a new 20-byte secret, stores it
encrypted with `totp_enabled = 0` and `totp_last_step = NULL`. Response `200`:

```json
{"uri":"otpauth://totp/<enc(TOTP_ISSUER)>:<enc(email)>?issuer=<enc(TOTP_ISSUER)>&secret=<base32>&algorithm=SHA1&digits=6&period=30","secret":"<base32>"}
```

`enc` = `encodeURIComponent` (`@` → `%40`, `+` → `%2B`). The email is the one
in the session. **No QR code** is returned (the frontend renders it); there is
no QR data-URL field.

### POST /api/auth/2fa/verify (auth)

Zod body `code` (length 6, digits). `totp_secret` NULL →
`400 {"error":"2FA not set up"}`. Wrong code → `400 {"error":"Invalid code"}`
(not logged, no lockout); an already used code (replay protection) is a
wrong code. OK → `totp_enabled = 1`, `200 {"ok":true,"totp_enabled":true}`.
Works again when already enabled (with a code of a later step).

### DELETE /api/auth/2fa (auth)

Zod body `password` (min 1), `code` (length 6, digits). Order:
`totp_enabled = 0` → `400 {"error":"2FA is not enabled"}`; wrong password →
`401 {"error":"Invalid password"}`; wrong or already used code →
`401 {"error":"Invalid 2FA code"}`;
else `totp_enabled = 0, totp_secret = NULL, totp_last_step = NULL`,
`200 {"ok":true,"totp_enabled":false}`. Failures are not logged.

### POST /api/auth/forgot-password (public)

Zod body `email` (email). Always
`200 {"ok":true,"message":"If an account exists with that email, a reset link has been sent."}`.
If a user has that (lower-cased) email:

1. `UPDATE password_resets SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL`
   (older tokens die).
2. Insert `{id uuid, user_id, token_hash = sha256hex(token), expires_at = NOW() + 1 HOUR}`.
3. Link `<CORS_ORIGIN>/reset-password?token=<token>`. In production without
   `CORS_ORIGIN` no mail is sent (checked by reading); outside production the
   origin falls back to `https://<Host header or localhost>`.
4. Send mail; a send failure is logged and still answered 200 (checked by
   reading).

Mail (SMTP, `SMTP_FROM` as From and envelope sender, `To:` the lower-cased
email), `multipart/alternative`, subject `Reset your Stockd password`.
text/plain part, exactly:

```
You requested a password reset. Click the link below to set a new password:

<link>

This link expires in 1 hour.

If you didn't request this, you can safely ignore this email.
```

text/html part, exactly (leading newline and indentation included; the test
holds the literal):

```
\n      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 480px; margin: 0 auto; padding: 32px 24px;">
        <h2 style="color: #14291a; margin-bottom: 16px;">Reset your password</h2>
        <p style="color: #555; line-height: 1.5;">You requested a password reset for your Stockd account. Click the button below to set a new password:</p>
        <a href="<link>" style="display: inline-block; background: #14291a; color: white; padding: 14px 28px; border-radius: 12px; text-decoration: none; font-weight: bold; margin: 20px 0;">Reset Password</a>
        <p style="color: #888; font-size: 14px; line-height: 1.5;">This link expires in 1 hour. If you didn't request this, you can safely ignore this email.</p>
      </div>
    (4 trailing spaces)
```

Transfer encoding, boundary, Message-ID and Date are not part of the contract.

### POST /api/auth/reset-password (public)

Zod body `token` guid, `new_password` string 8..128 (not sanitised). Row with
`token_hash = sha256hex(token) AND expires_at > NOW() AND used_at IS NULL`;
none → `400 {"error":"Invalid or expired reset link"}`. Else: `used_at = NOW()`,
new argon2id hash, **delete all sessions of the user** (and their cache),
`200 {"ok":true}`, no cookie. Lockout counters are not touched.

### PATCH /api/auth/profile (auth)

Zod body: `username` (as register, optional), `email` (email max 255,
optional); sanitise. If `email` is truthy: lower-case; used by another user →
`409 {"error":"Email already taken"}` (nothing written); else update. If
`username` is truthy (after sanitising) update it (quirk: a username that
sanitises to `""` is silently ignored). `200` user DTO from the DB. `{}` →
200, unchanged.

### POST /api/auth/password (auth)

Zod body `current_password` (min 1), `new_password` (8..128), not sanitised,
and optional boolean `sign_out_other_sessions` (default `true`; added
2026-12). Wrong current → `401 {"error":"Current password is incorrect"}`.
Else new hash, then, unless `sign_out_other_sessions` is `false`, **every
other session of the user is deleted** (rows and Redis cache entries, see
"Session cache"); the caller's session stays valid (fixed after the Go port,
2026-12). `200 {"ok":true}`.

### DELETE /api/auth/account (auth)

Zod body `password` (min 1). Wrong → `401 {"error":"Invalid password"}`. Else:

1. If the session has a household: if no other member → delete the
   membership and the household (FK cascades: lists, items, categories,
   stores, stock, templates, invite links, receipts, history); otherwise delete
   only the membership, then — so deleting an account never leaves the
   household without an admin — if no admin remains, promote the
   earliest-joined remaining member (`joined_at ASC`, then `user_id ASC`) to
   admin and drop their session cache.
2. Delete all sessions of the user (+ cache), then the user. FK effects:
   `password_resets`, `invite_links` created by the user, `household_members`,
   `item_history` rows of the user are deleted (CASCADE);
   `households.created_by`, `lists.created_by`, `items.added_by`,
   `items.checked_by`, `templates.created_by`, `receipts.uploaded_by`,
   `login_log.user_id` become NULL.
3. `200 {"ok":true}` + clearing cookie.

Any DB error in step 1–2 → `500 {"error":"Failed to delete account"}` (checked
by reading; not reachable from outside).

### POST /api/auth/avatar (auth)

Skips the global body cap. Order:

1. `Content-Type` must start with `image/` → else
   `400 {"error":"Must be an image"}` (also when absent).
2. Extension: Content-Type contains `png` → `png`; else contains `webp` →
   `webp`; else `jpg` (gif, svg, jpeg, … all become `.jpg`).
3. Body read fully; `> 5242880` bytes →
   `413 {"error":"Image too large (max 5MB)"}` (JSON with security headers,
   unlike the global 413). Exactly 5 MiB is accepted.
4. `mkdir -p $UPLOAD_DIR/avatars`; failure →
   `500 {"error":"Avatar storage is unavailable on the server"}` (checked by
   reading).
5. Write the bytes as `$UPLOAD_DIR/avatars/<user id>.<ext>`, set
   `users.avatar_path = '<user id>.<ext>'`, `200 {"avatar_url":"/api/avatars/<user id>"}`.

Quirks: **no magic-byte or content check** (any bytes are stored); a previous
file with another extension is not deleted.

### GET /api/avatars/:id (auth)

`:id` must match `[a-f0-9-]{36}` (else router `404 {"error":"Not found"}`
JSON). Any authenticated user may fetch any user's avatar. No `avatar_path`,
unknown user, or file missing on disk → `404`, body `Not found`,
`Content-Type: application/octet-stream` (plain string through the router,
global quirk). Found → `200`, the file bytes, security headers +
`Cache-Control: public, max-age=3600` + `Content-Type` by extension
(`image/png`, `image/jpeg`, `image/webp`). No `ETag`/`Last-Modified`.

---

## B. Households

### Data model

`households`: `id` uuid, `name VARCHAR(100)`, `invite_code CHAR(8)` unique,
`invite_expires_at`, `created_by` (NULL after the creator is deleted),
`created_at`, `list_mode ENUM('static','rotating') DEFAULT 'rotating'`,
`archive_days INT DEFAULT 30`, `currency CHAR(3) DEFAULT 'EUR'`,
`replenish_list_id` (FK lists, SET NULL). `household_members`:
`(household_id, user_id)` PK, `role ENUM('admin','member')`, `joined_at`.
A user is in at most one household (enforced by the handlers, not the
schema). `invite_links`: `id` uuid, `household_id`, `invite_code` (copy),
`created_by`, `created_at`, `expires_at`.

Invite code: 8 chars of nanoid, upper-cased, every char outside `[A-Z0-9]`
replaced by `X` → always `^[A-Z0-9]{8}$`. Valid 48 h
(`invite_expires_at = NOW() + 48 HOUR`) from create/rotate.

`HOUSEHOLD_UPDATED` broadcast = WebSocket message
`{"type":"HOUSEHOLD_UPDATED","payload":{}}` to the household's connections.

"Admin check" below = session `household_id` set and `household_role ===
'admin'` (from the possibly cached session), else `403 {"error":"Forbidden"}`.

### POST /api/households (auth)

1. Membership read **from MySQL** (not the session): already a member →
   `409 {"error":"You already belong to a household"}` — before the body is
   read (invalid JSON also gets 409).
2. Zod body `name` 1..100, sanitise (quirk: `<i></i>` → stored `""`).
3. Insert household (+48 h invite) and membership `admin`; invalidate the
   user's session cache.
4. `201 {"id":"<uuid>","name":"<sanitised>","invite_code":"<code>"}`.

No categories or lists are created.

### POST /api/households/join (auth)

1. Already a member (MySQL) → 409 as above, before the body.
2. Zod body `invite_code` string length 8 (not sanitised).
3. Among households with `invite_expires_at > NOW()`, find one whose code
   equals the given code **case-insensitively** (both upper-cased, constant
   time). None → `404 {"error":"Invalid or expired invite code"}`.
4. Insert membership `member`, invalidate the user's cache, broadcast
   `HOUSEHOLD_UPDATED`, `200 {"id":"<household id>","name":"<name>"}`.

### GET /api/households/me (auth)

Session `household_id` NULL → `404 {"error":"Not in a household"}`. Row
missing (stale cache, see mode table) → `404 {"error":"Not found"}`. Else `200`:

```json
{"id":"…","name":"…","list_mode":"rotating","archive_days":30,"currency":"EUR","replenish_list_id":null,"created_at":"<ISO>",
 "members":[{"id":"<user id>","username":"…","role":"admin","joined_at":"<ISO>"}, …],
 "invite_code":"…","invite_expires_at":"<ISO>"}
```

`members` ordered by `joined_at` ascending (ties: unspecified; the test moves
one `joined_at` back to pin the order). `invite_code` and `invite_expires_at`
only when the session role is `admin`; for members the keys are absent (not
null). `archive_days` is a JSON number.

### POST /api/households/invite/rotate (auth, admin)

No body. New code, `invite_expires_at = NOW() + 48 HOUR`,
`200 {"invite_code":"<new>"}`. The old code stops working. Existing invite
links are not touched (they keep the old code).

### POST /api/households/invite/link (auth, any member)

No body. No household → `403 {"error":"Forbidden"}` (role not checked: members
may create links). Delete every link of the household, insert
`{id uuid, household_id, invite_code = current code, created_by, expires_at =
NOW() + 24 HOUR}`, `201 {"link_id":"<uuid>"}`.

### GET /api/invite/:id (public)

`:id` must match `[a-f0-9-]{36}`; otherwise the path is not public and goes
through auth (401 without session, `404 {"error":"Not found"}` with one).
Link with `expires_at > NOW()` joined to its household → `200
{"invite_code":"<code stored in the link>","household_name":"<current name>","expires_at":"<ISO>"}`;
else `404 {"error":"Invite link expired or invalid"}`. Quirk: the code is the
snapshot from link creation, so after a rotate the link shows a code that no
longer joins.

### POST /api/households/leave (auth)

1. No household (session) → `400 {"error":"Not in a household"}`.
2. Session role admin and the household has ≤ 1 admin:
   - other (non-admin) members exist →
     `400 {"error":"You are the only admin. Promote another member before leaving."}`;
   - none → delete the membership and the household (cascade);
     `200 {"ok":true}`. **No cache invalidation and no broadcast** (mode
     table).
3. Otherwise delete the membership, invalidate the user's cache, broadcast
   `HOUSEHOLD_UPDATED`, `200 {"ok":true}`.

### PATCH /api/households/me (auth, admin)

Admin check first. Body: `req.json()`, parse failure → `{}` (so invalid JSON
→ `400 No fields to update`). Not zod. Fields, in this order:

| Field | Accepted | Written |
|---|---|---|
| `list_mode` | exactly `"static"` or `"rotating"` | as is; anything else ignored |
| `archive_days` | any value `!== undefined`; `n = Number(v)` (ECMAScript ToNumber) must be finite, else **return** `400 {"error":"Invalid number"}` (nothing written) | `max(1, min(365, n))`, sent as a double into an INT column; MySQL rounds half to even (`2.5→2`, `3.5→4`, `3.7→4`) |
| `name` | string with non-empty `trim()` | `trim()`ed only — **not sanitised** (quirk: tags kept). Trimmed name over 100 characters (code points, as the column counts) → **return** `VALIDATION(name: ["Too big: expected string to have <=100 characters"])`, nothing written (fixed after the Go port, 2026-12; Bun answered 500) |
| `currency` | one of `EUR`, `CHF`, `USD`, `GBP` (case-sensitive) | as is; else ignored |
| `replenish_list_id` | `null` → write NULL; a string matching `^[a-f0-9-]{36}$` that is a non-archived list of this household | the id; anything else ignored |

`archive_days` coercion is JavaScript `Number(v)` on the decoded JSON value:
`null`/`false`/`""` → 0, `true` → 1; a string is trimmed (whitespace incl.
line breaks), empty → 0, then parsed as a decimal literal (sign, fraction,
exponent: `"1e2"` → 100), or `0x`/`0o`/`0b` hex/octal/binary without sign
(`"0x10"` → 16, `"0b11"` → 3), or `Infinity`; anything else (`"12px"`,
`"abc"`) → NaN. An array becomes `Number(String(arr))`: `[]` → `""` → 0,
`[5]`/`["8"]` → 5/8, `[1,2]` → `"1,2"` → NaN, `[{}]` → NaN. An object → NaN.
Pinned cases: `0→1`, `1000→365`, `-5→1`, `"12"→12`, `null→1`, `true→1`,
`false→1`, `""→1`, `" 7 "→7`, `"1e2"→100`, `"0x10"→16`, `"0b11"→3`, `[5]→5`,
`["8"]→8`, `[]→1`; 400 for `"abc"`, `{}`, `[1,2]`, `"Infinity"`, `"12px"`,
`[{}]`.

No field written → `400 {"error":"No fields to update"}`. Else one UPDATE,
broadcast `HOUSEHOLD_UPDATED`, `200 {"ok":true}`. A JSON `null` body →
`VALIDATION()` i.e. `400 {"error":"Validation failed","details":{}}`
(fixed after the Go port, 2026-12; Bun answered 500).

### DELETE /api/households/members/:id (auth, admin) — kick

`:id` must match `[a-f0-9-]{36}` (else 404 Not found). Order: admin check →
`:id` is self → `400 {"error":"Cannot kick yourself"}` → target not a member
of the admin's household (another household's user or unknown id) →
`404 {"error":"User not in household"}`. Else delete the membership (admins
may kick admins), invalidate the target's cache, broadcast,
`200 {"ok":true}`. The target's sessions stay valid (without household).

### PATCH /api/households/members/:id (auth, admin) — role

Order: admin check → self → `400 {"error":"Cannot change your own role"}` →
body (`req.json()`, failure → `{}`; `null` is fine here) `role` must be
exactly `"admin"` or `"member"` → else `400 {"error":"Invalid role"}` → target
membership → `404 {"error":"User not in household"}`. Else update the role,
invalidate the target's cache (rights change immediately in both modes),
broadcast, `200 {"ok":true}`.

---

## DB writes the tests make (beyond backdating allowed by the README)

| Write | Why the API cannot do it |
|---|---|
| `users.password_hash = <literal>` (own user) | prove a hash written by another implementation verifies |
| `users.password_hash = <hash of the sanitised password>, password_hash_raw = 0` (own user) | reproduce an account registered by the Bun backend (legacy hash) |
| `users.totp_last_step` set ahead (own user) | reproduce a step left by a Bun pod, which does not reset it on setup |
| `users.totp_secret = <literal>, totp_enabled = 1` (own user) | prove a ciphertext written by another implementation decrypts |
| `login_log.attempted_at` back-dated for rows with the test's own unique IP and `user_id NULL` | lift a per-IP lock (rows belong only to the test's IP) |
| `households.invite_expires_at` in the past (own household) | API always sets +48 h |
| `invite_links.expires_at` in the past (own link) | API always sets +24 h |
| `household_members.joined_at` − 1 min (own admin) | make the `members` order deterministic (second resolution) |

Redis writes (redis mode only, own session keys): shorten the TTL of
`sess:`/`seen:` with `EXPIRE` (show that hits do not refresh it), `SET` an
entry as another pod would write it, `SET` an unparseable entry, `DEL` an
entry to force a fresh lookup.

The tests also delete their own avatar file from `$UPLOAD_DIR/avatars` to
reach the "file missing on disk" branch.

## Quirks (assert as-is)

1. ~~Register sanitises the password~~ (fixed after the Go port, 2026-12): the password is
   hashed as typed; legacy sanitised hashes still verify (see login).
2. Username is trimmed after the 3-char minimum is checked (`"   ab"` → `"ab"`).
3. Usernames are not unique.
4. ~~2FA setup while enabled turns 2FA off~~ (fixed after the Go port, 2026-12): `409`.
5. ~~No TOTP replay protection~~ (fixed after the Go port, 2026-12): each code (time step) is
   accepted once, across verify, challenge and disable.
6. 2FA disabled between login and challenge → 500.
7. 2FA verify failures are not logged and do not count toward lockout;
   challenge failures do.
8. Refused (locked) login attempts are themselves logged as failures (per
   user and per IP): they keep the lock alive and escalate it.
9. ~~Change-password keeps all sessions~~ (fixed after the Go port, 2026-12): it ends every other
   session (rows and cache); reset-password deletes all of them.
10. Avatar: no content check; extension only from Content-Type; old files kept;
    413 here is JSON with security headers.
11. Avatar 404 is `application/octet-stream` text, malformed avatar id is the
    router's JSON 404.
12. Household name: create sanitises (may store `""`), settings only trims
    (tags kept); > 100 chars in settings is a 400 validation error
    (fixed after the Go port, 2026-12; was a 500).
13. Settings: invalid JSON = `{}`; JSON `null` = 400 validation error
    (fixed after the Go port, 2026-12; was a 500); `archive_days` coercion via `Number()` and
    MySQL rounding.
14. Invite links keep the code from creation time; any member can create one.
15. Last member leaving: no cache invalidation (Redis mode sees a stale
    household for up to 300 s).
16. Deleting the only admin's account while members remain promotes the
    earliest-joined remaining member to admin, so the household is never left
    without one; admins can kick other admins.
17. Create/join report 409 before validating the body.
18. The 2FA challenge success path checks neither lockout nor `is_locked`.
19. ~~A login without a `User-Agent` header answers 500~~ (fixed after the Go port, 2026-12): it
    works normally; the session and `login_log` store `user_agent` NULL.

## Checked by reading, not by tests

- `GET /api/auth/me`, `DELETE /api/auth/2fa`, `DELETE /api/auth/account`,
  `POST /api/auth/password` → `404 {"error":"Not found"}` when the user row is
  gone: unreachable (sessions cascade with the user).
- `GET /api/households/me` `Not found` without Redis and
  `POST /api/households/invite/link` `404 {"error":"Not found"}`: need a
  membership pointing at a missing household (FK prevents it); reachable only
  through the stale Redis cache (tested for `GET /me`).
- Account deletion `500 {"error":"Failed to delete account"}` and avatar
  `500 {"error":"Avatar storage is unavailable on the server"}`: need DB or
  filesystem failures.
- Forgot-password without `CORS_ORIGIN` in production (no mail) and SMTP send
  failure (still 200).
- `SESSION_SECRET` missing or not hex (SHA-256 key derivation): the runner
  always sets the 64-hex value.
- Background cleanup (global contract §2) deletes expired sessions and
  password resets and 30-day-old `login_log` rows every 24 h; it changes no
  response, because every query already filters on expiry.
- Timing equalisation (dummy argon2 hash for unknown login emails, dummy
  SHA-256 for unknown forgot-password emails).
- Login without `User-Agent` is tested with a raw HTTP request (fetch always
  sends the header).

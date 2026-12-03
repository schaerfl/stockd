# Parity suite

Black-box tests that talk HTTP, WebSocket and SMTP to a **running** stockd
backend and inspect its MySQL database. They are the regression suite of the
Go backend in `backend/`, written to define what "1:1" meant while it replaced
the TypeScript/Bun backend. That backend (`src/api`) was deleted after the
cutover; the last commit that contains it is `22b4ab4`. File references to
`src/api/...` in the tests and in [`contract/`](contract/README.md) describe it
as of that commit. The behavior the suite checks is written up in
[`contract/README.md`](contract/README.md) and its area files.

Rules: tests never import backend code, never read server logs and never
depend on in-process state. Only what a client could observe counts.

## Running

```bash
scripts/parity/run.sh go                   # builds backend/ and runs the Go server, with Redis
scripts/parity/run.sh go --no-redis        # without Redis (in-memory fallbacks)
scripts/parity/run.sh go --demo            # DEMO_MODE=true
STOCKD_GO_BIN=/path/to/stockd scripts/parity/run.sh go   # prebuilt Go binary

# extra args after -- go to `bun test`
scripts/parity/run.sh go -- tests/parity/global.test.ts     # one file (only that file)
scripts/parity/run.sh go -- -t "CORS"                         # by test name, whole suite
scripts/parity/run.sh go --no-redis -- --bail                # stop at first failure
```

Without a positional argument the runner calls `bun test tests/parity ARGS`.
With one (a file path or other filter) it calls `bun test ARGS` only, because
bun ORs positional filters and `tests/parity` would select the whole suite
again. Keep filters inside `tests/parity/` (a bare word like `auth` would also
match the unit tests under `src/`). Flags that take a value are recognised in
their space form only for `-t`/`--test-name-pattern`, `--timeout`,
`--rerun-each`, `--max-concurrency`, `--parallel`, `--preload`/`-r`,
`--reporter`, `--reporter-outfile`, `--coverage-dir`, `--coverage-reporter` and
`--seed`. Write any other valued flag as `--flag=value`.

**One run at a time.** Ports 80/443 and the MySQL instance are shared, so
`run.sh` takes an exclusive `flock` on `$PARITY_HOME/run.lock` for the whole
run (setup, server, tests, cleanup). A second run prints
`run.sh: waiting for parity lock` once and blocks until the first one exits,
however that happens. Concurrent runs are therefore safe but serialised.
`env.sh up|down|reset-db` separately lock `$PARITY_HOME/env.lock`. A direct
`env.sh down` or `env.sh reset-db` also waits for `run.lock`, so it never stops
or wipes MySQL/Redis under a running suite. run.sh calls env.sh with
`PARITY_RUN_LOCK_HELD=1`, which skips that wait because run.sh already holds
the lock. Never set it yourself.

`run.sh`:

1. takes the run lock, then refuses to start if anything listens on 80, 443,
   2525 or 2526;
2. `scripts/parity/env.sh up [--no-redis]` (MySQL on 127.0.0.1:33306, Redis on
   :36379) and `env.sh reset-db` (empty database, Redis `FLUSHALL`), so every
   run starts clean and migrations run from scratch;
3. builds `dist/` with `bun run build` if `dist/index.html` is missing;
4. starts the SMTP fake, then the backend from the repo root under `env -i`
   with only the variables below. The Go server reads no `.env` file at all, so
   a developer's environment never leaks in. The optional integrations are set
   explicitly empty (see table);
5. waits up to 60 s for `GET http://127.0.0.1/health` (on failure it prints
   the server log tail and exits 1);
6. runs `bun --no-env-file test tests/parity …`, then always stops the
   backend and SMTP fake, releases the lock and exits with the test exit code.

Logs: `${PARITY_HOME:-/tmp/stockd-parity}/server.log` and `smtp.log`. MySQL and
Redis keep running between runs. Stop them with `scripts/parity/env.sh down`.

Plain `bun test` from the repo root does not need a server: without
`PARITY_BASE_URL` every parity test shows up as *skipped*.

### Backend environment (fixed)

Every setting a test can observe is set to a value that is **not** the code
default (`CONTRACT_ENV` in `run.sh`). A server that ignores a variable and
falls back to its default then fails. Each of these also reaches the tests as
`PARITY_<NAME>`, read through `parity.<field>`:

| Variable | Value | Code default | `parity.` field |
|---|---|---|---|
| `SESSION_MAX_AGE_DAYS` | `29` | 30 | `sessionMaxAgeDays` (cookie `Max-Age` = 2505600) |
| `SESSION_INACTIVITY_DAYS` | `6` | 7 | `sessionInactivityDays` |
| `RATE_LIMIT_RPS` | `150` | 200 | `rateLimitRps` |
| `RATE_LIMIT_BLOCK_SECS` | `300` | 30 | `rateLimitBlockSecs` (long, so `Retry-After` is stable) |
| `LOGIN_MAX_PER_15MIN` / `_PER_HOUR` / `_PER_DAY` | `4` / `9` / `19` | 5 / 10 / 20 | `loginMaxPer15Min` / `loginMaxPerHour` / `loginMaxPerDay` |
| `LOGIN_IP_MAX_PER_15MIN` | `19` | 20 | `loginIpMaxPer15Min` |
| `MAX_BODY_BYTES` | `60000` | 65536 | `maxBodyBytes` |
| `REQUEST_TIMEOUT_MS` | `3000` | 10000 | `requestTimeoutMs` (the 408 test checks both bounds; also well below the server's 10 s idle timeout) |
| `TOTP_ISSUER` | `StockdParity` | Stockd | `totpIssuer` |
| `CORS_ORIGIN` | `https://stockd.parity.test` | '' (production) | `corsOrigin` (also the origin of reset links) |
| `SMTP_FROM` | `Stockd Parity <noreply@parity.test>` | Stockd &lt;noreply@stockd.app&gt; | `smtpFrom` |
| `ADMIN_EMAIL` | `admin@parity.test` | none | `adminEmail` (set as the plan asks; the backend ignores it) |
| `WS_REVALIDATE_MS` | `500` | 60000 | `wsRevalidateMs` (WebSocket re-validation interval, short so the close tests finish quickly) |

The rest of the environment:

| Variable | Value | Why |
|---|---|---|
| `NODE_ENV` | `production` | what is deployed: `Secure` session cookie, generic 500 bodies |
| `SESSION_SECRET` | `0123456789abcdef` × 4 (64 hex chars) | fixed TOTP encryption key |
| `UPLOAD_DIR` | fresh `mktemp -d` under `$PARITY_HOME`, deleted afterwards | tests: `parity.uploadDir` |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` | `127.0.0.1` / `2525` / `false` | the SMTP fake |
| `SMTP_USER`, `SMTP_PASS`, `QUICKWIT_URL`, `TLS_CERT_PATH`, `TLS_KEY_PATH` | empty | no SMTP AUTH, no Quickwit, self-signed TLS |
| `DB_*` | from `env.sh env` | tests: `parity.db` |
| `REDIS_URL` | `redis://127.0.0.1:36379/0` | not set with `--no-redis` |
| `DEMO_MODE` | `true` | with `--demo` only. MySQL is still running and configured, so `/health` reports `db: "connected"` |

Other `parity.*` fields: `baseUrl`, `tlsUrl`, `mode`, `target`, `distDir`,
`smtpApiUrl`, `redisUrl` (from `PARITY_REDIS_URL`: the backend's Redis
`redis://127.0.0.1:36379/0` in `redis` mode, `undefined` with `--no-redis` and
`--demo`). Always use them instead of repeating the numbers. (`REDIS_URL` also
stays exported to the test process whenever Redis is running, for older tests
that read it directly.)

## Writing a test

```ts
// tests/parity/stores.test.ts
import { expect } from 'bun:test';
import {
  DB_MODES, ParityClient, expectHeaders, jsonHeaders, newHouseholdUser,
  parityDescribe, parityTest, uuidV4,
} from './support';

parityDescribe('POST /api/stores', () => {
  parityTest('creates a store', async () => {
    const { client } = await newHouseholdUser();
    const res = await client.post('/api/stores', { name: 'Aldi' });
    expect(res.status).toBe(201);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ id: uuidV4(), name: 'Aldi' });
  });

  parityTest('requires a session', async () => {
    const res = await new ParityClient().post('/api/stores', { name: 'Aldi' });
    expect(res.status).toBe(401);
    expect(res.json).toEqual({ error: 'Unauthorized' });
  });
}, { modes: DB_MODES });
```

(The store body shape above is only an example. Assert what the backend
actually returns.)

### Conventions

- **File naming:** `tests/parity/<area>.test.ts`. Area contracts live in
  `contract/<area-file>.md`. Helpers shared by several files go in
  `support/`.
- **Skip guard:** use `parityDescribe` / `parityTest` from `./support`, never
  bare `describe` / `test`. They skip when no backend is running and when
  the run's mode is not in `{ modes }`.
- **Modes:** `{ modes: DB_MODES }` (= `['redis', 'noredis']`) for anything
  that needs auth or the database; `{ modes: ['demo'] }` for demo-only
  tests; no option for tests that hold in every mode. `inMode('redis')` is a
  boolean for rare in-test branching. Behavior must not differ between
  `redis` and `noredis`: a test that only passes in one of them points to a
  parity bug, not a reason to restrict the mode.
- **One simulated user per test.** Make users with the factories inside the
  test (or a `beforeAll` of a small `describe` that only reads). Never share a
  user's state across tests that change it. All factory emails are unique, so
  tests never see each other's rows or mail.
- **Exact literals.** Assert `status`, the full JSON body (`toEqual`) and the
  full header set (`expectHeaders`). Use format matchers only for values the
  server generates (ids, timestamps, tokens, uptime). Never compute an
  expected value with production logic. Write it out.
- **Rate-limit isolation:** every `ParityClient` sends its own unique
  `X-Forwarded-For` address, so the DDoS guard, the login lockout and the WS
  per-IP cap never carry over between tests. To act as the same client
  from two clients (e.g. HTTP and TLS), pass `{ ip: other.ip }`. Never send
  requests without `X-Forwarded-For` (they would all share `127.0.0.1`,
  which the runner's health probe also uses), and never use hard-coded IPs.
  Get them from `uniqueIp()`.
- **No sleeps** for waiting on effects: poll with a deadline (`waitForMail`,
  `ws.next(timeoutMs)`). Negative checks (`expectNoMail`) need a short window.
  Keep them rare.
- Tests must pass in any order, alone (`-t`), and on two runs in a row.
- Don't weaken an assertion to get green. If the backend does something
  odd, assert the odd thing and list it under "Quirks" in the contract.

## Harness API (`tests/parity/support`, import from `./support`)

### Client (`client.ts`)

- `new ParityClient({ ip?, tls? })`: one simulated browser with a cookie jar
  (`client.cookies: Map`, `client.sessionId`) and a unique client IP
  (`client.ip`). `tls: true` targets the HTTPS listener.
- `client.get(path, opts?)`, `.post(path, json?, opts?)`, `.put`, `.patch`,
  `.delete(path, json?, opts?)`, `.request(method, path, opts?)`.
  Options: `json`, `body` (raw string/bytes/stream/FormData; a stream is sent
  chunked), `headers` (override defaults; `null` removes one, e.g.
  `{ 'X-Forwarded-For': null }`), `cookies: false` (don't send or store),
  `tls`.
- Returns `ParityResponse`: `status`, `headers` (as received), `bytes`, `text`,
  `json` (parsed or `undefined`), `setCookies` (each `Set-Cookie` line).
- Every request sends `X-Forwarded-For: <client.ip>`,
  `Accept-Encoding: gzip, deflate, br`, and the jar's cookies. It never follows
  redirects, never decompresses and skips TLS verification.
- The jar stores every `Set-Cookie` and removes a cookie on `Max-Age<=0`, a
  past `Expires` or an empty value. Path, Domain and Secure are ignored.
- `parseSetCookie(line)` → `{ name, value, attributes }` (lower-case attribute
  names).
- `uniqueIp()`: a fresh 10.x.y.z address.
- `rawHttp(text, { timeoutMs })`: write raw bytes to port 80 and parse one
  response (`{ status, headers (lower-case), body }`). For what `fetch`
  cannot do: un-normalised paths, stalled bodies, upgrade handshakes.

### Headers (`headers.ts`)

- `expectHeaders(res, expected, ignore?)`: the complete header set must
  equal `expected` (lower-case keys), except `STACK_HEADERS` (`date`,
  `content-length`, `connection`, `keep-alive`, `transfer-encoding`),
  `set-cookie` and `ignore`. Extra headers fail.
- `expectRawHeaders(raw.headers, expected, ignore?)`: the same for `rawHttp`.
- `securityHeaders()`: the 9 headers every routed response carries.
- `jsonHeaders(extra?)`: `securityHeaders()` + `content-type: application/json;charset=utf-8` + `extra`.
- `CT`: exact content types (`json`, `text`, `html`, `js`, `css`, `octet`).
- `expectSetCookies(res, [...])`: exact `Set-Cookie` lines (matchers allowed).

### Matchers (`match.ts`)

Use inside `toEqual`: `uuidV4()`, `isoTimestamp()` (`2026-12-02T10:11:12.000Z`),
`hexString(len)`, `matching(regex)`, `anyNumber()`, `anyString()`. Plain
assertions: `expectUuidV4(v)`, `expectIsoTimestamp(v, { from, to })`. Regexes:
`UUID_V4_RE`, `ISO_TIMESTAMP_RE`, `MYSQL_DATETIME_RE`, `HEX_RE(n)`.

### Factories (`factories.ts`), all through the real API

- `newUser(opts?)` → `{ client, user, id, email, username, password }`, registered and logged in.
- `registerUser(opts?)`: registered only (client has no session).
- `login(client, email, password?)`: asserts 200 and a session cookie.
- `newHouseholdUser(opts?)` → `newUser` + `household: { id, name, invite_code }` (admin).
- `newMember(household, opts?)`: a second user who joined via the invite code.
- `joinHousehold(client, inviteCode)`, `createList(client, { name?, emoji? })`.
- `uniqueEmail(prefix?)`, `uniqueUsername(prefix?)`, `PASSWORD`.
  Options for user factories: `email`, `username`, `password`, `client`.

Factories throw on unexpected status with the response body in the message.
That means a broken precondition, not the behavior under test. Put
area-specific factories in your test file, or in a new `support/*.ts` if
several files need them.

### Database (`db.ts`)

`db()` is a lazily created `Bun.SQL` pool. Queries are tagged templates and
parameterised: ``await db()`SELECT * FROM sessions WHERE id = ${client.sessionId}` ``.
`one(query)` returns the first row. `DATETIME` columns come back as `Date`
objects (UTC), `TINYINT(1)` as numbers.

Allowed uses:

- **Read anything** to assert persisted state (row exists or is gone,
  column values, schema).
- **Write only** for setup the API cannot do. Allowed: backdating
  `sessions.expires_at` / `sessions.last_seen_at`,
  `password_resets.expires_at`, `password_resets.used_at`,
  `login_log.attempted_at`, setting `users.is_locked`. Only touch rows of the
  test's own users. Any other write needs a note in the area contract
  explaining why the API cannot do it.
- Never insert or delete rows the API owns, never touch `schema_migrations`,
  never `TRUNCATE`.

Mind the Redis session cache: with Redis on, a session looked up in the last
300 s is served from the cache (`sess:<id>`), so backdating it in MySQL has no
effect until the cache entry expires. Backdate before the session's first
authenticated request, or write the test so it holds in both modes.

### Redis (`redis.ts`)

`redis()` returns a shared `Bun.RedisClient` on `parity.redisUrl`, created on
first use; `closeRedis()` closes it. It only exists in `redis` mode, and
`redis()` throws in any other mode, so put such tests under
`{ modes: ['redis'] }`. Use it to assert the backend's Redis state:

```ts
parityTest('login caches the session', async () => {
  const { client } = await newUser();
  await client.get('/api/auth/me');
  expect(await redis().ttl(`sess:${client.sessionId}`)).toBeGreaterThan(0);
}, { modes: ['redis'] });
```

Same rules as the database: read freely. Write or delete keys only when
the area contract explains why the API cannot set the state up. Keys
the backend uses: `rl:<ip>`, `block:<ip>`, `sess:<id>`, `seen:<id>`,
`wsip:<ip>`.

### Mail (`smtp.ts`, fake in `smtp-fake.ts`)

The SMTP fake runs as its own process (plain SMTP on 2525, no TLS, no AUTH)
and stores every message. `waitForMail(to, { timeoutMs })` →
`{ subject, text, html, headers, envelope: { from, to[] }, raw, seq }`.
`text` and `html` are the decoded `text/plain` and `text/html` parts
(quoted-printable or base64 undone, charset applied) with line endings
normalised to `\n`. The CRLF in front of each MIME boundary is not part of
the content, so a part's text ends exactly where the sender's text ended,
whatever the transfer encoding. `headers` are the unfolded, RFC 2047-decoded
top-level headers (lower-case names). `raw` is the message as received (CRLF).
Also `waitForMails(to, { count })`, `mailsTo(to)`, `expectNoMail(to, windowMs)`.

### TOTP (`totp.ts`)

`await totp(secretBase32, { at?, stepOffset? })`: RFC 6238 code (SHA-1, 6
digits, 30 s). `wrongTotp(secret)` gives a code that is valid in none of the
steps −1/0/+1. `base32Decode`, `hotp`.

### WebSocket (`ws.ts`)

`const ws = await openWs(client, { tls? })` opens `/api/ws` with the client's
cookies and IP. Then `await ws.next(timeoutMs)` (parsed JSON),
`ws.drain(quietMs)`, `ws.close()`, `ws.closed` (close code).
`wsUpgradeRaw(client)` returns the raw HTTP answer to an upgrade request
(101, or a refusal such as 401/429/503 with its body).

// Auth, sessions, login lockout, 2FA, password reset, profile, password
// change, account deletion and avatars.
// Contract: tests/parity/contract/auth-households.md (part A).

import { afterAll, expect } from 'bun:test';
import { createDecipheriv, createHash } from 'node:crypto';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import {
  CT,
  DB_MODES,
  PASSWORD,
  ParityClient,
  createList,
  db,
  expectHeaders,
  expectNoMail,
  expectSetCookies,
  inMode,
  isoTimestamp,
  jsonHeaders,
  login,
  matching,
  newHouseholdUser,
  newMember,
  newUser,
  one,
  parity,
  rawHttp,
  parityDescribe,
  parityTest,
  registerUser,
  securityHeaders,
  totp,
  uniqueEmail,
  uniqueIp,
  uniqueUsername,
  uuidV4,
  UUID_V4_RE,
  waitForMail,
  waitForMails,
  wrongTotp,
  type TestUser,
} from './support';

// ---- fixed values ------------------------------------------------------------

const MAX_AGE = parity.sessionMaxAgeDays * 86400;
const SESSION_COOKIE_RE = new RegExp(
  `^session=([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}); HttpOnly; SameSite=Lax; Secure; Path=/; Max-Age=${MAX_AGE}$`,
);
const CLEAR_COOKIE = 'session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0';
const LOCKED_BODY = { error: 'Too many login attempts. Please try again later.' };
const INVALID_CREDENTIALS = { error: 'Invalid credentials' };
const UNAUTHORIZED = { error: 'Unauthorized' };
const FORGOT_BODY = { ok: true, message: 'If an account exists with that email, a reset link has been sent.' };
const ARGON2_RE = /^\$argon2id\$v=19\$m=65536,t=3,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/;
const TOTP_CIPHER_RE = /^[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/;

/** SESSION_SECRET set by scripts/parity/run.sh (64 hex chars = the AES-256 key). */
const RUNNER_SESSION_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

/**
 * Produced once by the Bun backend's code path (@node-rs/argon2 hash() with
 * ARGON2_OPTIONS { memoryCost: 65536, timeCost: 3, parallelism: 1 }) for the
 * password below. A Go server must verify hashes already stored in MySQL.
 */
const LITERAL_PASSWORD = 'parity-literal-pw-1';
const LITERAL_ARGON2_HASH =
  '$argon2id$v=19$m=65536,t=3,p=1$e2gr53c774d2ZgSXLyAnaQ$03bOr3Hy53T86yCdpYQramWybxRRE48RE5oQkKGLc1s';

/**
 * encryptTotpSecret() output of the Bun backend for the base32 plaintext below
 * with the runner's SESSION_SECRET: hex(iv 12 B) ":" hex(GCM tag 16 B) ":" hex(ciphertext).
 */
const LITERAL_TOTP_PLAIN = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const LITERAL_TOTP_CIPHER =
  'ccabd94cb7744150de79cdbe:448c7360d4e35f3fb456e9e959167197:986f740c940bfd38a1e4cda80a9dd3dda5d489f5ee336aa5f6bcda225298efbc';

// ---- helpers -----------------------------------------------------------------

/** Exact body of a user DTO (register, login, challenge, profile). */
function dto(u: TestUser, over: Record<string, unknown> = {}) {
  return {
    id: u.id,
    username: u.username,
    email: u.email,
    avatar_url: null,
    totp_enabled: false,
    created_at: u.user.created_at,
    ...over,
  };
}

function validation(details: Record<string, string[]>) {
  return { error: 'Validation failed', details };
}

const MISSING = 'Invalid input: expected string, received undefined';

async function sessionRow(id: string | undefined) {
  return one(db()`SELECT user_id, ip_address, user_agent, is_pending_2fa,
    TIMESTAMPDIFF(SECOND, NOW(), expires_at) AS expires_in,
    TIMESTAMPDIFF(SECOND, last_seen_at, NOW()) AS seen_ago
    FROM sessions WHERE id = ${id ?? ''}`);
}

async function expiresAt(id: string | undefined): Promise<Date> {
  return (await one(db()`SELECT expires_at FROM sessions WHERE id = ${id ?? ''}`))!.expires_at;
}

async function userRow(id: string) {
  return one(db()`SELECT * FROM users WHERE id = ${id}`);
}

async function loginLog(userId: string) {
  return (await db()`SELECT ip_address, succeeded, failure_reason, user_agent FROM login_log
    WHERE user_id = ${userId} ORDER BY id`) as any[];
}

/** login_log holds only the factory's successful login: the failure was not logged. */
async function expectOnlyFactoryLogin(u: TestUser) {
  expect((await loginLog(u.id)).map((r) => [r.ip_address, r.succeeded, r.failure_reason])).toEqual([[u.client.ip, 1, null]]);
}

/** Move every login_log row of this user `minutes` into the past. */
async function backdateUserLog(userId: string, minutes: number) {
  await db()`UPDATE login_log SET attempted_at = DATE_SUB(NOW(), INTERVAL ${minutes} MINUTE) WHERE user_id = ${userId}`;
}

async function failLogins(client: ParityClient, email: string, n: number) {
  for (let i = 0; i < n; i++) {
    const res = await client.post('/api/auth/login', { email, password: 'wrong-password-x' });
    expect(res.status).toBe(401);
    expect(res.json).toEqual(INVALID_CREDENTIALS);
  }
}

async function expectLocked(client: ParityClient, email: string, password: string, retryAfter: number) {
  const res = await client.post('/api/auth/login', { email, password });
  expect(res.status).toBe(429);
  expectHeaders(res, jsonHeaders({ 'retry-after': String(retryAfter) }));
  expect(res.json).toEqual(LOCKED_BODY);
  expectSetCookies(res, []);
}

/**
 * POST /2fa/setup + /2fa/verify; returns the base32 secret. Verifies with the
 * PREVIOUS step's code (accepted by the ±1 window), so the current code is
 * still unused afterwards (replay protection claims each step once): callers
 * can use `totp(secret)` once and `totp(secret, { stepOffset: 1 })` once more.
 */
async function enable2fa(client: ParityClient): Promise<string> {
  const setup = await client.post('/api/auth/2fa/setup');
  expect(setup.status).toBe(200);
  const secret = setup.json.secret as string;
  await awayFromStepBoundary(1);
  const verify = await client.post('/api/auth/2fa/verify', { code: await totp(secret, { stepOffset: -1 }) });
  expect(verify.status).toBe(200);
  return secret;
}

/** Login of a 2FA user: 202 with a pending token. */
async function pendingLogin(client: ParityClient, email: string, password = PASSWORD): Promise<string> {
  const res = await client.post('/api/auth/login', { email, password });
  expect(res.status).toBe(202);
  return res.json.tempToken;
}

/**
 * Clock alignment for tests that use neighbouring TOTP steps: if the current
 * 30 s step ends in under `marginSeconds` (default 5), wait for the next one
 * so client and server agree on "the current step". Not a wait for a server
 * effect.
 */
async function awayFromStepBoundary(marginSeconds = 5) {
  const inStep = (Date.now() / 1000) % 30;
  if (inStep > 30 - marginSeconds) await Bun.sleep((30 - inStep) * 1000 + 250);
}

/** users.totp_last_step as a number (null when unset). */
async function totpLastStep(userId: string): Promise<number | null> {
  const v = (await userRow(userId))!.totp_last_step;
  return v === null ? null : Number(v);
}

/** The TOTP step (HOTP counter) of `at` (ms since epoch). */
function totpStep(at: number): number {
  return Math.floor(at / 1000 / 30);
}

function decryptTotp(cipher: string): string {
  const [iv, tag, enc] = cipher.split(':');
  const key = Buffer.from(RUNNER_SESSION_SECRET, 'hex').subarray(0, 32);
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'hex'));
  d.setAuthTag(Buffer.from(tag, 'hex'));
  return Buffer.concat([d.update(Buffer.from(enc, 'hex')), d.final()]).toString('utf8');
}

function sha256Hex(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

function resetText(url: string): string {
  return `You requested a password reset. Click the link below to set a new password:\n\n${url}\n\nThis link expires in 1 hour.\n\nIf you didn't request this, you can safely ignore this email.`;
}

function resetHtml(url: string): string {
  return `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 480px; margin: 0 auto; padding: 32px 24px;">
        <h2 style="color: #14291a; margin-bottom: 16px;">Reset your password</h2>
        <p style="color: #555; line-height: 1.5;">You requested a password reset for your Stockd account. Click the button below to set a new password:</p>
        <a href="${url}" style="display: inline-block; background: #14291a; color: white; padding: 14px 28px; border-radius: 12px; text-decoration: none; font-weight: bold; margin: 20px 0;">Reset Password</a>
        <p style="color: #888; font-size: 14px; line-height: 1.5;">This link expires in 1 hour. If you didn't request this, you can safely ignore this email.</p>
      </div>
    `;
}

/** forgot-password for `email` and return the token from the mail link. */
async function requestReset(email: string, nth = 1): Promise<string> {
  const res = await new ParityClient().post('/api/auth/forgot-password', { email });
  expect(res.status).toBe(200);
  const mails = await waitForMails(email, { count: nth });
  const m = mails[nth - 1].text.match(/reset-password\?token=([0-9a-f-]{36})/);
  if (!m) throw new Error('no reset link in mail');
  return m[1];
}

async function uploadAvatar(client: ParityClient, bytes: Uint8Array, contentType: string | null) {
  return client.request('POST', '/api/auth/avatar', {
    body: bytes,
    headers: contentType === null ? {} : { 'Content-Type': contentType },
  });
}

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

// =============================================================================
// POST /api/auth/register
// =============================================================================

parityDescribe('POST /api/auth/register', () => {
  parityTest('creates the user: 201, user DTO, no cookie, lower-cased email', async () => {
    const client = new ParityClient();
    const username = uniqueUsername();
    const email = uniqueEmail();
    const before = Date.now();
    const res = await client.post('/api/auth/register', { username, email: email.toUpperCase(), password: PASSWORD });
    expect(res.status).toBe(201);
    expectHeaders(res, jsonHeaders());
    expectSetCookies(res, []);
    expect(res.json).toEqual({
      id: uuidV4(),
      username,
      email,
      avatar_url: null,
      totp_enabled: false,
      created_at: isoTimestamp(),
    });
    expect(Date.parse(res.json.created_at)).toBeGreaterThanOrEqual(Math.floor(before / 1000) * 1000 - 2000);
    const row = await userRow(res.json.id);
    expect(row).toMatchObject({ username, email, totp_secret: null, totp_enabled: 0, is_locked: 0, avatar_path: null });
  });

  parityTest('stores an argon2id hash with the fixed parameters (cross-implementation format)', async () => {
    const u = await registerUser();
    const row = await userRow(u.id);
    expect(row!.password_hash).toMatch(ARGON2_RE);
    // Independent implementation (Bun.password) must accept it.
    expect(await Bun.password.verify(PASSWORD, row!.password_hash)).toBe(true);
    expect(await Bun.password.verify('not-the-password', row!.password_hash)).toBe(false);
  });

  parityTest('duplicate email (case-insensitive) is 409', async () => {
    const u = await registerUser();
    const res = await new ParityClient().post('/api/auth/register', {
      username: uniqueUsername(), email: u.email.toUpperCase(), password: PASSWORD,
    });
    expect(res.status).toBe(409);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ error: 'Email already taken' });
  });

  parityTest('duplicate username is allowed', async () => {
    const u = await registerUser();
    const res = await new ParityClient().post('/api/auth/register', { username: u.username, email: uniqueEmail(), password: PASSWORD });
    expect(res.status).toBe(201);
    expect(res.json.username).toBe(u.username);
  });

  parityTest('validation: missing fields', async () => {
    const res = await new ParityClient().post('/api/auth/register', {});
    expect(res.status).toBe(400);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual(validation({ username: [MISSING], email: [MISSING], password: [MISSING] }));
  });

  parityTest('validation: too short / bad email', async () => {
    const res = await new ParityClient().post('/api/auth/register', { username: 'ab', email: 'x', password: 'short' });
    expect(res.status).toBe(400);
    expect(res.json).toEqual(validation({
      username: ['Too small: expected string to have >=3 characters'],
      email: ['Invalid email address'],
      password: ['Too small: expected string to have >=8 characters'],
    }));
  });

  parityTest('validation: too long, bad pattern, wrong types', async () => {
    const res = await new ParityClient().post('/api/auth/register', {
      username: 'a'.repeat(33) + '!', email: 5, password: 'x'.repeat(129),
    });
    expect(res.status).toBe(400);
    expect(res.json).toEqual(validation({
      username: ['Too big: expected string to have <=32 characters', 'Invalid string: must match pattern /^[a-zA-Z0-9_\\- ]+$/'],
      email: ['Invalid input: expected string, received number'],
      password: ['Too big: expected string to have <=128 characters'],
    }));
  });

  parityTest('validation: body that is not an object gives empty details', async () => {
    const res = await new ParityClient().post('/api/auth/register', [1, 2]);
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ error: 'Validation failed', details: {} });
  });

  parityTest('invalid JSON is 400', async () => {
    const res = await new ParityClient().request('POST', '/api/auth/register', { body: '{nope', headers: { 'Content-Type': 'application/json' } });
    expect(res.status).toBe(400);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ error: 'Invalid JSON' });
  });

  parityTest('quirk: username is trimmed after validation (may end up shorter than 3)', async () => {
    const res = await new ParityClient().post('/api/auth/register', { username: '   ab', email: uniqueEmail(), password: PASSWORD });
    expect(res.status).toBe(201);
    expect(res.json.username).toBe('ab');
  });

  parityTest('the password is hashed exactly as typed, never sanitised; the row is flagged password_hash_raw = 1 (fixed after the Go port)', async () => {
    for (const typed of ['  secret<b>-pass</b>-1  ', '<b>x</b>Abc123!!']) {
      const email = uniqueEmail();
      const reg = await new ParityClient().post('/api/auth/register', { username: uniqueUsername(), email, password: typed });
      expect(reg.status).toBe(201);
      expect((await userRow(reg.json.id))!.password_hash_raw).toBe(1);
      const asTyped = await new ParityClient().post('/api/auth/login', { email, password: typed });
      expect(asTyped.status).toBe(200);
      const sanitised = await new ParityClient().post('/api/auth/login', { email, password: typed.replace(/<[^>]*>/g, '').trim() });
      expect(sanitised.status).toBe(401);
      expect(sanitised.json).toEqual(INVALID_CREDENTIALS);
    }
  });

  parityTest('a raw-hash account does not accept variants that sanitise to its password', async () => {
    const u = await registerUser();
    // Three variants: a fourth failure would trip the per-user lockout (LOGIN_MAX_PER_15MIN).
    for (const variant of [`${PASSWORD} `, ` <i>${PASSWORD}`, `${PASSWORD}<b></b>`]) {
      const res = await new ParityClient().post('/api/auth/login', { email: u.email, password: variant });
      expect(res.status).toBe(401);
      expect(res.json).toEqual(INVALID_CREDENTIALS);
    }
    expect((await new ParityClient().post('/api/auth/login', { email: u.email, password: PASSWORD })).status).toBe(200);
  });

  // DB write: gives the test's own user the row an account registered by the
  // Bun backend has (hash of the SANITISED password, password_hash_raw = 0).
  // The API cannot produce it.
  parityTest('legacy account (hash of the sanitised password, flag 0): the typed password logs in, the stored hash is unchanged', async () => {
    const u = await registerUser();
    const typed = '  <i>legacy</i>-Pass-1  ';
    const legacyHash = await Bun.password.hash('legacy-Pass-1', { algorithm: 'argon2id', memoryCost: 65536, timeCost: 3 });
    await db()`UPDATE users SET password_hash = ${legacyHash}, password_hash_raw = 0 WHERE id = ${u.id}`;
    const c = new ParityClient();
    const res = await c.post('/api/auth/login', { email: u.email, password: typed });
    expect(res.status).toBe(200);
    expect(res.json).toEqual(dto(u));
    expectSetCookies(res, [matching(SESSION_COOKIE_RE)]);
    expect((await c.get('/api/auth/me')).status).toBe(200);
    expect((await loginLog(u.id)).at(-1)).toMatchObject({ succeeded: 1, failure_reason: null });
    // The sanitised form still logs in as well (it is what the hash holds).
    expect((await new ParityClient().post('/api/auth/login', { email: u.email, password: 'legacy-Pass-1' })).status).toBe(200);
    // Never rehashed.
    expect(await userRow(u.id)).toMatchObject({ password_hash: legacyHash, password_hash_raw: 0 });
  });

  // DB write: as above.
  parityTest('legacy account: the typed password passes current-password checks; change-password sets the flag', async () => {
    const u = await newUser();
    const typed = '<b>legacy</b>-Pass-2';
    await db()`UPDATE users SET password_hash = ${await Bun.password.hash('legacy-Pass-2', { algorithm: 'argon2id', memoryCost: 65536, timeCost: 3 })}, password_hash_raw = 0 WHERE id = ${u.id}`;
    const res = await u.client.post('/api/auth/password', { current_password: typed, new_password: ' changed-pass-1 ' });
    expect(res.status).toBe(200);
    expect((await userRow(u.id))!.password_hash_raw).toBe(1);
    expect((await new ParityClient().post('/api/auth/login', { email: u.email, password: ' changed-pass-1 ' })).status).toBe(200);
    // Flag 1: no sanitised fallback any more.
    expect((await new ParityClient().post('/api/auth/login', { email: u.email, password: 'changed-pass-1' })).status).toBe(401);
  });

  // DB write: as above.
  parityTest('legacy account: reset-password sets the flag', async () => {
    const u = await newUser();
    await db()`UPDATE users SET password_hash_raw = 0 WHERE id = ${u.id}`;
    const token = await requestReset(u.email);
    expect((await new ParityClient().post('/api/auth/reset-password', { token, new_password: 'brand-new-pass' })).status).toBe(200);
    expect((await userRow(u.id))!.password_hash_raw).toBe(1);
  });
}, { modes: DB_MODES });

// =============================================================================
// POST /api/auth/login, sessions, logout, me
// =============================================================================

parityDescribe('POST /api/auth/login', () => {
  parityTest('success: 200, user DTO, session cookie with every attribute, session row, login_log', async () => {
    const u = await registerUser();
    const res = await u.client.post('/api/auth/login', { email: u.email.toUpperCase(), password: PASSWORD }, {
      headers: { 'User-Agent': 'parity-ua/1.0' },
    });
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual(dto(u));
    expectSetCookies(res, [matching(SESSION_COOKIE_RE)]);
    const sid = res.setCookies[0].match(SESSION_COOKIE_RE)![1];
    expect(u.client.sessionId).toBe(sid);

    const row = await sessionRow(sid);
    expect(row).toMatchObject({ user_id: u.id, ip_address: u.client.ip, user_agent: 'parity-ua/1.0', is_pending_2fa: 0 });
    expect(Number(row!.expires_in)).toBeGreaterThan(MAX_AGE - 60);
    expect(Number(row!.expires_in)).toBeLessThanOrEqual(MAX_AGE);
    expect(Number(row!.seen_ago)).toBeLessThan(60);

    expect(await loginLog(u.id)).toEqual([
      { ip_address: u.client.ip, succeeded: 1, failure_reason: null, user_agent: 'parity-ua/1.0' },
    ]);
  });

  parityTest('user agent is stored truncated to 512 characters', async () => {
    const u = await registerUser();
    const ua = 'U'.repeat(600);
    const res = await u.client.post('/api/auth/login', { email: u.email, password: PASSWORD }, { headers: { 'User-Agent': ua } });
    expect(res.status).toBe(200);
    expect((await sessionRow(u.client.sessionId))!.user_agent).toBe('U'.repeat(512));
    expect((await loginLog(u.id))[0].user_agent).toBe('U'.repeat(512));
  });

  parityTest('login without a User-Agent header: 200, working session, user_agent NULL (fixed after the Go port)', async () => {
    const u = await registerUser();
    const ip = uniqueIp();
    const body = JSON.stringify({ email: u.email, password: PASSWORD });
    // fetch always adds a User-Agent; a raw request carries only what is written here.
    const res = await rawHttp(`POST /api/auth/login HTTP/1.1\r\nHost: localhost\r\nX-Forwarded-For: ${ip}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual(dto(u));
    const sid = res.headers['set-cookie']?.match(SESSION_COOKIE_RE)?.[1];
    expect(sid).toMatch(UUID_V4_RE);
    expect(await sessionRow(sid)).toMatchObject({ user_id: u.id, ip_address: ip, user_agent: null, is_pending_2fa: 0 });
    expect(await loginLog(u.id)).toEqual([{ ip_address: ip, succeeded: 1, failure_reason: null, user_agent: null }]);
    const c = new ParityClient();
    c.cookies.set('session', sid!);
    expect((await c.get('/api/auth/me')).status).toBe(200);
  });

  parityTest('every login creates a new session; older ones stay valid', async () => {
    const u = await newUser();
    const first = u.client.sessionId!;
    const other = new ParityClient();
    await login(other, u.email);
    expect(other.sessionId).not.toBe(first);
    expect((await u.client.get('/api/auth/me')).status).toBe(200);
    expect((await other.get('/api/auth/me')).status).toBe(200);
  });

  parityTest('wrong password: 401 Invalid credentials, logged as wrong_password', async () => {
    const u = await registerUser();
    const res = await u.client.post('/api/auth/login', { email: u.email, password: 'wrong-password' }, { headers: { 'User-Agent': 'ua-x' } });
    expect(res.status).toBe(401);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual(INVALID_CREDENTIALS);
    expectSetCookies(res, []);
    expect(await loginLog(u.id)).toEqual([
      { ip_address: u.client.ip, succeeded: 0, failure_reason: 'wrong_password', user_agent: 'ua-x' },
    ]);
  });

  parityTest('unknown email: 401 Invalid credentials, logged with user_id NULL as not_found', async () => {
    const client = new ParityClient();
    const res = await client.post('/api/auth/login', { email: uniqueEmail('ghost'), password: 'whatever' });
    expect(res.status).toBe(401);
    expect(res.json).toEqual(INVALID_CREDENTIALS);
    const rows = await db()`SELECT user_id, succeeded, failure_reason FROM login_log WHERE ip_address = ${client.ip}`;
    expect(rows).toEqual([{ user_id: null, succeeded: 0, failure_reason: 'not_found' }]);
  });

  parityTest('locked account (users.is_locked): 401 Invalid credentials even with the right password', async () => {
    const u = await registerUser();
    await db()`UPDATE users SET is_locked = 1 WHERE id = ${u.id}`;
    const res = await u.client.post('/api/auth/login', { email: u.email, password: PASSWORD });
    expect(res.status).toBe(401);
    expect(res.json).toEqual(INVALID_CREDENTIALS);
    expectSetCookies(res, []);
    expect((await loginLog(u.id)).map((r) => r.failure_reason)).toEqual(['account_locked']);
  });

  parityTest('validation errors', async () => {
    const c = new ParityClient();
    let res = await c.post('/api/auth/login', {});
    expect(res.status).toBe(400);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual(validation({ email: [MISSING], password: [MISSING] }));
    res = await c.post('/api/auth/login', { email: 'nope', password: '' });
    expect(res.json).toEqual(validation({
      email: ['Invalid email address'],
      password: ['Too small: expected string to have >=1 characters'],
    }));
  });

  parityTest('invalid JSON is 400', async () => {
    const res = await new ParityClient().request('POST', '/api/auth/login', { body: 'x' });
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ error: 'Invalid JSON' });
  });
}, { modes: DB_MODES });

parityDescribe('login lockout', () => {
  parityTest('per user: LOGIN_MAX_PER_15MIN - 1 failures still allow login', async () => {
    const u = await registerUser();
    await failLogins(u.client, u.email, parity.loginMaxPer15Min - 1);
    const res = await u.client.post('/api/auth/login', { email: u.email, password: PASSWORD });
    expect(res.status).toBe(200);
  }, { timeout: 30_000 });

  parityTest('per user, 15 min window: locked after LOGIN_MAX_PER_15MIN failures, from any IP, Retry-After 900; unlocks after 15 min', async () => {
    const u = await registerUser();
    await failLogins(u.client, u.email, parity.loginMaxPer15Min);
    await expectLocked(u.client, u.email, PASSWORD, 900);
    // The lockout is per account: a different client IP is locked too.
    await expectLocked(new ParityClient(), u.email, PASSWORD, 900);
    // Locked attempts are logged as failures themselves.
    const reasons = (await loginLog(u.id)).map((r) => [r.succeeded, r.failure_reason]);
    expect(reasons).toEqual([
      ...Array(parity.loginMaxPer15Min).fill([0, 'wrong_password']),
      [0, 'too_many_attempts'],
      [0, 'too_many_attempts'],
    ]);

    await backdateUserLog(u.id, 16);
    const res = await u.client.post('/api/auth/login', { email: u.email, password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.json).toEqual(dto(u));
  }, { timeout: 30_000 });

  parityTest('per user, hour window: LOGIN_MAX_PER_HOUR failures in an hour → Retry-After 3600; unlocks after an hour', async () => {
    const u = await registerUser();
    const per15 = parity.loginMaxPer15Min;
    let left = parity.loginMaxPerHour;
    while (left > 0) {
      const n = Math.min(per15, left);
      await failLogins(u.client, u.email, n);
      left -= n;
      if (left > 0) await backdateUserLog(u.id, 20);
    }
    await expectLocked(u.client, u.email, PASSWORD, 3600);
    expect((await loginLog(u.id)).at(-1)!.failure_reason).toBe('too_many_attempts');
    await backdateUserLog(u.id, 61);
    expect((await u.client.post('/api/auth/login', { email: u.email, password: PASSWORD })).status).toBe(200);
  }, { timeout: 60_000 });

  parityTest('per user, day window: LOGIN_MAX_PER_DAY failures in 24 h → Retry-After 86400 (suspended); unlocks after 24 h', async () => {
    const u = await registerUser();
    const per15 = parity.loginMaxPer15Min;
    let left = parity.loginMaxPerDay;
    while (left > 0) {
      const n = Math.min(per15, left);
      await failLogins(u.client, u.email, n);
      left -= n;
      await backdateUserLog(u.id, 120);
    }
    await expectLocked(u.client, u.email, PASSWORD, 86400);
    expect((await loginLog(u.id)).at(-1)!.failure_reason).toBe('suspended');
    await backdateUserLog(u.id, 25 * 60);
    expect((await u.client.post('/api/auth/login', { email: u.email, password: PASSWORD })).status).toBe(200);
  }, { timeout: 90_000 });

  parityTest('per IP: LOGIN_IP_MAX_PER_15MIN failures from one IP lock that IP for everyone (Retry-After 1800); other IPs unaffected', async () => {
    const attacker = new ParityClient();
    for (let i = 0; i < parity.loginIpMaxPer15Min; i++) {
      const res = await attacker.post('/api/auth/login', { email: uniqueEmail('ghost'), password: 'x' });
      expect(res.status).toBe(401);
    }
    // Unknown email from the blocked IP: 429 too (the IP check runs first).
    const ghost = await attacker.post('/api/auth/login', { email: uniqueEmail('ghost'), password: 'x' });
    expect(ghost.status).toBe(429);
    expectHeaders(ghost, jsonHeaders({ 'retry-after': '1800' }));
    expect(ghost.json).toEqual(LOCKED_BODY);

    const u = await registerUser();
    await expectLocked(new ParityClient({ ip: attacker.ip }), u.email, PASSWORD, 1800);
    expect((await loginLog(u.id)).map((r) => [r.ip_address, r.succeeded, r.failure_reason])).toEqual([
      [attacker.ip, 0, 'ip_blocked'],
    ]);
    // Another IP logs the same user in.
    expect((await u.client.post('/api/auth/login', { email: u.email, password: PASSWORD })).status).toBe(200);

    // Unlock after 15 minutes (rows of this test's own IP).
    await db()`UPDATE login_log SET attempted_at = DATE_SUB(NOW(), INTERVAL 16 MINUTE) WHERE ip_address = ${attacker.ip}`;
    expect((await new ParityClient({ ip: attacker.ip }).post('/api/auth/login', { email: u.email, password: PASSWORD })).status).toBe(200);
  }, { timeout: 60_000 });

  parityTest('successful logins do not reset the failure count', async () => {
    const u = await registerUser();
    await failLogins(u.client, u.email, parity.loginMaxPer15Min - 1);
    expect((await u.client.post('/api/auth/login', { email: u.email, password: PASSWORD })).status).toBe(200);
    await failLogins(u.client, u.email, 1);
    await expectLocked(u.client, u.email, PASSWORD, 900);
  }, { timeout: 30_000 });

  parityTest('refused attempts count: escalation 900 → 3600 → 86400 without any further wrong password (check order day, hour, 15 min)', async () => {
    const u = await registerUser();
    const { loginMaxPer15Min: m15, loginMaxPerHour: h1, loginMaxPerDay: d1 } = parity;
    await failLogins(u.client, u.email, m15);
    // Failed rows so far = m15. Each refused attempt adds one failed row. A
    // fresh client per attempt keeps the per-IP count (checked first) out of it.
    for (let failed = m15; failed <= d1; failed++) {
      const retryAfter = failed >= d1 ? 86400 : failed >= h1 ? 3600 : 900;
      await expectLocked(new ParityClient(), u.email, PASSWORD, retryAfter);
    }
    const reasons = (await loginLog(u.id)).map((r) => r.failure_reason);
    expect(reasons).toEqual([
      ...Array(m15).fill('wrong_password'),
      ...Array(h1 - m15).fill('too_many_attempts'),
      ...Array(d1 - h1).fill('too_many_attempts'),
      'suspended',
    ]);
  }, { timeout: 30_000 });

  parityTest('per-IP block wins over a per-user lock (Retry-After 1800, ip_blocked)', async () => {
    const u = await registerUser();
    await failLogins(u.client, u.email, parity.loginMaxPer15Min);
    await expectLocked(u.client, u.email, PASSWORD, 900);
    const attacker = new ParityClient();
    for (let i = 0; i < parity.loginIpMaxPer15Min; i++) {
      expect((await attacker.post('/api/auth/login', { email: uniqueEmail('ghost'), password: 'x' })).status).toBe(401);
    }
    await expectLocked(attacker, u.email, PASSWORD, 1800);
    expect((await loginLog(u.id)).at(-1)).toMatchObject({ ip_address: attacker.ip, succeeded: 0, failure_reason: 'ip_blocked' });
  }, { timeout: 60_000 });

  parityTest('refused attempts alone keep the lock: ageing out only the wrong_password rows does not unlock', async () => {
    const u = await registerUser();
    const m15 = parity.loginMaxPer15Min;
    await failLogins(u.client, u.email, m15);
    for (let i = 0; i < m15; i++) await expectLocked(u.client, u.email, PASSWORD, 900);
    await db()`UPDATE login_log SET attempted_at = DATE_SUB(NOW(), INTERVAL 16 MINUTE)
      WHERE user_id = ${u.id} AND failure_reason = 'wrong_password'`;
    await expectLocked(u.client, u.email, PASSWORD, 900);
    // 2 * m15 + 1 failed rows now also exceed the hour limit: age everything out of the hour.
    await backdateUserLog(u.id, 61);
    expect((await u.client.post('/api/auth/login', { email: u.email, password: PASSWORD })).status).toBe(200);
  }, { timeout: 30_000 });

  parityTest('refused attempts count per IP too: the same client is IP-blocked once its failed rows reach LOGIN_IP_MAX_PER_15MIN', async () => {
    const u = await registerUser();
    await failLogins(u.client, u.email, parity.loginMaxPer15Min);
    for (let failed = parity.loginMaxPer15Min; failed < parity.loginIpMaxPer15Min; failed++) {
      const retryAfter = failed >= parity.loginMaxPerDay ? 86400 : failed >= parity.loginMaxPerHour ? 3600 : 900;
      await expectLocked(u.client, u.email, PASSWORD, retryAfter);
    }
    await expectLocked(u.client, u.email, PASSWORD, 1800);
    expect((await loginLog(u.id)).at(-1)!.failure_reason).toBe('ip_blocked');
  }, { timeout: 30_000 });
}, { modes: DB_MODES });

parityDescribe('sessions', () => {
  parityTest('max age: a session past expires_at is rejected', async () => {
    const u = await newUser();
    await db()`UPDATE sessions SET expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE id = ${u.client.sessionId!}`;
    const res = await u.client.get('/api/auth/me');
    expect(res.status).toBe(401);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual(UNAUTHORIZED);
  });

  parityTest('max age: a session just before expires_at is accepted', async () => {
    const u = await newUser();
    await db()`UPDATE sessions SET expires_at = DATE_ADD(NOW(), INTERVAL 1 MINUTE) WHERE id = ${u.client.sessionId!}`;
    const before = await expiresAt(u.client.sessionId);
    const res = await u.client.get('/api/auth/me');
    expect(res.status).toBe(200);
    // Absolute lifetime: no sliding expiry, no cookie refresh.
    expectSetCookies(res, []);
    expect(await expiresAt(u.client.sessionId)).toEqual(before);
  });

  parityTest('inactivity: last_seen_at older than SESSION_INACTIVITY_DAYS is rejected', async () => {
    const u = await newUser();
    const minutes = parity.sessionInactivityDays * 24 * 60 + 1;
    await db()`UPDATE sessions SET last_seen_at = DATE_SUB(NOW(), INTERVAL ${minutes} MINUTE) WHERE id = ${u.client.sessionId!}`;
    const res = await u.client.get('/api/auth/me');
    expect(res.status).toBe(401);
    expect(res.json).toEqual(UNAUTHORIZED);
  });

  parityTest('inactivity: just inside the window is accepted and refreshes last_seen_at', async () => {
    const u = await newUser();
    const minutes = parity.sessionInactivityDays * 24 * 60 - 60;
    await db()`UPDATE sessions SET last_seen_at = DATE_SUB(NOW(), INTERVAL ${minutes} MINUTE) WHERE id = ${u.client.sessionId!}`;
    const before = await expiresAt(u.client.sessionId);
    const res = await u.client.get('/api/auth/me');
    expect(res.status).toBe(200);
    expectSetCookies(res, []);
    expect(Number((await sessionRow(u.client.sessionId))!.seen_ago)).toBeLessThan(60);
    // Activity refreshes last_seen_at only; expires_at stays as set at login.
    expect(await expiresAt(u.client.sessionId)).toEqual(before);
  });

  parityTest('mode-dependent: last_seen_at write is throttled with Redis (900 s), written on every request without', async () => {
    const u = await newUser();
    expect((await u.client.get('/api/auth/me')).status).toBe(200);
    await db()`UPDATE sessions SET last_seen_at = DATE_SUB(NOW(), INTERVAL 60 MINUTE) WHERE id = ${u.client.sessionId!}`;
    expect((await u.client.get('/api/auth/me')).status).toBe(200);
    const seenAgo = Number((await sessionRow(u.client.sessionId))!.seen_ago);
    if (inMode('redis')) expect(seenAgo).toBeGreaterThanOrEqual(3600);
    else expect(seenAgo).toBeLessThan(60);
  });

  parityTest('mode-dependent: with Redis a session used in the last 300 s is served from cache (expiry/lock in MySQL not seen)', async () => {
    const u = await newUser();
    expect((await u.client.get('/api/auth/me')).status).toBe(200);
    await db()`UPDATE sessions SET expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE id = ${u.client.sessionId!}`;
    await db()`UPDATE users SET is_locked = 1 WHERE id = ${u.id}`;
    const res = await u.client.get('/api/auth/me');
    expect(res.status).toBe(inMode('redis') ? 200 : 401);
  });

  parityTest('a locked user (users.is_locked) loses existing sessions', async () => {
    const u = await newUser();
    await db()`UPDATE users SET is_locked = 1 WHERE id = ${u.id}`;
    const res = await u.client.get('/api/auth/me');
    expect(res.status).toBe(401);
    expect(res.json).toEqual(UNAUTHORIZED);
  });

  parityTest('unknown or garbage session cookie is 401', async () => {
    const c = new ParityClient();
    c.cookies.set('session', crypto.randomUUID());
    expect((await c.get('/api/auth/me')).json).toEqual(UNAUTHORIZED);
    c.cookies.set('session', 'garbage');
    const res = await c.get('/api/auth/me');
    expect(res.status).toBe(401);
  });

  parityTest('the cookie is found among other cookies', async () => {
    const u = await newUser();
    const res = await new ParityClient().get('/api/auth/me', {
      headers: { Cookie: `a=1; session=${u.client.sessionId}; b=2` },
    });
    expect(res.status).toBe(200);
  });
}, { modes: DB_MODES });

// ---- Redis session cache (shared by Bun and Go pods during a rolling deploy) ----

let redisClient: Bun.RedisClient | undefined;
/** Raw client on the backend's Redis (run.sh exports REDIS_URL in redis mode; the README documents :36379/0). */
function redis(): Bun.RedisClient {
  redisClient ??= new Bun.RedisClient(process.env.REDIS_URL || 'redis://127.0.0.1:36379/0');
  return redisClient;
}

/** Exact bytes of the cached session user (JSON.stringify key order). */
function cachedUser(u: TestUser, household_id: string | null = null, household_role: string | null = null, totp_enabled = false) {
  return JSON.stringify({ id: u.id, username: u.username, email: u.email, totp_enabled, household_id, household_role });
}

async function cacheKeys(sid: string | undefined) {
  return {
    sess: await redis().get(`sess:${sid}`),
    seen: await redis().get(`seen:${sid}`),
  };
}

parityDescribe('Redis session cache keys', () => {
  afterAll(() => redisClient?.close());

  parityTest('login writes no cache key; the first authenticated request writes sess:<id> (exact JSON, TTL 300) and seen:<id> ("1", TTL 900)', async () => {
    const u = await newUser();
    const sid = u.client.sessionId!;
    expect(await cacheKeys(sid)).toEqual({ sess: null, seen: null });
    expect((await u.client.get('/api/auth/me')).status).toBe(200);
    expect(await cacheKeys(sid)).toEqual({ sess: cachedUser(u), seen: '1' });
    const sessTtl = await redis().ttl(`sess:${sid}`);
    const seenTtl = await redis().ttl(`seen:${sid}`);
    expect(sessTtl).toBeGreaterThanOrEqual(295);
    expect(sessTtl).toBeLessThanOrEqual(300);
    expect(seenTtl).toBeGreaterThanOrEqual(895);
    expect(seenTtl).toBeLessThanOrEqual(900);
  });

  parityTest('cached value carries household id, role and totp_enabled', async () => {
    const admin = await newHouseholdUser();
    const m = await newMember(admin.household);
    await enable2fa(m.client); // its auth requests cache the member's session (2FA flag read at lookup time)
    expect((await admin.client.get('/api/auth/me')).status).toBe(200);
    expect(await redis().get(`sess:${admin.client.sessionId}`)).toBe(cachedUser(admin, admin.household.id, 'admin'));
    expect(await redis().get(`sess:${m.client.sessionId}`)).toBe(cachedUser(m, admin.household.id, 'member', false));
    // A new lookup after invalidation sees totp_enabled = 1.
    await redis().del(`sess:${m.client.sessionId}`);
    expect((await m.client.get('/api/auth/me')).status).toBe(200);
    expect(await redis().get(`sess:${m.client.sessionId}`)).toBe(cachedUser(m, admin.household.id, 'member', true));
  });

  // Redis write: shortens the TTL of the test's own session key.
  parityTest('cache hits refresh neither TTL', async () => {
    const u = await newUser();
    const sid = u.client.sessionId!;
    expect((await u.client.get('/api/auth/me')).status).toBe(200);
    await redis().expire(`sess:${sid}`, 100);
    await redis().expire(`seen:${sid}`, 100);
    expect((await u.client.get('/api/auth/me')).status).toBe(200);
    expect(await redis().ttl(`sess:${sid}`)).toBeLessThanOrEqual(100);
    expect(await redis().ttl(`seen:${sid}`)).toBeLessThanOrEqual(100);
  });

  // Redis write: an entry as another implementation would write it.
  parityTest('an entry written by another pod is trusted as-is (household fields come from the cache)', async () => {
    const u = await newUser();
    const sid = u.client.sessionId!;
    const fakeHousehold = crypto.randomUUID();
    await redis().set(`sess:${sid}`, cachedUser(u, fakeHousehold, 'member'));
    await redis().expire(`sess:${sid}`, 300);
    const res = await u.client.get('/api/auth/me');
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ...dto(u), household_id: fakeHousehold, household_role: 'member' });
  });

  // Redis write: corrupt entry for the test's own session.
  parityTest('an unparseable entry falls back to MySQL and is overwritten', async () => {
    const u = await newUser();
    const sid = u.client.sessionId!;
    await redis().set(`sess:${sid}`, '{not json');
    await redis().expire(`sess:${sid}`, 300);
    const res = await u.client.get('/api/auth/me');
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ...dto(u), household_id: null, household_role: null });
    expect(await redis().get(`sess:${sid}`)).toBe(cachedUser(u));
  });

  parityTest('logout deletes sess:/seen: of that session only', async () => {
    const u = await newUser();
    const other = new ParityClient();
    await login(other, u.email);
    expect((await u.client.get('/api/auth/me')).status).toBe(200);
    expect((await other.get('/api/auth/me')).status).toBe(200);
    const sid = u.client.sessionId!;
    expect((await u.client.post('/api/auth/logout')).status).toBe(200);
    expect(await cacheKeys(sid)).toEqual({ sess: null, seen: null });
    expect(await cacheKeys(other.sessionId)).toEqual({ sess: cachedUser(u), seen: '1' });
  });

  parityTest('change-password drops the cache entries of the other sessions and keeps the caller\'s (fixed after the Go port)', async () => {
    const u = await newUser();
    const other = new ParityClient();
    await login(other, u.email);
    expect((await other.get('/api/auth/me')).status).toBe(200);
    // An entry left behind by a session row that is already gone goes too.
    const ghost = crypto.randomUUID();
    await redis().set(`sess:${ghost}`, cachedUser(u));
    const stranger = await newUser();
    expect((await stranger.client.get('/api/auth/me')).status).toBe(200);
    expect((await u.client.post('/api/auth/password', { current_password: PASSWORD, new_password: 'changed-pass-1' })).status).toBe(200);
    expect(await cacheKeys(u.client.sessionId)).toEqual({ sess: cachedUser(u), seen: '1' });
    expect(await cacheKeys(other.sessionId)).toEqual({ sess: null, seen: null });
    expect(await redis().get(`sess:${ghost}`)).toBeNull();
    expect(await cacheKeys(stranger.client.sessionId)).toEqual({ sess: cachedUser(stranger), seen: '1' });
    expect((await other.get('/api/auth/me')).status).toBe(401);
    expect((await u.client.get('/api/auth/me')).status).toBe(200);
  });

  parityTest('reset-password and account deletion drop every cached session of the user', async () => {
    const u = await newUser();
    const other = new ParityClient();
    await login(other, u.email);
    expect((await u.client.get('/api/auth/me')).status).toBe(200);
    expect((await other.get('/api/auth/me')).status).toBe(200);
    const token = await requestReset(u.email);
    expect((await new ParityClient().post('/api/auth/reset-password', { token, new_password: 'brand-new-pass' })).status).toBe(200);
    expect(await cacheKeys(u.client.sessionId)).toEqual({ sess: null, seen: null });
    expect(await cacheKeys(other.sessionId)).toEqual({ sess: null, seen: null });

    const v = await newUser();
    const vOther = new ParityClient();
    await login(vOther, v.email);
    expect((await vOther.get('/api/auth/me')).status).toBe(200);
    expect((await v.client.delete('/api/auth/account', { password: PASSWORD })).status).toBe(200);
    expect(await cacheKeys(v.client.sessionId)).toEqual({ sess: null, seen: null });
    expect(await cacheKeys(vOther.sessionId)).toEqual({ sess: null, seen: null });
  });

  parityTest('household create, join, kick and role change drop the affected user\'s entries only', async () => {
    const admin = await newHouseholdUser();
    // create (factory) already dropped the admin's entry; this request re-caches it.
    expect((await admin.client.get('/api/auth/me')).status).toBe(200);
    const adminCache = { sess: cachedUser(admin, admin.household.id, 'admin'), seen: '1' };

    const u = await newUser();
    expect((await u.client.get('/api/auth/me')).status).toBe(200);
    expect((await u.client.post('/api/households/join', { invite_code: admin.household.invite_code })).status).toBe(200);
    expect(await redis().get(`sess:${u.client.sessionId}`)).toBeNull();
    expect(await cacheKeys(admin.client.sessionId)).toEqual(adminCache);

    expect((await u.client.get('/api/auth/me')).status).toBe(200);
    expect((await admin.client.patch(`/api/households/members/${u.id}`, { role: 'admin' })).status).toBe(200);
    expect(await cacheKeys(u.client.sessionId)).toEqual({ sess: null, seen: null });
    expect(await cacheKeys(admin.client.sessionId)).toEqual(adminCache);

    expect((await u.client.get('/api/auth/me')).status).toBe(200);
    expect(await redis().get(`sess:${u.client.sessionId}`)).toBe(cachedUser(u, admin.household.id, 'admin'));
    expect((await admin.client.delete(`/api/households/members/${u.id}`)).status).toBe(200);
    expect(await cacheKeys(u.client.sessionId)).toEqual({ sess: null, seen: null });
    expect(await cacheKeys(admin.client.sessionId)).toEqual(adminCache);
  });
}, { modes: ['redis'] });

parityDescribe('POST /api/auth/logout', () => {
  parityTest('deletes the session and clears the cookie', async () => {
    const u = await newUser();
    const sid = u.client.sessionId!;
    expect((await u.client.get('/api/auth/me')).status).toBe(200); // cached with Redis
    const res = await u.client.post('/api/auth/logout');
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ ok: true });
    expectSetCookies(res, [CLEAR_COOKIE]);
    expect(await sessionRow(sid)).toBeUndefined();
    const again = new ParityClient();
    again.cookies.set('session', sid);
    expect((await again.get('/api/auth/me')).status).toBe(401);
  });

  parityTest('only the current session ends', async () => {
    const u = await newUser();
    const other = new ParityClient();
    await login(other, u.email);
    expect((await u.client.post('/api/auth/logout')).status).toBe(200);
    expect((await other.get('/api/auth/me')).status).toBe(200);
  });

  parityTest('requires a session', async () => {
    const res = await new ParityClient().post('/api/auth/logout');
    expect(res.status).toBe(401);
    expect(res.json).toEqual(UNAUTHORIZED);
    expectSetCookies(res, []);
  });
}, { modes: DB_MODES });

parityDescribe('GET /api/auth/me', () => {
  parityTest('without a household', async () => {
    const u = await newUser();
    const res = await u.client.get('/api/auth/me');
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ ...dto(u), household_id: null, household_role: null });
    expectSetCookies(res, []);
    // A second (cache-hit with Redis) request does not set a cookie either.
    expectSetCookies(await u.client.get('/api/auth/me'), []);
  });

  parityTest('with a household: admin and member', async () => {
    const admin = await newHouseholdUser();
    const member = await newMember(admin.household);
    const a = await admin.client.get('/api/auth/me');
    expect(a.json).toEqual({
      ...dto(admin), household_id: admin.household.id, household_role: 'admin',
    });
    expectSetCookies(a, []);
    const m = await member.client.get('/api/auth/me');
    expect(m.json).toEqual({
      ...dto(member), household_id: admin.household.id, household_role: 'member',
    });
    expectSetCookies(m, []);
  });

  parityTest('requires a session', async () => {
    const res = await new ParityClient().get('/api/auth/me');
    expect(res.status).toBe(401);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual(UNAUTHORIZED);
    expectSetCookies(res, []);
  });
}, { modes: DB_MODES });

// =============================================================================
// 2FA
// =============================================================================

parityDescribe('POST /api/auth/2fa/setup', () => {
  parityTest('returns otpauth URI and base32 secret; stores the encrypted secret, 2FA still off', async () => {
    const u = await newUser();
    const res = await u.client.post('/api/auth/2fa/setup');
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    const secret = res.json.secret;
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    const issuer = encodeURIComponent(parity.totpIssuer);
    expect(res.json).toEqual({
      uri: `otpauth://totp/${issuer}:${encodeURIComponent(u.email)}?issuer=${issuer}&secret=${secret}&algorithm=SHA1&digits=6&period=30`,
      secret,
    });
    const row = await userRow(u.id);
    expect(row!.totp_enabled).toBe(0);
    expect(row!.totp_secret).toMatch(TOTP_CIPHER_RE);
    // AES-256-GCM, key = first 32 bytes of hex SESSION_SECRET, plaintext = base32 secret.
    expect(decryptTotp(row!.totp_secret)).toBe(secret);
    expect(row!.totp_secret.length).toBe(24 + 1 + 32 + 1 + 64);
    expect((await u.client.get('/api/auth/me')).json.totp_enabled).toBe(false);
  });

  parityTest('label percent-encodes the email', async () => {
    const email = `a.b+${crypto.randomUUID().slice(0, 8)}@parity.test`;
    const u = await newUser({ email });
    const res = await u.client.post('/api/auth/2fa/setup');
    expect(res.json.uri).toStartWith(`otpauth://totp/${parity.totpIssuer}:${email.replace('+', '%2B').replace('@', '%40')}?`);
  });

  parityTest('a second setup replaces the secret', async () => {
    const u = await newUser();
    const first = (await u.client.post('/api/auth/2fa/setup')).json.secret;
    const second = (await u.client.post('/api/auth/2fa/setup')).json.secret;
    expect(second).not.toBe(first);
    expect(decryptTotp((await userRow(u.id))!.totp_secret)).toBe(second);
  });

  parityTest('setup while 2FA is enabled: 409, nothing changes (fixed after the Go port)', async () => {
    const u = await newUser();
    await enable2fa(u.client);
    const before = await userRow(u.id);
    expect(before!.totp_enabled).toBe(1);
    const res = await u.client.post('/api/auth/2fa/setup');
    expect(res.status).toBe(409);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ error: '2FA is already enabled' });
    const after = await userRow(u.id);
    expect(after!.totp_enabled).toBe(1);
    expect(after!.totp_secret).toBe(before!.totp_secret);
    expect(after!.totp_last_step).toEqual(before!.totp_last_step);
    expect((await new ParityClient().post('/api/auth/login', { email: u.email, password: PASSWORD })).status).toBe(202);
  });

  parityTest('setup resets the replay step; disabling 2FA clears it', async () => {
    const u = await newUser();
    const secret = await enable2fa(u.client);
    expect(await totpLastStep(u.id)).not.toBeNull();
    expect((await u.client.delete('/api/auth/2fa', { password: PASSWORD, code: await totp(secret) })).status).toBe(200);
    expect(await totpLastStep(u.id)).toBeNull();
    // DB write: a step left from before (e.g. set by a Bun pod that does not reset it) is cleared by setup.
    await db()`UPDATE users SET totp_last_step = ${totpStep(Date.now()) + 5} WHERE id = ${u.id}`;
    const second = (await u.client.post('/api/auth/2fa/setup')).json.secret;
    expect(await totpLastStep(u.id)).toBeNull();
    expect((await u.client.post('/api/auth/2fa/verify', { code: await totp(second) })).status).toBe(200);
  }, { timeout: 15_000 });

  parityTest('requires a session', async () => {
    const res = await new ParityClient().post('/api/auth/2fa/setup');
    expect(res.status).toBe(401);
    expect(res.json).toEqual(UNAUTHORIZED);
  });
}, { modes: DB_MODES });

parityDescribe('POST /api/auth/2fa/verify', () => {
  parityTest('valid code enables 2FA', async () => {
    const u = await newUser();
    const secret = (await u.client.post('/api/auth/2fa/setup')).json.secret;
    const res = await u.client.post('/api/auth/2fa/verify', { code: await totp(secret) });
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ ok: true, totp_enabled: true });
    expect((await userRow(u.id))!.totp_enabled).toBe(1);
    expect((await u.client.get('/api/auth/me')).json.totp_enabled).toBe(true);
  });

  parityTest('replay protection: a code is accepted once; then only codes of a later step (fixed after the Go port)', async () => {
    const u = await newUser();
    await awayFromStepBoundary();
    const secret = (await u.client.post('/api/auth/2fa/setup')).json.secret;
    expect(await totpLastStep(u.id)).toBeNull();
    const now = Date.now();
    const code = await totp(secret, { at: now });
    expect((await u.client.post('/api/auth/2fa/verify', { code })).status).toBe(200);
    expect(await totpLastStep(u.id)).toBe(totpStep(now));
    const again = await u.client.post('/api/auth/2fa/verify', { code });
    expect(again.status).toBe(400);
    expect(again.json).toEqual({ error: 'Invalid code' });
    // An older step inside the window is refused too; the next step is fine once.
    const prev = await totp(secret, { at: now, stepOffset: -1 });
    if (prev !== code) expect((await u.client.post('/api/auth/2fa/verify', { code: prev })).status).toBe(400);
    const next = await totp(secret, { at: now, stepOffset: 1 });
    expect((await u.client.post('/api/auth/2fa/verify', { code: next })).status).toBe(200);
    expect(await totpLastStep(u.id)).toBe(totpStep(now) + 1);
    expect((await u.client.post('/api/auth/2fa/verify', { code: next })).status).toBe(400);
  }, { timeout: 15_000 });

  parityTest('window is ±1 step: previous and next code accepted, ±2 rejected', async () => {
    const u = await newUser();
    const secret = (await u.client.post('/api/auth/2fa/setup')).json.secret;
    await awayFromStepBoundary();
    const now = Date.now();
    const at = async (stepOffset: number) =>
      (await u.client.post('/api/auth/2fa/verify', { code: await totp(secret, { at: now, stepOffset }) })).status;
    const valid = new Set([await totp(secret, { at: now, stepOffset: -1 }), await totp(secret, { at: now }), await totp(secret, { at: now, stepOffset: 1 })]);
    if (!valid.has(await totp(secret, { at: now, stepOffset: -2 }))) expect(await at(-2)).toBe(400);
    if (!valid.has(await totp(secret, { at: now, stepOffset: 2 }))) expect(await at(2)).toBe(400);
    expect((await userRow(u.id))!.totp_enabled).toBe(0);
    expect(await at(-1)).toBe(200);
    expect(await at(1)).toBe(200);
  }, { timeout: 15_000 });

  parityTest('wrong code: 400 Invalid code', async () => {
    const u = await newUser();
    const secret = (await u.client.post('/api/auth/2fa/setup')).json.secret;
    const res = await u.client.post('/api/auth/2fa/verify', { code: await wrongTotp(secret) });
    expect(res.status).toBe(400);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ error: 'Invalid code' });
    expect((await userRow(u.id))!.totp_enabled).toBe(0);
    await expectOnlyFactoryLogin(u);
  });

  parityTest('codes of a replaced secret are rejected', async () => {
    const u = await newUser();
    const first = (await u.client.post('/api/auth/2fa/setup')).json.secret;
    const second = (await u.client.post('/api/auth/2fa/setup')).json.secret;
    const code = await totp(first);
    if (code === (await totp(second)) || code === (await totp(second, { stepOffset: -1 })) || code === (await totp(second, { stepOffset: 1 }))) return;
    expect((await u.client.post('/api/auth/2fa/verify', { code })).json).toEqual({ error: 'Invalid code' });
  });

  parityTest('not set up: 400 2FA not set up', async () => {
    const u = await newUser();
    const res = await u.client.post('/api/auth/2fa/verify', { code: '123456' });
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ error: '2FA not set up' });
  });

  parityTest('validation', async () => {
    const u = await newUser();
    let res = await u.client.post('/api/auth/2fa/verify', {});
    expect(res.status).toBe(400);
    expect(res.json).toEqual(validation({ code: [MISSING] }));
    res = await u.client.post('/api/auth/2fa/verify', { code: '12345' });
    expect(res.json).toEqual(validation({ code: ['Too small: expected string to have exactly 6 characters'] }));
    res = await u.client.post('/api/auth/2fa/verify', { code: '1234567' });
    expect(res.json).toEqual(validation({ code: ['Too big: expected string to have exactly 6 characters'] }));
    res = await u.client.post('/api/auth/2fa/verify', { code: 'abcdef' });
    expect(res.json).toEqual(validation({ code: ['Invalid string: must match pattern /^\\d+$/'] }));
    res = await u.client.post('/api/auth/2fa/verify', { code: 123456 });
    expect(res.json).toEqual(validation({ code: ['Invalid input: expected string, received number'] }));
  });

  parityTest('requires a session', async () => {
    const res = await new ParityClient().post('/api/auth/2fa/verify', { code: '123456' });
    expect(res.status).toBe(401);
    expect(res.json).toEqual(UNAUTHORIZED);
  });
}, { modes: DB_MODES });

parityDescribe('2FA login: POST /api/auth/login (202) + POST /api/auth/2fa/challenge', () => {
  parityTest('login of a 2FA user: 202 pending token, no cookie, pending session row (5 min)', async () => {
    const u = await newUser();
    await enable2fa(u.client);
    const c = new ParityClient();
    const res = await c.post('/api/auth/login', { email: u.email, password: PASSWORD });
    expect(res.status).toBe(202);
    expectHeaders(res, jsonHeaders());
    expectSetCookies(res, []);
    expect(res.json).toEqual({ requires2fa: true, tempToken: uuidV4() });
    const row = await sessionRow(res.json.tempToken);
    expect(row).toMatchObject({ user_id: u.id, ip_address: c.ip, is_pending_2fa: 1 });
    expect(Number(row!.expires_in)).toBeGreaterThan(300 - 60);
    expect(Number(row!.expires_in)).toBeLessThanOrEqual(300);
    expect((await loginLog(u.id)).at(-1)).toMatchObject({ succeeded: 1, failure_reason: null });
  });

  parityTest('a pending session is not a session', async () => {
    const u = await newUser();
    await enable2fa(u.client);
    const c = new ParityClient();
    const token = await pendingLogin(c, u.email);
    c.cookies.set('session', token);
    const res = await c.get('/api/auth/me');
    expect(res.status).toBe(401);
    expect(res.json).toEqual(UNAUTHORIZED);
  });

  parityTest('challenge success: 200 user DTO, cookie carries the temp token, session promoted to full lifetime', async () => {
    const u = await newUser();
    const secret = await enable2fa(u.client);
    const token = await pendingLogin(new ParityClient(), u.email);
    // Any client may answer the challenge; the token travels in the body.
    const c = new ParityClient();
    const res = await c.post('/api/auth/2fa/challenge', { tempToken: token, code: await totp(secret) });
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual(dto(u, { totp_enabled: true }));
    expectSetCookies(res, [
      `session=${token}; HttpOnly; SameSite=Lax; Secure; Path=/; Max-Age=${MAX_AGE}`,
    ]);
    const row = await sessionRow(token);
    expect(row!.is_pending_2fa).toBe(0);
    expect(Number(row!.expires_in)).toBeGreaterThan(MAX_AGE - 60);
    expect(Number(row!.expires_in)).toBeLessThanOrEqual(MAX_AGE);
    expect((await c.get('/api/auth/me')).json).toEqual({ ...dto(u, { totp_enabled: true }), household_id: null, household_role: null });

    // The token is single-use: no longer pending.
    const again = await new ParityClient().post('/api/auth/2fa/challenge', { tempToken: token, code: await totp(secret) });
    expect(again.status).toBe(401);
    expect(again.json).toEqual({ error: 'Invalid or expired 2FA session' });
  });

  parityTest('the code just used to verify is refused by the challenge like a wrong code (fixed after the Go port)', async () => {
    const u = await newUser();
    await awayFromStepBoundary();
    const secret = (await u.client.post('/api/auth/2fa/setup')).json.secret;
    const now = Date.now();
    const code = await totp(secret, { at: now });
    expect((await u.client.post('/api/auth/2fa/verify', { code })).status).toBe(200);
    const token = await pendingLogin(new ParityClient(), u.email);
    const c = new ParityClient();
    const res = await c.post('/api/auth/2fa/challenge', { tempToken: token, code });
    expect(res.status).toBe(401);
    expect(res.json).toEqual({ error: 'Invalid 2FA code' });
    expectSetCookies(res, []);
    expect((await loginLog(u.id)).at(-1)).toMatchObject({ ip_address: c.ip, succeeded: 0, failure_reason: '2fa_failed' });
    // The token stays usable with a fresh code; that code is then spent as well.
    const next = await totp(secret, { at: now, stepOffset: 1 });
    expect((await c.post('/api/auth/2fa/challenge', { tempToken: token, code: next })).status).toBe(200);
    const token2 = await pendingLogin(new ParityClient(), u.email);
    expect((await new ParityClient().post('/api/auth/2fa/challenge', { tempToken: token2, code: next })).status).toBe(401);
  }, { timeout: 15_000 });

  parityTest('wrong code: 401 Invalid 2FA code, logged as 2fa_failed, token stays usable', async () => {
    const u = await newUser();
    const secret = await enable2fa(u.client);
    const loginClient = new ParityClient();
    const token = await pendingLogin(loginClient, u.email);
    // The challenge comes from another IP: the failure is logged with the challenge's IP.
    const c = new ParityClient();
    const res = await c.post('/api/auth/2fa/challenge', { tempToken: token, code: await wrongTotp(secret) }, { headers: { 'User-Agent': 'ua-2fa' } });
    expect(res.status).toBe(401);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ error: 'Invalid 2FA code' });
    expectSetCookies(res, []);
    expect((await loginLog(u.id)).at(-1)).toEqual({ ip_address: c.ip, succeeded: 0, failure_reason: '2fa_failed', user_agent: 'ua-2fa' });
    expect((await c.post('/api/auth/2fa/challenge', { tempToken: token, code: await totp(secret) })).status).toBe(200);
    // The promoted session keeps the login request's IP; success adds no login_log row.
    expect((await sessionRow(token))!.ip_address).toBe(loginClient.ip);
    expect((await loginLog(u.id)).map((r) => r.failure_reason)).toEqual([null, null, '2fa_failed']);
  });

  parityTest('challenge success skips the lockout check: a user locked after the login still completes 2FA', async () => {
    const u = await newUser();
    const secret = await enable2fa(u.client);
    const token = await pendingLogin(new ParityClient(), u.email);
    const other = new ParityClient();
    await failLogins(other, u.email, parity.loginMaxPer15Min);
    await expectLocked(other, u.email, PASSWORD, 900);
    const c = new ParityClient();
    const res = await c.post('/api/auth/2fa/challenge', { tempToken: token, code: await totp(secret) });
    expect(res.status).toBe(200);
    expect(res.json).toEqual(dto(u, { totp_enabled: true }));
    expect((await c.get('/api/auth/me')).status).toBe(200);
  }, { timeout: 30_000 });

  parityTest('challenge success ignores users.is_locked; the promoted session is then refused', async () => {
    const u = await newUser();
    const secret = await enable2fa(u.client);
    const token = await pendingLogin(new ParityClient(), u.email);
    await db()`UPDATE users SET is_locked = 1 WHERE id = ${u.id}`;
    const c = new ParityClient();
    const res = await c.post('/api/auth/2fa/challenge', { tempToken: token, code: await totp(secret) });
    expect(res.status).toBe(200);
    expectSetCookies(res, [`session=${token}; HttpOnly; SameSite=Lax; Secure; Path=/; Max-Age=${MAX_AGE}`]);
    expect((await sessionRow(token))!.is_pending_2fa).toBe(0);
    const me = await c.get('/api/auth/me');
    expect(me.status).toBe(401);
    expect(me.json).toEqual(UNAUTHORIZED);
  });

  parityTest('failed codes count toward the lockout: the locking failure deletes the pending session (429)', async () => {
    const u = await newUser();
    const secret = await enable2fa(u.client);
    const c = new ParityClient();
    const token = await pendingLogin(c, u.email);
    const wrong = await wrongTotp(secret);
    for (let i = 0; i < parity.loginMaxPer15Min - 1; i++) {
      const res = await c.post('/api/auth/2fa/challenge', { tempToken: token, code: wrong });
      expect(res.status).toBe(401);
      expect(res.json).toEqual({ error: 'Invalid 2FA code' });
    }
    const res = await c.post('/api/auth/2fa/challenge', { tempToken: token, code: wrong });
    expect(res.status).toBe(429);
    expectHeaders(res, jsonHeaders({ 'retry-after': '900' }));
    expect(res.json).toEqual(LOCKED_BODY);
    expect(await sessionRow(token)).toBeUndefined();
    const after = await c.post('/api/auth/2fa/challenge', { tempToken: token, code: await totp(secret) });
    expect(after.status).toBe(401);
    expect(after.json).toEqual({ error: 'Invalid or expired 2FA session' });
    // The account is now locked for password logins as well.
    await expectLocked(new ParityClient(), u.email, PASSWORD, 900);
  }, { timeout: 30_000 });

  parityTest('expired pending session: 401 Invalid or expired 2FA session', async () => {
    const u = await newUser();
    const secret = await enable2fa(u.client);
    const token = await pendingLogin(new ParityClient(), u.email);
    await db()`UPDATE sessions SET expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE id = ${token}`;
    const res = await new ParityClient().post('/api/auth/2fa/challenge', { tempToken: token, code: await totp(secret) });
    expect(res.status).toBe(401);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ error: 'Invalid or expired 2FA session' });
  });

  parityTest('unknown token or a full (non-pending) session id: 401', async () => {
    const u = await newUser();
    for (const tempToken of [crypto.randomUUID(), u.client.sessionId!]) {
      const res = await new ParityClient().post('/api/auth/2fa/challenge', { tempToken, code: '123456' });
      expect(res.status).toBe(401);
      expect(res.json).toEqual({ error: 'Invalid or expired 2FA session' });
    }
  });

  parityTest('validation', async () => {
    const c = new ParityClient();
    let res = await c.post('/api/auth/2fa/challenge', {});
    expect(res.status).toBe(400);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual(validation({ tempToken: [MISSING], code: [MISSING] }));
    res = await c.post('/api/auth/2fa/challenge', { tempToken: 'x', code: '12345' });
    expect(res.json).toEqual(validation({
      tempToken: ['Invalid GUID'],
      code: ['Too small: expected string to have exactly 6 characters'],
    }));
    res = await c.post('/api/auth/2fa/challenge', { tempToken: '00000000-0000-0000-0000-000000000000', code: '12345a' });
    expect(res.json).toEqual(validation({ code: ['Invalid string: must match pattern /^\\d+$/'] }));
  });

  parityTest('quirk: 2FA disabled between login and challenge → 500', async () => {
    const u = await newUser();
    const secret = await enable2fa(u.client);
    const token = await pendingLogin(new ParityClient(), u.email);
    expect((await u.client.delete('/api/auth/2fa', { password: PASSWORD, code: await totp(secret) })).status).toBe(200);
    const res = await new ParityClient().post('/api/auth/2fa/challenge', { tempToken: token, code: await totp(secret) });
    expect(res.status).toBe(500);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ error: 'Internal server error' });
  });
}, { modes: DB_MODES });

parityDescribe('DELETE /api/auth/2fa', () => {
  parityTest('password + code disable 2FA and clear the secret', async () => {
    const u = await newUser();
    const secret = await enable2fa(u.client);
    const res = await u.client.delete('/api/auth/2fa', { password: PASSWORD, code: await totp(secret) });
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ ok: true, totp_enabled: false });
    const row = await userRow(u.id);
    expect(row).toMatchObject({ totp_enabled: 0, totp_secret: null });
    expect((await new ParityClient().post('/api/auth/login', { email: u.email, password: PASSWORD })).status).toBe(200);
  });

  parityTest('2FA not enabled: 400 (checked before the password); also after setup without verify', async () => {
    const u = await newUser();
    let res = await u.client.delete('/api/auth/2fa', { password: 'wrong', code: '123456' });
    expect(res.status).toBe(400);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ error: '2FA is not enabled' });
    await u.client.post('/api/auth/2fa/setup');
    res = await u.client.delete('/api/auth/2fa', { password: PASSWORD, code: '123456' });
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ error: '2FA is not enabled' });
  });

  parityTest('wrong password: 401 Invalid password (checked before the code)', async () => {
    const u = await newUser();
    const secret = await enable2fa(u.client);
    const res = await u.client.delete('/api/auth/2fa', { password: 'wrong-password', code: await wrongTotp(secret) });
    expect(res.status).toBe(401);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ error: 'Invalid password' });
    expect((await userRow(u.id))!.totp_enabled).toBe(1);
    await expectOnlyFactoryLogin(u);
  });

  parityTest('wrong code: 401 Invalid 2FA code', async () => {
    const u = await newUser();
    const secret = await enable2fa(u.client);
    const res = await u.client.delete('/api/auth/2fa', { password: PASSWORD, code: await wrongTotp(secret) });
    expect(res.status).toBe(401);
    expect(res.json).toEqual({ error: 'Invalid 2FA code' });
    expect((await userRow(u.id))!.totp_enabled).toBe(1);
    await expectOnlyFactoryLogin(u);
  });

  parityTest('a code already used (here by the challenge) is refused: 401 Invalid 2FA code (fixed after the Go port)', async () => {
    const u = await newUser();
    const secret = await enable2fa(u.client);
    const c = new ParityClient();
    const token = await pendingLogin(c, u.email);
    const code = await totp(secret);
    expect((await c.post('/api/auth/2fa/challenge', { tempToken: token, code })).status).toBe(200);
    const res = await c.delete('/api/auth/2fa', { password: PASSWORD, code });
    expect(res.status).toBe(401);
    expect(res.json).toEqual({ error: 'Invalid 2FA code' });
    expect((await userRow(u.id))!.totp_enabled).toBe(1);
  });

  parityTest('validation', async () => {
    const u = await newUser();
    const res = await u.client.delete('/api/auth/2fa', {});
    expect(res.status).toBe(400);
    expect(res.json).toEqual(validation({ password: [MISSING], code: [MISSING] }));
    const res2 = await u.client.delete('/api/auth/2fa', { password: '', code: '1' });
    expect(res2.json).toEqual(validation({
      password: ['Too small: expected string to have >=1 characters'],
      code: ['Too small: expected string to have exactly 6 characters'],
    }));
  });

  parityTest('requires a session', async () => {
    const res = await new ParityClient().delete('/api/auth/2fa', { password: 'x', code: '123456' });
    expect(res.status).toBe(401);
    expect(res.json).toEqual(UNAUTHORIZED);
  });
}, { modes: DB_MODES });

// =============================================================================
// Stored-format compatibility (literals produced by the Bun backend)
// =============================================================================

parityDescribe('stored formats written by another implementation', () => {
  // DB write: replaces the hash of the test's own user. The API cannot store a
  // chosen hash; this is the only way to prove existing hashes still verify.
  parityTest('a fixed argon2id hash literal verifies on login', async () => {
    const u = await registerUser();
    await db()`UPDATE users SET password_hash = ${LITERAL_ARGON2_HASH} WHERE id = ${u.id}`;
    const ok = await u.client.post('/api/auth/login', { email: u.email, password: LITERAL_PASSWORD });
    expect(ok.status).toBe(200);
    expect(ok.json).toEqual(dto(u));
    const bad = await new ParityClient().post('/api/auth/login', { email: u.email, password: PASSWORD });
    expect(bad.status).toBe(401);
  });

  // DB write: replaces totp_secret/totp_enabled of the test's own user with a
  // ciphertext produced by the Bun backend (see LITERAL_TOTP_CIPHER).
  parityTest('a fixed encrypted TOTP secret literal decrypts with SESSION_SECRET and passes the challenge', async () => {
    expect(decryptTotp(LITERAL_TOTP_CIPHER)).toBe(LITERAL_TOTP_PLAIN);
    const u = await registerUser();
    await db()`UPDATE users SET totp_secret = ${LITERAL_TOTP_CIPHER}, totp_enabled = 1 WHERE id = ${u.id}`;
    const c = new ParityClient();
    const token = await pendingLogin(c, u.email);
    const res = await c.post('/api/auth/2fa/challenge', { tempToken: token, code: await totp(LITERAL_TOTP_PLAIN) });
    expect(res.status).toBe(200);
    expect(res.json).toEqual(dto(u, { totp_enabled: true }));
  });

  parityTest('password_hash written by change-password has the same argon2id format', async () => {
    const u = await newUser();
    expect((await u.client.post('/api/auth/password', { current_password: PASSWORD, new_password: 'changed-pass-1' })).status).toBe(200);
    const hash = (await userRow(u.id))!.password_hash;
    expect(hash).toMatch(ARGON2_RE);
    expect(await Bun.password.verify('changed-pass-1', hash)).toBe(true);
  });
}, { modes: DB_MODES });

// =============================================================================
// Password reset
// =============================================================================

parityDescribe('POST /api/auth/forgot-password', () => {
  parityTest('known email: generic 200, reset mail with link, token stored as SHA-256 hex (1 h)', async () => {
    const u = await registerUser();
    const res = await new ParityClient().post('/api/auth/forgot-password', { email: u.email.toUpperCase() });
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual(FORGOT_BODY);

    const mail = await waitForMail(u.email);
    const m = mail.text.match(/^[\s\S]*\n\n(https:\/\/\S+)\n\n[\s\S]*$/);
    expect(m).not.toBeNull();
    const url = m![1];
    expect(url).toMatch(new RegExp(`^${parity.corsOrigin.replace(/[.]/g, '\\.')}/reset-password\\?token=[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`));
    const token = url.split('token=')[1];
    expect(mail.envelope).toEqual({ from: 'noreply@parity.test', to: [u.email] });
    expect(mail.headers.from).toBe(parity.smtpFrom);
    expect(mail.headers.to).toBe(u.email);
    expect(mail.subject).toBe('Reset your Stockd password');
    expect(mail.text).toBe(resetText(url));
    expect(mail.html).toBe(resetHtml(url));

    const rows = await db()`SELECT token_hash, used_at, TIMESTAMPDIFF(SECOND, NOW(), expires_at) AS expires_in
      FROM password_resets WHERE user_id = ${u.id}`;
    expect(rows.length).toBe(1);
    expect(rows[0].token_hash).toBe(sha256Hex(token));
    expect(rows[0].used_at).toBeNull();
    expect(Number(rows[0].expires_in)).toBeGreaterThan(3600 - 60);
    expect(Number(rows[0].expires_in)).toBeLessThanOrEqual(3600);
  });

  parityTest('unknown email: same 200 body, no mail', async () => {
    const email = uniqueEmail('nobody');
    const res = await new ParityClient().post('/api/auth/forgot-password', { email });
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual(FORGOT_BODY);
    await expectNoMail(email, 700);
  });

  parityTest('a new request invalidates the previous unused token', async () => {
    const u = await registerUser();
    const first = await requestReset(u.email, 1);
    const second = await requestReset(u.email, 2);
    expect(second).not.toBe(first);
    const old = await new ParityClient().post('/api/auth/reset-password', { token: first, new_password: 'new-password-1' });
    expect(old.status).toBe(400);
    expect(old.json).toEqual({ error: 'Invalid or expired reset link' });
    const rows = await db()`SELECT token_hash, used_at FROM password_resets WHERE user_id = ${u.id} ORDER BY created_at, (used_at IS NULL)`;
    const byHash = Object.fromEntries((rows as any[]).map((r) => [r.token_hash, r.used_at]));
    expect(byHash[sha256Hex(first)]).not.toBeNull();
    expect(byHash[sha256Hex(second)]).toBeNull();
    expect((await new ParityClient().post('/api/auth/reset-password', { token: second, new_password: 'new-password-1' })).status).toBe(200);
  });

  parityTest('validation', async () => {
    const res = await new ParityClient().post('/api/auth/forgot-password', { email: 'nope' });
    expect(res.status).toBe(400);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual(validation({ email: ['Invalid email address'] }));
    const res2 = await new ParityClient().post('/api/auth/forgot-password', {});
    expect(res2.json).toEqual(validation({ email: [MISSING] }));
  });
}, { modes: DB_MODES });

parityDescribe('POST /api/auth/reset-password', () => {
  parityTest('sets the new password, marks the token used, ends every session', async () => {
    const u = await newUser();
    expect((await u.client.get('/api/auth/me')).status).toBe(200); // cached with Redis
    const token = await requestReset(u.email);
    const res = await new ParityClient().post('/api/auth/reset-password', { token, new_password: 'brand-new-pass' });
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ ok: true });
    expectSetCookies(res, []);

    expect((await u.client.get('/api/auth/me')).status).toBe(401);
    expect(Number((await one(db()`SELECT COUNT(*) AS n FROM sessions WHERE user_id = ${u.id}`))!.n)).toBe(0);
    const row = await one(db()`SELECT used_at FROM password_resets WHERE token_hash = ${sha256Hex(token)}`);
    expect(row!.used_at).toBeInstanceOf(Date);

    expect((await new ParityClient().post('/api/auth/login', { email: u.email, password: PASSWORD })).status).toBe(401);
    expect((await new ParityClient().post('/api/auth/login', { email: u.email, password: 'brand-new-pass' })).status).toBe(200);

    const reuse = await new ParityClient().post('/api/auth/reset-password', { token, new_password: 'another-pass-1' });
    expect(reuse.status).toBe(400);
    expect(reuse.json).toEqual({ error: 'Invalid or expired reset link' });
  });

  parityTest('expired token: 400', async () => {
    const u = await registerUser();
    const token = await requestReset(u.email);
    await db()`UPDATE password_resets SET expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE user_id = ${u.id}`;
    const res = await new ParityClient().post('/api/auth/reset-password', { token, new_password: 'brand-new-pass' });
    expect(res.status).toBe(400);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ error: 'Invalid or expired reset link' });
  });

  parityTest('used token (used_at set): 400', async () => {
    const u = await registerUser();
    const token = await requestReset(u.email);
    await db()`UPDATE password_resets SET used_at = NOW() WHERE user_id = ${u.id}`;
    const res = await new ParityClient().post('/api/auth/reset-password', { token, new_password: 'brand-new-pass' });
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ error: 'Invalid or expired reset link' });
  });

  parityTest('unknown token: 400', async () => {
    const res = await new ParityClient().post('/api/auth/reset-password', { token: crypto.randomUUID(), new_password: 'brand-new-pass' });
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ error: 'Invalid or expired reset link' });
  });

  parityTest('validation', async () => {
    const c = new ParityClient();
    let res = await c.post('/api/auth/reset-password', {});
    expect(res.status).toBe(400);
    expect(res.json).toEqual(validation({ token: [MISSING], new_password: [MISSING] }));
    res = await c.post('/api/auth/reset-password', { token: 'x', new_password: 'short' });
    expect(res.json).toEqual(validation({
      token: ['Invalid GUID'],
      new_password: ['Too small: expected string to have >=8 characters'],
    }));
    res = await c.post('/api/auth/reset-password', { token: crypto.randomUUID(), new_password: 'x'.repeat(129) });
    expect(res.json).toEqual(validation({ new_password: ['Too big: expected string to have <=128 characters'] }));
  });
}, { modes: DB_MODES });

// =============================================================================
// Profile, password, account
// =============================================================================

parityDescribe('PATCH /api/auth/profile', () => {
  parityTest('updates username and email (lower-cased, sanitised); returns the user DTO', async () => {
    const u = await newUser();
    const username = uniqueUsername('new');
    const email = uniqueEmail('changed');
    const res = await u.client.patch('/api/auth/profile', { username: `  ${username} `, email: email.toUpperCase() });
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual(dto(u, { username, email }));
    expect(await userRow(u.id)).toMatchObject({ username, email });
    expect((await new ParityClient().post('/api/auth/login', { email, password: PASSWORD })).status).toBe(200);
  });

  parityTest('empty body changes nothing and returns the DTO', async () => {
    const u = await newUser();
    const res = await u.client.patch('/api/auth/profile', {});
    expect(res.status).toBe(200);
    expect(res.json).toEqual(dto(u));
  });

  parityTest('own email again is not a conflict', async () => {
    const u = await newUser();
    const res = await u.client.patch('/api/auth/profile', { email: u.email });
    expect(res.status).toBe(200);
    expect(res.json).toEqual(dto(u));
  });

  parityTest('email of another user: 409', async () => {
    const u = await newUser();
    const other = await registerUser();
    const res = await u.client.patch('/api/auth/profile', { email: other.email.toUpperCase(), username: uniqueUsername() });
    expect(res.status).toBe(409);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ error: 'Email already taken' });
    // Nothing was written (the email check runs before the username update).
    expect(await userRow(u.id)).toMatchObject({ username: u.username, email: u.email });
  });

  parityTest('quirk: a username that sanitises to empty is silently ignored', async () => {
    const u = await newUser();
    const res = await u.client.patch('/api/auth/profile', { username: '   ' });
    expect(res.status).toBe(200);
    expect(res.json).toEqual(dto(u));
  });

  parityTest('validation', async () => {
    const u = await newUser();
    const res = await u.client.patch('/api/auth/profile', { username: 'a!', email: 'bad' });
    expect(res.status).toBe(400);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual(validation({
      username: ['Too small: expected string to have >=3 characters', 'Invalid string: must match pattern /^[a-zA-Z0-9_\\- ]+$/'],
      email: ['Invalid email address'],
    }));
    const bad = await u.client.request('PATCH', '/api/auth/profile', { body: '' });
    expect(bad.status).toBe(400);
    expect(bad.json).toEqual({ error: 'Invalid JSON' });
  });

  parityTest('requires a session', async () => {
    const res = await new ParityClient().patch('/api/auth/profile', {});
    expect(res.status).toBe(401);
    expect(res.json).toEqual(UNAUTHORIZED);
  });
}, { modes: DB_MODES });

parityDescribe('POST /api/auth/password', () => {
  parityTest('changes the password; every other session ends, the current one stays (fixed after the Go port)', async () => {
    const u = await newUser();
    const other = new ParityClient();
    await login(other, u.email);
    expect((await other.get('/api/auth/me')).status).toBe(200); // cached with Redis
    const res = await u.client.post('/api/auth/password', { current_password: PASSWORD, new_password: 'changed-pass-1' });
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ ok: true });
    expectSetCookies(res, []);
    expect((await other.get('/api/auth/me')).status).toBe(401);
    expect((await db()`SELECT id FROM sessions WHERE user_id = ${u.id}`).map((r: any) => r.id)).toEqual([u.client.sessionId]);
    expect((await u.client.get('/api/auth/me')).status).toBe(200);
    expect((await new ParityClient().post('/api/auth/login', { email: u.email, password: PASSWORD })).status).toBe(401);
    expect((await new ParityClient().post('/api/auth/login', { email: u.email, password: 'changed-pass-1' })).status).toBe(200);
  });

  parityTest('sign_out_other_sessions: false keeps the other sessions; true behaves like the default', async () => {
    const u = await newUser();
    const other = new ParityClient();
    await login(other, u.email);
    expect((await other.get('/api/auth/me')).status).toBe(200);
    let res = await u.client.post('/api/auth/password', { current_password: PASSWORD, new_password: 'changed-pass-1', sign_out_other_sessions: false });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true });
    expect((await other.get('/api/auth/me')).status).toBe(200);
    expect((await db()`SELECT id FROM sessions WHERE user_id = ${u.id}`).length).toBe(2);
    res = await u.client.post('/api/auth/password', { current_password: 'changed-pass-1', new_password: 'changed-pass-2', sign_out_other_sessions: true });
    expect(res.status).toBe(200);
    expect((await other.get('/api/auth/me')).status).toBe(401);
    expect((await db()`SELECT id FROM sessions WHERE user_id = ${u.id}`).map((r: any) => r.id)).toEqual([u.client.sessionId]);
  });

  parityTest('sign_out_other_sessions must be a boolean', async () => {
    const u = await newUser();
    const res = await u.client.post('/api/auth/password', { current_password: PASSWORD, new_password: 'changed-pass-1', sign_out_other_sessions: 'no' });
    expect(res.status).toBe(400);
    expect(Object.keys(res.json.details)).toEqual(['sign_out_other_sessions']);
    expect((await new ParityClient().post('/api/auth/login', { email: u.email, password: PASSWORD })).status).toBe(200);
  });

  parityTest('quirk: the new password is not sanitised (unlike register)', async () => {
    const u = await newUser();
    expect((await u.client.post('/api/auth/password', { current_password: PASSWORD, new_password: '  <i>spaced</i>  ' })).status).toBe(200);
    expect((await new ParityClient().post('/api/auth/login', { email: u.email, password: '  <i>spaced</i>  ' })).status).toBe(200);
  });

  parityTest('wrong current password: 401', async () => {
    const u = await newUser();
    const res = await u.client.post('/api/auth/password', { current_password: 'wrong-one', new_password: 'changed-pass-1' });
    expect(res.status).toBe(401);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ error: 'Current password is incorrect' });
    await expectOnlyFactoryLogin(u);
  });

  parityTest('validation', async () => {
    const u = await newUser();
    let res = await u.client.post('/api/auth/password', {});
    expect(res.status).toBe(400);
    expect(res.json).toEqual(validation({ current_password: [MISSING], new_password: [MISSING] }));
    res = await u.client.post('/api/auth/password', { current_password: '', new_password: 'short' });
    expect(res.json).toEqual(validation({
      current_password: ['Too small: expected string to have >=1 characters'],
      new_password: ['Too small: expected string to have >=8 characters'],
    }));
  });

  parityTest('requires a session', async () => {
    const res = await new ParityClient().post('/api/auth/password', { current_password: 'x', new_password: 'changed-pass-1' });
    expect(res.status).toBe(401);
    expect(res.json).toEqual(UNAUTHORIZED);
  });
}, { modes: DB_MODES });

parityDescribe('DELETE /api/auth/account', () => {
  parityTest('user without household: deleted with all sessions; cookie cleared; login_log kept with user_id NULL', async () => {
    const u = await newUser();
    const other = new ParityClient();
    await login(other, u.email);
    expect((await other.get('/api/auth/me')).status).toBe(200); // cached with Redis
    await requestReset(u.email);
    const res = await u.client.delete('/api/auth/account', { password: PASSWORD });
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ ok: true });
    expectSetCookies(res, [CLEAR_COOKIE]);

    expect(await userRow(u.id)).toBeUndefined();
    expect(Number((await one(db()`SELECT COUNT(*) AS n FROM sessions WHERE user_id = ${u.id}`))!.n)).toBe(0);
    expect(Number((await one(db()`SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ${u.id}`))!.n)).toBe(0);
    expect((await other.get('/api/auth/me')).status).toBe(401);
    expect(Number((await one(db()`SELECT COUNT(*) AS n FROM login_log WHERE ip_address = ${u.client.ip} AND user_id IS NULL AND succeeded = 1`))!.n)).toBe(1);
    expect((await new ParityClient().post('/api/auth/login', { email: u.email, password: PASSWORD })).status).toBe(401);
  });

  parityTest('sole member: the household and its data are deleted', async () => {
    const u = await newHouseholdUser();
    const list = await createList(u.client);
    expect((await u.client.post('/api/households/invite/link')).status).toBe(201);
    const res = await u.client.delete('/api/auth/account', { password: PASSWORD });
    expect(res.status).toBe(200);
    expect(await one(db()`SELECT id FROM households WHERE id = ${u.household.id}`)).toBeUndefined();
    expect(await one(db()`SELECT id FROM lists WHERE id = ${list.id}`)).toBeUndefined();
    expect(await one(db()`SELECT id FROM invite_links WHERE household_id = ${u.household.id}`)).toBeUndefined();
  });

  parityTest('with other members: household stays, created_by of rows becomes NULL, and a surviving member is promoted to admin', async () => {
    const admin = await newHouseholdUser();
    const member = await newMember(admin.household);
    const list = await createList(admin.client);
    const res = await admin.client.delete('/api/auth/account', { password: PASSWORD });
    expect(res.status).toBe(200);
    expect(await one(db()`SELECT created_by FROM households WHERE id = ${admin.household.id}`)).toEqual({ created_by: null });
    expect(await one(db()`SELECT created_by FROM lists WHERE id = ${list.id}`)).toEqual({ created_by: null });
    // Deleting the only admin's account must never leave the household without
    // one: the earliest-joined surviving member is promoted to admin.
    const hh = await member.client.get('/api/households/me');
    expect(hh.status).toBe(200);
    expect(hh.json.members).toEqual([{ id: member.id, username: member.username, role: 'admin', joined_at: isoTimestamp() }]);
    // The promoted member can now use an admin-only route.
    expect((await member.client.post('/api/households/invite/rotate')).status).toBe(200);
  });

  parityTest('with other members, another admin already present: no extra promotion', async () => {
    const admin = await newHouseholdUser();
    const second = await newMember(admin.household);
    expect((await admin.client.patch(`/api/households/members/${second.id}`, { role: 'admin' })).status).toBe(200);
    const member = await newMember(admin.household);
    expect((await admin.client.delete('/api/auth/account', { password: PASSWORD })).status).toBe(200);
    const hh = await second.client.get('/api/households/me');
    // second stays admin (it already was); the plain member is not promoted.
    const roleById: Record<string, string> = Object.fromEntries(hh.json.members.map((m: any) => [m.id, m.role]));
    expect(roleById).toEqual({ [second.id]: 'admin', [member.id]: 'member' });
  });

  parityTest('wrong password: 401, nothing deleted', async () => {
    const u = await newUser();
    const res = await u.client.delete('/api/auth/account', { password: 'wrong-password' });
    expect(res.status).toBe(401);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ error: 'Invalid password' });
    expectSetCookies(res, []);
    expect(await userRow(u.id)).toBeDefined();
    await expectOnlyFactoryLogin(u);
  });

  parityTest('validation', async () => {
    const u = await newUser();
    const res = await u.client.delete('/api/auth/account', {});
    expect(res.status).toBe(400);
    expect(res.json).toEqual(validation({ password: [MISSING] }));
    const res2 = await u.client.delete('/api/auth/account', { password: '' });
    expect(res2.json).toEqual(validation({ password: ['Too small: expected string to have >=1 characters'] }));
  });

  parityTest('requires a session', async () => {
    const res = await new ParityClient().delete('/api/auth/account', { password: 'x' });
    expect(res.status).toBe(401);
    expect(res.json).toEqual(UNAUTHORIZED);
  });
}, { modes: DB_MODES });

// =============================================================================
// Avatars
// =============================================================================

parityDescribe('POST /api/auth/avatar + GET /api/avatars/:id', () => {
  parityTest('png upload: stored as <UPLOAD_DIR>/avatars/<id>.png, served with image/png', async () => {
    const u = await newUser();
    const res = await uploadAvatar(u.client, PNG_BYTES, 'image/png');
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ avatar_url: `/api/avatars/${u.id}` });
    expect((await userRow(u.id))!.avatar_path).toBe(`${u.id}.png`);
    if (parity.uploadDir) {
      expect(new Uint8Array(readFileSync(`${parity.uploadDir}/avatars/${u.id}.png`))).toEqual(PNG_BYTES);
    }
    expect((await u.client.get('/api/auth/me')).json.avatar_url).toBe(`/api/avatars/${u.id}`);

    // Any authenticated user may fetch any avatar.
    const viewer = await newUser();
    const img = await viewer.client.get(`/api/avatars/${u.id}`);
    expect(img.status).toBe(200);
    expectHeaders(img, { ...securityHeaders(), 'content-type': 'image/png', 'cache-control': 'public, max-age=3600' });
    expect(img.bytes).toEqual(PNG_BYTES);
  });

  parityTest('extension from Content-Type: webp → .webp, anything else (jpeg, gif, svg) → .jpg', async () => {
    const u = await newUser();
    const cases: [string, string, string][] = [
      ['image/webp', 'webp', 'image/webp'],
      ['image/jpeg', 'jpg', 'image/jpeg'],
      ['image/gif', 'jpg', 'image/jpeg'],
      ['image/svg+xml', 'jpg', 'image/jpeg'],
      ['image/png; charset=binary', 'png', 'image/png'],
    ];
    for (const [ct, ext, served] of cases) {
      const res = await uploadAvatar(u.client, PNG_BYTES, ct);
      expect(res.status).toBe(200);
      expect((await userRow(u.id))!.avatar_path).toBe(`${u.id}.${ext}`);
      const img = await u.client.get(`/api/avatars/${u.id}`);
      expect(img.status).toBe(200);
      expect(img.headers.get('content-type')).toBe(served);
    }
  });

  parityTest('quirk: no magic-byte check; the previous file is not removed', async () => {
    const u = await newUser();
    const text = new TextEncoder().encode('definitely not an image');
    expect((await uploadAvatar(u.client, text, 'image/png')).status).toBe(200);
    expect((await u.client.get(`/api/avatars/${u.id}`)).bytes).toEqual(text);
    expect((await uploadAvatar(u.client, PNG_BYTES, 'image/webp')).status).toBe(200);
    if (parity.uploadDir) {
      expect(existsSync(`${parity.uploadDir}/avatars/${u.id}.png`)).toBe(true);
      expect(existsSync(`${parity.uploadDir}/avatars/${u.id}.webp`)).toBe(true);
    }
  });

  parityTest('size limit: exactly 5 MiB accepted, one byte more is 413 JSON (body cap does not apply)', async () => {
    const u = await newUser();
    const max = 5 * 1024 * 1024;
    const ok = await uploadAvatar(u.client, new Uint8Array(max), 'image/jpeg');
    expect(ok.status).toBe(200);
    const big = await uploadAvatar(u.client, new Uint8Array(max + 1), 'image/png');
    expect(big.status).toBe(413);
    expectHeaders(big, jsonHeaders());
    expect(big.json).toEqual({ error: 'Image too large (max 5MB)' });
    expect((await userRow(u.id))!.avatar_path).toBe(`${u.id}.jpg`);
  }, { timeout: 30_000 });

  parityTest('non-image Content-Type (or none): 400 Must be an image', async () => {
    const u = await newUser();
    for (const ct of ['application/octet-stream', 'text/plain', null]) {
      const res = await uploadAvatar(u.client, PNG_BYTES, ct);
      expect(res.status).toBe(400);
      expectHeaders(res, jsonHeaders());
      expect(res.json).toEqual({ error: 'Must be an image' });
    }
    expect((await userRow(u.id))!.avatar_path).toBeNull();
  });

  parityTest('upload requires a session', async () => {
    const res = await uploadAvatar(new ParityClient(), PNG_BYTES, 'image/png');
    expect(res.status).toBe(401);
    expect(res.json).toEqual(UNAUTHORIZED);
  });

  parityTest('GET: no avatar, unknown user, or file missing on disk → 404 plain Not found (octet-stream)', async () => {
    const u = await newUser();
    const expect404 = async (id: string) => {
      const res = await u.client.get(`/api/avatars/${id}`);
      expect(res.status).toBe(404);
      expectHeaders(res, { ...securityHeaders(), 'content-type': CT.octet });
      expect(res.text).toBe('Not found');
    };
    await expect404(u.id);
    await expect404(crypto.randomUUID());
    if (parity.uploadDir) {
      expect((await uploadAvatar(u.client, PNG_BYTES, 'image/png')).status).toBe(200);
      // Filesystem write: removes the test's own avatar file to reach the
      // "row says avatar, file is gone" branch.
      unlinkSync(`${parity.uploadDir}/avatars/${u.id}.png`);
      await expect404(u.id);
    }
  });

  parityTest('GET: malformed id falls through to the router 404 JSON; no session → 401', async () => {
    const u = await newUser();
    const res = await u.client.get(`/api/avatars/${u.id.toUpperCase()}`);
    expect(res.status).toBe(404);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ error: 'Not found' });
    const anon = await new ParityClient().get(`/api/avatars/${u.id}`);
    expect(anon.status).toBe(401);
    expect(anon.json).toEqual(UNAUTHORIZED);
  });
}, { modes: DB_MODES });

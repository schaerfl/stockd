// Households: create, join, read, invite codes and links, leave, settings,
// member kick and role changes.
// Contract: tests/parity/contract/auth-households.md (part B).

import { expect } from 'bun:test';
import {
  DB_MODES,
  ParityClient,
  createList,
  db,
  expectHeaders,
  inMode,
  isoTimestamp,
  jsonHeaders,
  matching,
  newHouseholdUser,
  newMember,
  newUser,
  one,
  openWs,
  parityDescribe,
  parityTest,
  uuidV4,
  type HouseholdUser,
  type TestUser,
} from './support';

const FORBIDDEN = { error: 'Forbidden' };
const UNAUTHORIZED = { error: 'Unauthorized' };
const MISSING = 'Invalid input: expected string, received undefined';
const INVITE_CODE_RE = /^[A-Z0-9]{8}$/;
const HOUSEHOLD_UPDATED = { type: 'HOUSEHOLD_UPDATED', payload: {} };

function validation(details: Record<string, string[]>) {
  return { error: 'Validation failed', details };
}

function member(u: TestUser, role: 'admin' | 'member') {
  return { id: u.id, username: u.username, role, joined_at: isoTimestamp() };
}

async function householdRow(id: string) {
  return one(db()`SELECT name, invite_code, list_mode, archive_days, currency, replenish_list_id, created_by,
    TIMESTAMPDIFF(SECOND, NOW(), invite_expires_at) AS invite_expires_in
    FROM households WHERE id = ${id}`);
}

async function membership(userId: string) {
  return (await db()`SELECT household_id, role FROM household_members WHERE user_id = ${userId}`) as any[];
}

/**
 * DB write (documented in the contract): moves the admin's joined_at one
 * minute back so the member order (ORDER BY joined_at, second resolution) is
 * deterministic. The API cannot control join times.
 */
async function joinedEarlier(householdId: string, userId: string) {
  await db()`UPDATE household_members SET joined_at = DATE_SUB(joined_at, INTERVAL 1 MINUTE)
    WHERE household_id = ${householdId} AND user_id = ${userId}`;
}

/** Second admin in the household: member promoted by the first admin. */
async function secondAdmin(admin: HouseholdUser): Promise<HouseholdUser> {
  const m = await newMember(admin.household);
  const res = await admin.client.patch(`/api/households/members/${m.id}`, { role: 'admin' });
  expect(res.status).toBe(200);
  return m;
}

async function patchSettings(client: ParityClient, body: unknown) {
  return client.patch('/api/households/me', body);
}

// =============================================================================
// POST /api/households
// =============================================================================

parityDescribe('POST /api/households', () => {
  parityTest('creates the household; creator is admin; defaults; invite valid 48 h', async () => {
    const u = await newUser();
    const res = await u.client.post('/api/households', { name: 'Home' });
    expect(res.status).toBe(201);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ id: uuidV4(), name: 'Home', invite_code: matching(INVITE_CODE_RE) });
    const row = await householdRow(res.json.id);
    expect(row).toMatchObject({
      name: 'Home', invite_code: res.json.invite_code, list_mode: 'rotating', archive_days: 30,
      currency: 'EUR', replenish_list_id: null, created_by: u.id,
    });
    expect(Number(row!.invite_expires_in)).toBeGreaterThan(48 * 3600 - 60);
    expect(Number(row!.invite_expires_in)).toBeLessThanOrEqual(48 * 3600);
    expect(await membership(u.id)).toEqual([{ household_id: res.json.id, role: 'admin' }]);
    // The session cache is invalidated: /me shows the household right away.
    const me = await u.client.get('/api/auth/me');
    expect(me.json).toMatchObject({ household_id: res.json.id, household_role: 'admin' });
  });

  parityTest('name is sanitised (tags stripped, trimmed)', async () => {
    const u = await newUser();
    const res = await u.client.post('/api/households', { name: '  <b>Our</b> Flat ' });
    expect(res.status).toBe(201);
    expect(res.json.name).toBe('Our Flat');
    expect((await householdRow(res.json.id))!.name).toBe('Our Flat');
  });

  parityTest('quirk: a name that sanitises to empty is stored empty', async () => {
    const u = await newUser();
    const res = await u.client.post('/api/households', { name: '<i></i>' });
    expect(res.status).toBe(201);
    expect(res.json.name).toBe('');
  });

  parityTest('already in a household: 409, checked before the body (even invalid JSON)', async () => {
    const admin = await newHouseholdUser();
    const m = await newMember(admin.household);
    for (const c of [admin.client, m.client]) {
      const res = await c.post('/api/households', { name: 'Second' });
      expect(res.status).toBe(409);
      expectHeaders(res, jsonHeaders());
      expect(res.json).toEqual({ error: 'You already belong to a household' });
    }
    const bad = await admin.client.request('POST', '/api/households', { body: '{' });
    expect(bad.status).toBe(409);
    expect(bad.json).toEqual({ error: 'You already belong to a household' });
  });

  parityTest('validation and invalid JSON', async () => {
    const u = await newUser();
    let res = await u.client.post('/api/households', {});
    expect(res.status).toBe(400);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual(validation({ name: [MISSING] }));
    res = await u.client.post('/api/households', { name: '' });
    expect(res.json).toEqual(validation({ name: ['Too small: expected string to have >=1 characters'] }));
    res = await u.client.post('/api/households', { name: 'x'.repeat(101) });
    expect(res.json).toEqual(validation({ name: ['Too big: expected string to have <=100 characters'] }));
    res = await u.client.request('POST', '/api/households', { body: 'nope' });
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ error: 'Invalid JSON' });
    expect(await membership(u.id)).toEqual([]);
  });

  parityTest('requires a session', async () => {
    const res = await new ParityClient().post('/api/households', { name: 'x' });
    expect(res.status).toBe(401);
    expect(res.json).toEqual(UNAUTHORIZED);
  });
}, { modes: DB_MODES });

// =============================================================================
// POST /api/households/join
// =============================================================================

parityDescribe('POST /api/households/join', () => {
  parityTest('joins as member: 200 { id, name }; broadcasts HOUSEHOLD_UPDATED', async () => {
    const admin = await newHouseholdUser({ householdName: 'Joinable' });
    const ws = await openWs(admin.client);
    try {
      const u = await newUser();
      const res = await u.client.post('/api/households/join', { invite_code: admin.household.invite_code });
      expect(res.status).toBe(200);
      expectHeaders(res, jsonHeaders());
      expect(res.json).toEqual({ id: admin.household.id, name: 'Joinable' });
      expect(await membership(u.id)).toEqual([{ household_id: admin.household.id, role: 'member' }]);
      expect((await u.client.get('/api/auth/me')).json).toMatchObject({ household_id: admin.household.id, household_role: 'member' });
      expect(await ws.next()).toEqual(HOUSEHOLD_UPDATED);
    } finally {
      await ws.close();
    }
  });

  parityTest('the code is case-insensitive', async () => {
    const admin = await newHouseholdUser();
    const u = await newUser();
    const res = await u.client.post('/api/households/join', { invite_code: admin.household.invite_code.toLowerCase() });
    expect(res.status).toBe(200);
  });

  parityTest('unknown code: 404', async () => {
    const u = await newUser();
    const res = await u.client.post('/api/households/join', { invite_code: '--------' });
    expect(res.status).toBe(404);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ error: 'Invalid or expired invite code' });
  });

  // DB write: households.invite_expires_at of the test's own household. The
  // API only ever sets it 48 h ahead.
  parityTest('expired code: 404', async () => {
    const admin = await newHouseholdUser();
    await db()`UPDATE households SET invite_expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE id = ${admin.household.id}`;
    const u = await newUser();
    const res = await u.client.post('/api/households/join', { invite_code: admin.household.invite_code });
    expect(res.status).toBe(404);
    expect(res.json).toEqual({ error: 'Invalid or expired invite code' });
    expect(await membership(u.id)).toEqual([]);
  });

  parityTest('already in a household: 409, checked before the body', async () => {
    const admin = await newHouseholdUser();
    const other = await newHouseholdUser();
    const res = await admin.client.post('/api/households/join', { invite_code: other.household.invite_code });
    expect(res.status).toBe(409);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ error: 'You already belong to a household' });
    const bad = await admin.client.request('POST', '/api/households/join', { body: '{' });
    expect(bad.status).toBe(409);
  });

  parityTest('validation and invalid JSON', async () => {
    const u = await newUser();
    let res = await u.client.post('/api/households/join', {});
    expect(res.status).toBe(400);
    expect(res.json).toEqual(validation({ invite_code: [MISSING] }));
    res = await u.client.post('/api/households/join', { invite_code: 'abc' });
    expect(res.json).toEqual(validation({ invite_code: ['Too small: expected string to have exactly 8 characters'] }));
    res = await u.client.post('/api/households/join', { invite_code: 'ABCDEFGHI' });
    expect(res.json).toEqual(validation({ invite_code: ['Too big: expected string to have exactly 8 characters'] }));
    res = await u.client.post('/api/households/join', { invite_code: 12345678 });
    expect(res.json).toEqual(validation({ invite_code: ['Invalid input: expected string, received number'] }));
    res = await u.client.request('POST', '/api/households/join', { body: '' });
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ error: 'Invalid JSON' });
  });

  parityTest('requires a session', async () => {
    const res = await new ParityClient().post('/api/households/join', { invite_code: 'ABCDEFGH' });
    expect(res.status).toBe(401);
    expect(res.json).toEqual(UNAUTHORIZED);
  });
}, { modes: DB_MODES });

// =============================================================================
// GET /api/households/me
// =============================================================================

parityDescribe('GET /api/households/me', () => {
  parityTest('admin view: settings, members ordered by joined_at, invite code and expiry', async () => {
    const admin = await newHouseholdUser({ householdName: 'Casa' });
    const m = await newMember(admin.household);
    await joinedEarlier(admin.household.id, admin.id);
    const res = await admin.client.get('/api/households/me');
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({
      id: admin.household.id,
      name: 'Casa',
      list_mode: 'rotating',
      archive_days: 30,
      currency: 'EUR',
      replenish_list_id: null,
      created_at: isoTimestamp(),
      members: [member(admin, 'admin'), member(m, 'member')],
      invite_code: admin.household.invite_code,
      invite_expires_at: isoTimestamp(),
    });
    const exp = Date.parse(res.json.invite_expires_at) - Date.now();
    expect(exp).toBeGreaterThan(48 * 3600_000 - 120_000);
    expect(exp).toBeLessThan(48 * 3600_000 + 120_000);
  });

  parityTest('member view: no invite_code / invite_expires_at keys', async () => {
    const admin = await newHouseholdUser({ householdName: 'Casa' });
    const m = await newMember(admin.household);
    await joinedEarlier(admin.household.id, admin.id);
    const res = await m.client.get('/api/households/me');
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      id: admin.household.id,
      name: 'Casa',
      list_mode: 'rotating',
      archive_days: 30,
      currency: 'EUR',
      replenish_list_id: null,
      created_at: isoTimestamp(),
      members: [member(admin, 'admin'), member(m, 'member')],
    });
  });

  parityTest('not in a household: 404', async () => {
    const u = await newUser();
    const res = await u.client.get('/api/households/me');
    expect(res.status).toBe(404);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ error: 'Not in a household' });
  });

  parityTest('requires a session', async () => {
    const res = await new ParityClient().get('/api/households/me');
    expect(res.status).toBe(401);
    expect(res.json).toEqual(UNAUTHORIZED);
  });
}, { modes: DB_MODES });

// =============================================================================
// POST /api/households/invite/rotate
// =============================================================================

parityDescribe('POST /api/households/invite/rotate', () => {
  parityTest('admin gets a new code valid 48 h; the old code stops working', async () => {
    const admin = await newHouseholdUser();
    await db()`UPDATE households SET invite_expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE id = ${admin.household.id}`;
    const res = await admin.client.post('/api/households/invite/rotate');
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ invite_code: matching(INVITE_CODE_RE) });
    expect(res.json.invite_code).not.toBe(admin.household.invite_code);
    const row = await householdRow(admin.household.id);
    expect(row!.invite_code).toBe(res.json.invite_code);
    expect(Number(row!.invite_expires_in)).toBeGreaterThan(48 * 3600 - 60);
    expect((await admin.client.get('/api/households/me')).json.invite_code).toBe(res.json.invite_code);

    const u = await newUser();
    const old = await u.client.post('/api/households/join', { invite_code: admin.household.invite_code });
    expect(old.status).toBe(404);
    expect((await u.client.post('/api/households/join', { invite_code: res.json.invite_code })).status).toBe(200);
  });

  parityTest('member or no household: 403', async () => {
    const admin = await newHouseholdUser();
    const m = await newMember(admin.household);
    const loner = await newUser();
    for (const c of [m.client, loner.client]) {
      const res = await c.post('/api/households/invite/rotate');
      expect(res.status).toBe(403);
      expectHeaders(res, jsonHeaders());
      expect(res.json).toEqual(FORBIDDEN);
    }
    expect((await householdRow(admin.household.id))!.invite_code).toBe(admin.household.invite_code);
  });

  parityTest('requires a session', async () => {
    const res = await new ParityClient().post('/api/households/invite/rotate');
    expect(res.status).toBe(401);
    expect(res.json).toEqual(UNAUTHORIZED);
  });
}, { modes: DB_MODES });

// =============================================================================
// POST /api/households/invite/link + GET /api/invite/:id
// =============================================================================

parityDescribe('invite links', () => {
  parityTest('create (201 link_id, 24 h) and resolve without a session', async () => {
    const admin = await newHouseholdUser({ householdName: 'Linked' });
    const res = await admin.client.post('/api/households/invite/link');
    expect(res.status).toBe(201);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ link_id: uuidV4() });
    const row = await one(db()`SELECT household_id, invite_code, created_by, TIMESTAMPDIFF(SECOND, NOW(), expires_at) AS expires_in
      FROM invite_links WHERE id = ${res.json.link_id}`);
    expect(row).toMatchObject({ household_id: admin.household.id, invite_code: admin.household.invite_code, created_by: admin.id });
    expect(Number(row!.expires_in)).toBeGreaterThan(24 * 3600 - 60);
    expect(Number(row!.expires_in)).toBeLessThanOrEqual(24 * 3600);

    const resolved = await new ParityClient().get(`/api/invite/${res.json.link_id}`);
    expect(resolved.status).toBe(200);
    expectHeaders(resolved, jsonHeaders());
    expect(resolved.json).toEqual({ invite_code: admin.household.invite_code, household_name: 'Linked', expires_at: isoTimestamp() });
    const exp = Date.parse(resolved.json.expires_at) - Date.now();
    expect(exp).toBeGreaterThan(24 * 3600_000 - 120_000);
    expect(exp).toBeLessThan(24 * 3600_000 + 120_000);
  });

  parityTest('any member may create a link; a new link replaces the previous one', async () => {
    const admin = await newHouseholdUser();
    const m = await newMember(admin.household);
    const first = (await admin.client.post('/api/households/invite/link')).json.link_id;
    const res = await m.client.post('/api/households/invite/link');
    expect(res.status).toBe(201);
    const second = res.json.link_id;
    const old = await new ParityClient().get(`/api/invite/${first}`);
    expect(old.status).toBe(404);
    expectHeaders(old, jsonHeaders());
    expect(old.json).toEqual({ error: 'Invite link expired or invalid' });
    expect((await new ParityClient().get(`/api/invite/${second}`)).status).toBe(200);
    expect(Number((await one(db()`SELECT COUNT(*) AS n FROM invite_links WHERE household_id = ${admin.household.id}`))!.n)).toBe(1);
  });

  parityTest('quirk: the link keeps the code from creation time (stale after rotate); the name is live', async () => {
    const admin = await newHouseholdUser({ householdName: 'Before' });
    const link = (await admin.client.post('/api/households/invite/link')).json.link_id;
    const rotated = (await admin.client.post('/api/households/invite/rotate')).json.invite_code;
    expect((await admin.client.patch('/api/households/me', { name: 'After' })).status).toBe(200);
    const res = await new ParityClient().get(`/api/invite/${link}`);
    expect(res.json).toEqual({ invite_code: admin.household.invite_code, household_name: 'After', expires_at: isoTimestamp() });
    expect(res.json.invite_code).not.toBe(rotated);
    const u = await newUser();
    expect((await u.client.post('/api/households/join', { invite_code: res.json.invite_code })).status).toBe(404);
  });

  // DB write: invite_links.expires_at of the test's own link (the API always sets +24 h).
  parityTest('expired link: 404', async () => {
    const admin = await newHouseholdUser();
    const link = (await admin.client.post('/api/households/invite/link')).json.link_id;
    await db()`UPDATE invite_links SET expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE id = ${link}`;
    const res = await new ParityClient().get(`/api/invite/${link}`);
    expect(res.status).toBe(404);
    expect(res.json).toEqual({ error: 'Invite link expired or invalid' });
  });

  parityTest('unknown link: 404; malformed id: 401 without session, 404 Not found with one', async () => {
    const res = await new ParityClient().get(`/api/invite/${crypto.randomUUID()}`);
    expect(res.status).toBe(404);
    expect(res.json).toEqual({ error: 'Invite link expired or invalid' });
    const id = crypto.randomUUID().toUpperCase();
    const anon = await new ParityClient().get(`/api/invite/${id}`);
    expect(anon.status).toBe(401);
    expect(anon.json).toEqual(UNAUTHORIZED);
    const u = await newUser();
    const authed = await u.client.get(`/api/invite/${id}`);
    expect(authed.status).toBe(404);
    expect(authed.json).toEqual({ error: 'Not found' });
  });

  parityTest('create without a household: 403; without a session: 401', async () => {
    const u = await newUser();
    const res = await u.client.post('/api/households/invite/link');
    expect(res.status).toBe(403);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual(FORBIDDEN);
    const anon = await new ParityClient().post('/api/households/invite/link');
    expect(anon.status).toBe(401);
    expect(anon.json).toEqual(UNAUTHORIZED);
  });
}, { modes: DB_MODES });

// =============================================================================
// POST /api/households/leave
// =============================================================================

parityDescribe('POST /api/households/leave', () => {
  parityTest('member leaves: removed, session updated, others notified', async () => {
    const admin = await newHouseholdUser();
    const m = await newMember(admin.household);
    const ws = await openWs(admin.client);
    try {
      const res = await m.client.post('/api/households/leave');
      expect(res.status).toBe(200);
      expectHeaders(res, jsonHeaders());
      expect(res.json).toEqual({ ok: true });
      expect(await membership(m.id)).toEqual([]);
      expect((await m.client.get('/api/auth/me')).json).toMatchObject({ household_id: null, household_role: null });
      expect((await admin.client.get('/api/households/me')).json.members).toEqual([member(admin, 'admin')]);
      expect(await ws.next()).toEqual(HOUSEHOLD_UPDATED);
    } finally {
      await ws.close();
    }
  });

  parityTest('admin leaves while another admin remains', async () => {
    const admin = await newHouseholdUser();
    const other = await secondAdmin(admin);
    const res = await admin.client.post('/api/households/leave');
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true });
    expect(await membership(admin.id)).toEqual([]);
    expect(await membership(other.id)).toEqual([{ household_id: admin.household.id, role: 'admin' }]);
  });

  parityTest('only admin with other members: 400', async () => {
    const admin = await newHouseholdUser();
    await newMember(admin.household);
    const res = await admin.client.post('/api/households/leave');
    expect(res.status).toBe(400);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ error: 'You are the only admin. Promote another member before leaving.' });
    expect(await membership(admin.id)).toEqual([{ household_id: admin.household.id, role: 'admin' }]);
  });

  parityTest('last member: household and its data deleted; mode-dependent: session cache not invalidated', async () => {
    const admin = await newHouseholdUser();
    const list = await createList(admin.client);
    const res = await admin.client.post('/api/households/leave');
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true });
    expect(await one(db()`SELECT id FROM households WHERE id = ${admin.household.id}`)).toBeUndefined();
    expect(await one(db()`SELECT id FROM lists WHERE id = ${list.id}`)).toBeUndefined();
    expect(await membership(admin.id)).toEqual([]);

    const me = await admin.client.get('/api/auth/me');
    const hh = await admin.client.get('/api/households/me');
    expect(hh.status).toBe(404);
    if (inMode('redis')) {
      // Stale cached session still names the deleted household.
      expect(me.json).toMatchObject({ household_id: admin.household.id, household_role: 'admin' });
      expect(hh.json).toEqual({ error: 'Not found' });
    } else {
      expect(me.json).toMatchObject({ household_id: null, household_role: null });
      expect(hh.json).toEqual({ error: 'Not in a household' });
    }
    // Creating a new household works in both modes (membership read from MySQL).
    expect((await admin.client.post('/api/households', { name: 'Fresh' })).status).toBe(201);
  });

  parityTest('not in a household: 400', async () => {
    const u = await newUser();
    const res = await u.client.post('/api/households/leave');
    expect(res.status).toBe(400);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ error: 'Not in a household' });
  });

  parityTest('requires a session', async () => {
    const res = await new ParityClient().post('/api/households/leave');
    expect(res.status).toBe(401);
    expect(res.json).toEqual(UNAUTHORIZED);
  });
}, { modes: DB_MODES });

// =============================================================================
// PATCH /api/households/me (settings)
// =============================================================================

parityDescribe('PATCH /api/households/me', () => {
  parityTest('updates list_mode, archive_days, name (trimmed), currency; broadcasts', async () => {
    const admin = await newHouseholdUser();
    const ws = await openWs(admin.client);
    try {
      const res = await patchSettings(admin.client, { list_mode: 'static', archive_days: 14, name: '  Renamed  ', currency: 'CHF' });
      expect(res.status).toBe(200);
      expectHeaders(res, jsonHeaders());
      expect(res.json).toEqual({ ok: true });
      expect(await ws.next()).toEqual(HOUSEHOLD_UPDATED);
    } finally {
      await ws.close();
    }
    expect((await admin.client.get('/api/households/me')).json).toMatchObject({
      list_mode: 'static', archive_days: 14, name: 'Renamed', currency: 'CHF',
    });
    expect((await patchSettings(admin.client, { list_mode: 'rotating' })).status).toBe(200);
    expect((await householdRow(admin.household.id))!.list_mode).toBe('rotating');
  });

  parityTest('every supported currency is accepted', async () => {
    const admin = await newHouseholdUser();
    for (const currency of ['EUR', 'CHF', 'USD', 'GBP']) {
      expect((await patchSettings(admin.client, { currency })).status).toBe(200);
      expect((await householdRow(admin.household.id))!.currency).toBe(currency);
    }
  });

  parityTest('archive_days: JS Number() coercion, clamped to 1..365, MySQL rounds fractions (double, half to even)', async () => {
    const admin = await newHouseholdUser();
    // Consecutive expectations differ, so a skipped write would show.
    const cases: [unknown, number][] = [
      [0, 1], [1000, 365], [-5, 1], [365, 365], [1, 1], ['12', 12], [null, 1], [3.7, 4], [true, 1], [2.5, 2],
      ['', 1], [3.5, 4], [[5], 5], [[], 1], ['0x10', 16], [false, 1], [' 7 ', 7], ['1e2', 100], [['8'], 8], ['0b11', 3],
    ];
    for (const [input, stored] of cases) {
      const res = await patchSettings(admin.client, { archive_days: input });
      expect(res.status).toBe(200);
      expect((await householdRow(admin.household.id))!.archive_days).toBe(stored);
    }
  });

  parityTest('archive_days not a finite number: 400 Invalid number, nothing written', async () => {
    const admin = await newHouseholdUser();
    for (const archive_days of ['abc', {}, [1, 2], 'Infinity', '12px', [{}]]) {
      const res = await patchSettings(admin.client, { list_mode: 'static', archive_days });
      expect(res.status).toBe(400);
      expectHeaders(res, jsonHeaders());
      expect(res.json).toEqual({ error: 'Invalid number' });
    }
    expect((await householdRow(admin.household.id))!.list_mode).toBe('rotating');
  });

  parityTest('invalid values are ignored; nothing valid left → 400 No fields to update', async () => {
    const admin = await newHouseholdUser();
    const other = await newHouseholdUser();
    const foreignList = await createList(other.client);
    for (const body of [
      {},
      { list_mode: 'weekly' },
      { currency: 'JPY' },
      { currency: 'eur' },
      { name: '   ' },
      { name: 42 },
      { replenish_list_id: 'not-a-list' },
      { replenish_list_id: foreignList.id },
      { replenish_list_id: crypto.randomUUID() },
      { unknown: 1 },
    ]) {
      const res = await patchSettings(admin.client, body);
      expect(res.status).toBe(400);
      expectHeaders(res, jsonHeaders());
      expect(res.json).toEqual({ error: 'No fields to update' });
    }
    expect((await householdRow(admin.household.id))!.replenish_list_id).toBeNull();
  });

  parityTest('invalid JSON counts as an empty body: 400 No fields to update', async () => {
    const admin = await newHouseholdUser();
    const res = await admin.client.request('PATCH', '/api/households/me', { body: '{' });
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ error: 'No fields to update' });
  });

  parityTest('JSON null body: 400 validation error with empty details (fixed after the Go port)', async () => {
    const admin = await newHouseholdUser();
    const res = await admin.client.request('PATCH', '/api/households/me', { body: 'null', headers: { 'Content-Type': 'application/json' } });
    expect(res.status).toBe(400);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual(validation({}));
  });

  parityTest('quirk: name is trimmed but not sanitised; over 100 characters → 400 validation error, nothing written (fixed after the Go port)', async () => {
    const admin = await newHouseholdUser();
    expect((await patchSettings(admin.client, { name: ' <b>Bold</b> ' })).status).toBe(200);
    expect((await householdRow(admin.household.id))!.name).toBe('<b>Bold</b>');
    const res = await patchSettings(admin.client, { name: 'x'.repeat(101), list_mode: 'static' });
    expect(res.status).toBe(400);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual(validation({ name: ['Too big: expected string to have <=100 characters'] }));
    expect(await householdRow(admin.household.id)).toMatchObject({ name: '<b>Bold</b>', list_mode: 'rotating' });
    // The limit applies to the stored (trimmed) name, in characters like the column.
    const hundred = ` ${'y'.repeat(100)} `;
    expect((await patchSettings(admin.client, { name: hundred })).status).toBe(200);
    expect((await householdRow(admin.household.id))!.name).toBe('y'.repeat(100));
  });

  parityTest('replenish_list_id: own active list is set, null clears, archived or upper-case id is ignored', async () => {
    const admin = await newHouseholdUser();
    const list = await createList(admin.client);
    expect((await patchSettings(admin.client, { replenish_list_id: list.id })).status).toBe(200);
    expect((await admin.client.get('/api/households/me')).json.replenish_list_id).toBe(list.id);

    expect((await patchSettings(admin.client, { replenish_list_id: null })).status).toBe(200);
    expect((await admin.client.get('/api/households/me')).json.replenish_list_id).toBeNull();

    const upper = await patchSettings(admin.client, { replenish_list_id: list.id.toUpperCase() });
    expect(upper.status).toBe(400);
    expect(upper.json).toEqual({ error: 'No fields to update' });

    const archived = await createList(admin.client);
    expect((await admin.client.post(`/api/lists/${archived.id}/archive`)).status).toBe(200);
    const res = await patchSettings(admin.client, { replenish_list_id: archived.id, list_mode: 'static' });
    expect(res.status).toBe(200);
    expect(await householdRow(admin.household.id)).toMatchObject({ replenish_list_id: null, list_mode: 'static' });
  });

  parityTest('member or no household: 403', async () => {
    const admin = await newHouseholdUser();
    const m = await newMember(admin.household);
    const loner = await newUser();
    for (const c of [m.client, loner.client]) {
      const res = await patchSettings(c, { name: 'Hijacked' });
      expect(res.status).toBe(403);
      expectHeaders(res, jsonHeaders());
      expect(res.json).toEqual(FORBIDDEN);
    }
    expect((await householdRow(admin.household.id))!.name).toBe(admin.household.name);
  });

  parityTest('requires a session', async () => {
    const res = await new ParityClient().patch('/api/households/me', { name: 'x' });
    expect(res.status).toBe(401);
    expect(res.json).toEqual(UNAUTHORIZED);
  });
}, { modes: DB_MODES });

// =============================================================================
// DELETE /api/households/members/:id (kick)
// =============================================================================

parityDescribe('DELETE /api/households/members/:id', () => {
  parityTest('admin kicks a member: removed, target session updated, broadcast', async () => {
    const admin = await newHouseholdUser();
    const m = await newMember(admin.household);
    expect((await m.client.get('/api/auth/me')).status).toBe(200); // cached with Redis
    const ws = await openWs(admin.client);
    try {
      const res = await admin.client.delete(`/api/households/members/${m.id}`);
      expect(res.status).toBe(200);
      expectHeaders(res, jsonHeaders());
      expect(res.json).toEqual({ ok: true });
      expect(await ws.next()).toEqual(HOUSEHOLD_UPDATED);
    } finally {
      await ws.close();
    }
    expect(await membership(m.id)).toEqual([]);
    expect((await m.client.get('/api/auth/me')).json).toMatchObject({ household_id: null, household_role: null });
    expect((await m.client.get('/api/households/me')).json).toEqual({ error: 'Not in a household' });
  });

  parityTest('an admin may kick another admin', async () => {
    const admin = await newHouseholdUser();
    const other = await secondAdmin(admin);
    const res = await admin.client.delete(`/api/households/members/${other.id}`);
    expect(res.status).toBe(200);
    expect(await membership(other.id)).toEqual([]);
  });

  parityTest('self: 400', async () => {
    const admin = await newHouseholdUser();
    const res = await admin.client.delete(`/api/households/members/${admin.id}`);
    expect(res.status).toBe(400);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ error: 'Cannot kick yourself' });
  });

  parityTest('user of another household or unknown id: 404', async () => {
    const admin = await newHouseholdUser();
    const stranger = await newHouseholdUser();
    for (const id of [stranger.id, crypto.randomUUID()]) {
      const res = await admin.client.delete(`/api/households/members/${id}`);
      expect(res.status).toBe(404);
      expectHeaders(res, jsonHeaders());
      expect(res.json).toEqual({ error: 'User not in household' });
    }
    expect(await membership(stranger.id)).toEqual([{ household_id: stranger.household.id, role: 'admin' }]);
  });

  parityTest('member or no household: 403', async () => {
    const admin = await newHouseholdUser();
    const m = await newMember(admin.household);
    const loner = await newUser();
    for (const c of [m.client, loner.client]) {
      const res = await c.delete(`/api/households/members/${admin.id}`);
      expect(res.status).toBe(403);
      expect(res.json).toEqual(FORBIDDEN);
    }
    expect(await membership(admin.id)).toHaveLength(1);
  });

  parityTest('malformed id: 404 Not found; no session: 401', async () => {
    const admin = await newHouseholdUser();
    const res = await admin.client.delete('/api/households/members/not-a-uuid');
    expect(res.status).toBe(404);
    expect(res.json).toEqual({ error: 'Not found' });
    const anon = await new ParityClient().delete(`/api/households/members/${admin.id}`);
    expect(anon.status).toBe(401);
    expect(anon.json).toEqual(UNAUTHORIZED);
  });
}, { modes: DB_MODES });

// =============================================================================
// PATCH /api/households/members/:id (role)
// =============================================================================

parityDescribe('PATCH /api/households/members/:id', () => {
  parityTest('promote and demote; the target gains and loses admin rights at once', async () => {
    const admin = await newHouseholdUser();
    const m = await newMember(admin.household);
    expect((await m.client.post('/api/households/invite/rotate')).status).toBe(403); // cached with Redis
    const ws = await openWs(admin.client);
    try {
      const res = await admin.client.patch(`/api/households/members/${m.id}`, { role: 'admin' });
      expect(res.status).toBe(200);
      expectHeaders(res, jsonHeaders());
      expect(res.json).toEqual({ ok: true });
      expect(await ws.next()).toEqual(HOUSEHOLD_UPDATED);
    } finally {
      await ws.close();
    }
    expect(await membership(m.id)).toEqual([{ household_id: admin.household.id, role: 'admin' }]);
    expect((await m.client.get('/api/auth/me')).json.household_role).toBe('admin');
    expect((await m.client.post('/api/households/invite/rotate')).status).toBe(200);

    expect((await admin.client.patch(`/api/households/members/${m.id}`, { role: 'member' })).status).toBe(200);
    expect((await m.client.post('/api/households/invite/rotate')).status).toBe(403);
  });

  parityTest('self: 400 (checked before the role)', async () => {
    const admin = await newHouseholdUser();
    const res = await admin.client.patch(`/api/households/members/${admin.id}`, { role: 'nope' });
    expect(res.status).toBe(400);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ error: 'Cannot change your own role' });
  });

  parityTest('invalid role (checked before membership): 400', async () => {
    const admin = await newHouseholdUser();
    const m = await newMember(admin.household);
    for (const body of [{ role: 'owner' }, { role: 'Admin' }, {}]) {
      const res = await admin.client.patch(`/api/households/members/${m.id}`, body);
      expect(res.status).toBe(400);
      expectHeaders(res, jsonHeaders());
      expect(res.json).toEqual({ error: 'Invalid role' });
    }
    const bad = await admin.client.request('PATCH', `/api/households/members/${m.id}`, { body: '{' });
    expect(bad.status).toBe(400);
    expect(bad.json).toEqual({ error: 'Invalid role' });
    const nul = await admin.client.request('PATCH', `/api/households/members/${m.id}`, { body: 'null' });
    expect(nul.status).toBe(400);
    expect(nul.json).toEqual({ error: 'Invalid role' });
    const stranger = await admin.client.patch(`/api/households/members/${crypto.randomUUID()}`, { role: 'owner' });
    expect(stranger.json).toEqual({ error: 'Invalid role' });
    expect(await membership(m.id)).toEqual([{ household_id: admin.household.id, role: 'member' }]);
  });

  parityTest('user of another household or unknown id: 404', async () => {
    const admin = await newHouseholdUser();
    const stranger = await newHouseholdUser();
    for (const id of [stranger.id, crypto.randomUUID()]) {
      const res = await admin.client.patch(`/api/households/members/${id}`, { role: 'member' });
      expect(res.status).toBe(404);
      expectHeaders(res, jsonHeaders());
      expect(res.json).toEqual({ error: 'User not in household' });
    }
    expect(await membership(stranger.id)).toEqual([{ household_id: stranger.household.id, role: 'admin' }]);
  });

  parityTest('member or no household: 403', async () => {
    const admin = await newHouseholdUser();
    const m = await newMember(admin.household);
    const loner = await newUser();
    for (const c of [m.client, loner.client]) {
      const res = await c.patch(`/api/households/members/${admin.id}`, { role: 'member' });
      expect(res.status).toBe(403);
      expect(res.json).toEqual(FORBIDDEN);
    }
    expect(await membership(admin.id)).toEqual([{ household_id: admin.household.id, role: 'admin' }]);
  });

  parityTest('no session: 401', async () => {
    const res = await new ParityClient().patch(`/api/households/members/${crypto.randomUUID()}`, { role: 'admin' });
    expect(res.status).toBe(401);
    expect(res.json).toEqual(UNAUTHORIZED);
  });
}, { modes: DB_MODES });

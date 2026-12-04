// Lists: GET /api/lists, GET /api/lists/archived, POST /api/lists,
// PUT /api/lists/order, PATCH|DELETE /api/lists/:id, POST /api/lists/:id/archive,
// POST /api/lists/:id/clear. Contract: tests/parity/contract/lists-items.md.

import { expect } from 'bun:test';
import {
  DB_MODES,
  ParityClient,
  type ParityResponse,
  createList,
  db,
  expectHeaders,
  isoTimestamp,
  jsonHeaders,
  newHouseholdUser,
  newMember,
  newUser,
  parityDescribe,
  parityTest,
  uuidV4,
} from './support';

// ---- helpers ----------------------------------------------------------------

/** Status, JSON body and the full JSON header set in one assertion. */
function expectJson(res: ParityResponse, status: number, body: unknown): void {
  expect({ status: res.status, body: res.json }).toEqual({ status, body });
  expectHeaders(res, jsonHeaders());
}

async function createStore(client: ParityClient, name: string): Promise<{ id: string; name: string }> {
  const res = await client.post('/api/stores', { name });
  if (res.status !== 201) throw new Error(`create store: ${res.status} ${res.text}`);
  return res.json;
}

async function addItem(client: ParityClient, listId: string, body: Record<string, unknown>): Promise<{ id: string }> {
  const res = await client.post(`/api/lists/${listId}/items`, body);
  if (res.status !== 201) throw new Error(`add item: ${res.status} ${res.text}`);
  return res.json;
}

async function listIds(client: ParityClient): Promise<string[]> {
  const res = await client.get('/api/lists');
  expect(res.status).toBe(200);
  return res.json.map((l: { id: string }) => l.id);
}

async function listRow(id: string): Promise<Record<string, any> | undefined> {
  const rows = await db()`SELECT id, name, emoji, store, share_mode, sort_order, is_archived, archived_at, updated_at, created_by, household_id FROM lists WHERE id = ${id}`;
  return rows[0];
}

const NIL = '00000000-0000-4000-8000-000000000000';

// ---- authentication / household preconditions -------------------------------

parityDescribe('lists: session and household preconditions', () => {
  const id = NIL;
  const routes: [string, string, unknown?][] = [
    ['GET', '/api/lists'],
    ['GET', '/api/lists/archived'],
    ['POST', '/api/lists', { name: 'x' }],
    ['PUT', '/api/lists/order', { ids: [id] }],
    ['PATCH', `/api/lists/${id}`, { name: 'x' }],
    ['DELETE', `/api/lists/${id}`],
    ['POST', `/api/lists/${id}/archive`],
    ['POST', `/api/lists/${id}/clear`],
  ];

  parityTest('every list route is 401 without a session', async () => {
    const client = new ParityClient();
    for (const [method, path, json] of routes) {
      const res = await client.request(method, path, json === undefined ? {} : { json });
      expect({ route: `${method} ${path}`, status: res.status, body: res.json })
        .toEqual({ route: `${method} ${path}`, status: 401, body: { error: 'Unauthorized' } });
      expectHeaders(res, jsonHeaders());
    }
  });

  parityTest('a user without a household', async () => {
    const { client } = await newUser();
    const expected: Record<string, [number, unknown]> = {
      'GET /api/lists': [200, []],
      'GET /api/lists/archived': [200, []],
      'POST /api/lists': [400, { error: 'Join a household first' }],
      'PUT /api/lists/order': [403, { error: 'Forbidden' }],
      [`PATCH /api/lists/${id}`]: [403, { error: 'Forbidden' }],
      [`DELETE /api/lists/${id}`]: [403, { error: 'Forbidden' }],
      [`POST /api/lists/${id}/archive`]: [403, { error: 'Forbidden' }],
      [`POST /api/lists/${id}/clear`]: [403, { error: 'Forbidden' }],
    };
    for (const [method, path, json] of routes) {
      const key = `${method} ${path}`;
      const res = await client.request(method, path, json === undefined ? {} : { json });
      expect({ route: key, status: res.status, body: res.json })
        .toEqual({ route: key, status: expected[key][0], body: expected[key][1] });
      expectHeaders(res, jsonHeaders());
    }
  });

  parityTest('the household check runs before the body is parsed', async () => {
    const { client } = await newUser();
    const res = await client.post('/api/lists', undefined, { body: 'not json' });
    expectJson(res, 400, { error: 'Join a household first' });
    const res2 = await client.put('/api/lists/order', undefined, { body: 'not json' });
    expectJson(res2, 403, { error: 'Forbidden' });
  });

  parityTest('unsupported methods on list paths are 404 with a session', async () => {
    const { client } = await newHouseholdUser();
    const list = await createList(client);
    for (const [method, path] of [
      ['PUT', `/api/lists/${list.id}`],
      ['GET', `/api/lists/${list.id}`],
      ['POST', `/api/lists/${list.id}`],
      ['DELETE', '/api/lists'],
      ['POST', '/api/lists/order'],
      ['GET', `/api/lists/${list.id}/archive`],
      ['DELETE', `/api/lists/${list.id}/clear`],
      ['PATCH', `/api/lists/${list.id.toUpperCase()}`],
      ['DELETE', `/api/lists/${list.id.slice(0, 35)}`],
    ]) {
      const res = await client.request(method, path, method === 'GET' ? {} : { json: { name: 'x' } });
      expect({ route: `${method} ${path}`, status: res.status, body: res.json })
        .toEqual({ route: `${method} ${path}`, status: 404, body: { error: 'Not found' } });
    }
  });
}, { modes: DB_MODES });

// ---- POST /api/lists ----------------------------------------------------------

parityDescribe('POST /api/lists', () => {
  parityTest('creates a list with the default emoji', async () => {
    const { client, id: userId, household } = await newHouseholdUser();
    const res = await client.post('/api/lists', { name: 'Wocheneinkauf' });
    expectJson(res, 201, { id: uuidV4(), name: 'Wocheneinkauf', emoji: '🛒' });
    const row = await listRow(res.json.id);
    expect(row).toEqual({
      id: res.json.id, name: 'Wocheneinkauf', emoji: '🛒', store: null, share_mode: 'household',
      sort_order: -1, is_archived: 0, archived_at: null, updated_at: expect.any(Date),
      created_by: userId, household_id: household.id,
    });
  });

  parityTest('stores emoji and store, sanitises strings, drops unknown keys', async () => {
    const { client } = await newHouseholdUser();
    const res = await client.post('/api/lists', {
      name: '  <b>Party</b>\u0000 ', emoji: '🎉', store: ' <i>Aldi</i> ', is_archived: true, sort_order: 99,
    });
    expectJson(res, 201, { id: uuidV4(), name: 'Party', emoji: '🎉' });
    const row = await listRow(res.json.id);
    expect([row!.name, row!.emoji, row!.store, row!.is_archived, row!.sort_order]).toEqual(['Party', '🎉', 'Aldi', 0, -1]);
  });

  parityTest('a name that is only markup passes validation and is stored empty', async () => {
    const { client } = await newHouseholdUser();
    const res = await client.post('/api/lists', { name: '<b></b>' });
    expectJson(res, 201, { id: uuidV4(), name: '', emoji: '🛒' });
    expect((await listRow(res.json.id))!.name).toBe('');
  });

  parityTest('every new list goes above all existing ones (sort_order = min - 1)', async () => {
    const { client } = await newHouseholdUser();
    const a = await createList(client, { name: 'A' });
    const b = await createList(client, { name: 'B' });
    const c = await createList(client, { name: 'C' });
    expect((await listRow(a.id))!.sort_order).toBe(-1);
    expect((await listRow(b.id))!.sort_order).toBe(-2);
    expect((await listRow(c.id))!.sort_order).toBe(-3);
    expect(await listIds(client)).toEqual([c.id, b.id, a.id]);
  });

  parityTest('links own stores in request order and silently drops foreign/unknown ones', async () => {
    const { client } = await newHouseholdUser();
    const other = await newHouseholdUser();
    const s1 = await createStore(client, 'Aldi');
    const s2 = await createStore(client, 'Rewe');
    const foreign = await createStore(other.client, 'Lidl');
    const res = await client.post('/api/lists', { name: 'Shop', store_ids: [s2.id, foreign.id, NIL, s1.id] });
    expectJson(res, 201, { id: uuidV4(), name: 'Shop', emoji: '🛒' });
    const links = await db()`SELECT store_id FROM list_stores WHERE list_id = ${res.json.id} ORDER BY store_id`;
    expect(links.map((r: any) => r.store_id)).toEqual([s1.id, s2.id].sort());
  });

  parityTest('a duplicated store id fails the insert with 500 and creates nothing', async () => {
    const { client } = await newHouseholdUser();
    const s = await createStore(client, 'Aldi');
    const res = await client.post('/api/lists', { name: 'Dup', store_ids: [s.id, s.id] });
    expectJson(res, 500, { error: 'Internal server error' });
    expect(await listIds(client)).toEqual([]);
  });

  parityTest('validation errors', async () => {
    const { client } = await newHouseholdUser();
    expectJson(await client.post('/api/lists', {}), 400, {
      error: 'Validation failed',
      details: { name: ['Invalid input: expected string, received undefined'] },
    });
    expectJson(await client.post('/api/lists', { name: '', emoji: '123456789', store: 'x'.repeat(101), store_ids: ['x', 5] }), 400, {
      error: 'Validation failed',
      details: {
        name: ['Too small: expected string to have >=1 characters'],
        emoji: ['Too big: expected string to have <=8 characters'],
        store: ['Too big: expected string to have <=100 characters'],
        store_ids: ['Invalid GUID', 'Invalid input: expected string, received number'],
      },
    });
    expectJson(await client.post('/api/lists', { name: 'x'.repeat(101), emoji: 5, store_ids: 'a' }), 400, {
      error: 'Validation failed',
      details: {
        name: ['Too big: expected string to have <=100 characters'],
        emoji: ['Invalid input: expected string, received number'],
        store_ids: ['Invalid input: expected array, received string'],
      },
    });
    // store: null is not allowed on create (only on update)
    expectJson(await client.post('/api/lists', { name: 'x', store: null }), 400, {
      error: 'Validation failed',
      details: { store: ['Invalid input: expected string, received null'] },
    });
    // A non-object body yields empty details.
    for (const body of [5, [], null, 'str']) {
      expectJson(await client.post('/api/lists', body), 400, { error: 'Validation failed', details: {} });
    }
    expectJson(await client.post('/api/lists', undefined, { body: '{"name":' }), 400, { error: 'Invalid JSON' });
    expectJson(await client.post('/api/lists', undefined, { body: '' }), 400, { error: 'Invalid JSON' });
    // Boundaries that pass: 100-char name, 8-unit emoji.
    expectJson(await client.post('/api/lists', { name: 'n'.repeat(100), emoji: '12345678' }), 201, {
      id: uuidV4(), name: 'n'.repeat(100), emoji: '12345678',
    });
    // Lengths count Unicode code points, not UTF-16 units: 8 apples (16 units) pass, 9 fail.
    expectJson(await client.post('/api/lists', { name: '🍎'.repeat(100), emoji: '🍎'.repeat(8) }), 201, {
      id: uuidV4(), name: '🍎'.repeat(100), emoji: '🍎'.repeat(8),
    });
    expectJson(await client.post('/api/lists', { name: '🍎'.repeat(101), emoji: '🍎'.repeat(9) }), 400, {
      error: 'Validation failed',
      details: {
        name: ['Too big: expected string to have <=100 characters'],
        emoji: ['Too big: expected string to have <=8 characters'],
      },
    });
  });
}, { modes: DB_MODES });

// ---- GET /api/lists -------------------------------------------------------------

parityDescribe('GET /api/lists', () => {
  parityTest('empty household', async () => {
    const { client } = await newHouseholdUser();
    expectJson(await client.get('/api/lists'), 200, []);
  });

  parityTest('full shape: counts, stores, members', async () => {
    const admin = await newHouseholdUser();
    const member = await newMember(admin.household);
    const store = await createStore(admin.client, 'Aldi');
    const res = await admin.client.post('/api/lists', { name: 'Main', emoji: '🥕', store: 'Corner', store_ids: [store.id] });
    const listId = res.json.id;
    const i1 = await addItem(admin.client, listId, { name: 'Milch' });
    await addItem(admin.client, listId, { name: 'Brot' });
    await addItem(member.client, listId, { name: 'Eier' });
    expect((await admin.client.patch(`/api/lists/${listId}/items/${i1.id}`, { is_checked: true })).status).toBe(200);

    const get = await member.client.get('/api/lists');
    expect(get.status).toBe(200);
    expectHeaders(get, jsonHeaders());
    expect(get.json).toHaveLength(1);
    const [list] = get.json;
    // Member order is not specified by the backend (no ORDER BY).
    const members = [...list.members].sort((a: any, b: any) => a.id.localeCompare(b.id));
    expect({ ...list, members }).toEqual({
      id: listId,
      name: 'Main',
      emoji: '🥕',
      store: 'Corner',
      stores: [{ id: store.id, name: 'Aldi' }],
      total_items: 3,
      checked_items: 1,
      created_at: isoTimestamp(),
      updated_at: isoTimestamp(),
      members: [
        { id: admin.id, username: admin.username },
        { id: member.id, username: member.username },
      ].sort((a, b) => a.id.localeCompare(b.id)),
    });
    expect(Object.keys(list)).toEqual([
      'id', 'name', 'emoji', 'store', 'stores', 'total_items', 'checked_items', 'created_at', 'updated_at', 'members',
    ]);
  });

  parityTest('several stores per list (order unspecified) and lists without stores', async () => {
    const { client } = await newHouseholdUser();
    const s1 = await createStore(client, 'Aldi');
    const s2 = await createStore(client, 'Rewe');
    const a = await createList(client, { name: 'Plain' });
    const b = (await client.post('/api/lists', { name: 'Two', store_ids: [s1.id, s2.id] })).json;
    const res = await client.get('/api/lists');
    expect(res.json.map((l: any) => [l.id, l.stores.length, l.store])).toEqual([[b.id, 2, null], [a.id, 0, null]]);
    const stores = [...res.json[0].stores].sort((x: any, y: any) => x.name.localeCompare(y.name));
    expect(stores).toEqual([{ id: s1.id, name: 'Aldi' }, { id: s2.id, name: 'Rewe' }]);
  });

  parityTest('never shows another household\'s lists or archived lists', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const la = await createList(a.client, { name: 'A list' });
    const archived = await createList(a.client, { name: 'Old' });
    await createList(b.client, { name: 'B list' });
    expect((await a.client.post(`/api/lists/${archived.id}/archive`)).status).toBe(200);
    expect(await listIds(a.client)).toEqual([la.id]);
  });

  parityTest('equal sort_order falls back to updated_at DESC', async () => {
    const { client } = await newHouseholdUser();
    const a = await createList(client, { name: 'A' });
    const b = await createList(client, { name: 'B' });
    // Put both on sort_order 0: reorder [a, b] → 0, 1, then [b] → 0.
    expect((await client.put('/api/lists/order', { ids: [a.id, b.id] })).status).toBe(200);
    expect((await client.put('/api/lists/order', { ids: [b.id] })).status).toBe(200);
    // DB write: the API cannot give a list an older updated_at (second precision).
    await db()`UPDATE lists SET updated_at = DATE_SUB(NOW(), INTERVAL 1 HOUR) WHERE id = ${b.id}`;
    expect(await listIds(client)).toEqual([a.id, b.id]);
    await db()`UPDATE lists SET updated_at = DATE_SUB(NOW(), INTERVAL 2 HOUR) WHERE id = ${a.id}`;
    expect(await listIds(client)).toEqual([b.id, a.id]);
  });
}, { modes: DB_MODES });

// ---- PUT /api/lists/order ---------------------------------------------------------

parityDescribe('PUT /api/lists/order', () => {
  parityTest('array position becomes sort_order; lists left out keep theirs', async () => {
    const { client } = await newHouseholdUser();
    const a = await createList(client, { name: 'A' }); // -1
    const b = await createList(client, { name: 'B' }); // -2
    const c = await createList(client, { name: 'C' }); // -3
    expect(await listIds(client)).toEqual([c.id, b.id, a.id]);

    expectJson(await client.put('/api/lists/order', { ids: [a.id, b.id, c.id] }), 200, { ok: true });
    expect(await listIds(client)).toEqual([a.id, b.id, c.id]);
    expect([(await listRow(a.id))!.sort_order, (await listRow(b.id))!.sort_order, (await listRow(c.id))!.sort_order]).toEqual([0, 1, 2]);

    // Partial reorder: c keeps 2, a and b become 0 and 1 again in the new order.
    expectJson(await client.put('/api/lists/order', { ids: [b.id, a.id] }), 200, { ok: true });
    expect(await listIds(client)).toEqual([b.id, a.id, c.id]);

    // A new list still lands on top: min(sort_order) - 1 = -1.
    const d = await createList(client, { name: 'D' });
    expect((await listRow(d.id))!.sort_order).toBe(-1);
    expect(await listIds(client)).toEqual([d.id, b.id, a.id, c.id]);
  });

  parityTest('a list left out of a reorder keeps its (negative) sort_order and stays on top', async () => {
    const { client } = await newHouseholdUser();
    const a = await createList(client, { name: 'A' }); // -1
    const b = await createList(client, { name: 'B' }); // -2
    const c = await createList(client, { name: 'C' }); // -3
    expectJson(await client.put('/api/lists/order', { ids: [a.id, b.id] }), 200, { ok: true });
    expect(await listIds(client)).toEqual([c.id, a.id, b.id]);
  });

  parityTest('does not touch updated_at', async () => {
    const { client } = await newHouseholdUser();
    const a = await createList(client, { name: 'A' });
    // DB write: backdate so an accidental ON UPDATE refresh would be visible.
    await db()`UPDATE lists SET updated_at = '2020-01-02 03:04:05' WHERE id = ${a.id}`;
    expectJson(await client.put('/api/lists/order', { ids: [a.id] }), 200, { ok: true });
    const row = await listRow(a.id);
    expect(row!.sort_order).toBe(0);
    expect(row!.updated_at).toEqual(new Date('2020-01-02T03:04:05.000Z'));
  });

  parityTest('foreign and unknown ids are ignored, not rejected; archived lists ARE reordered', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const own = await createList(a.client, { name: 'Own' });
    const archived = await createList(a.client, { name: 'Archived' }); // sort_order -2
    expectJson(await a.client.post(`/api/lists/${archived.id}/archive`), 200, { ok: true });
    const foreign = await createList(b.client, { name: 'Foreign' });
    expectJson(await a.client.put('/api/lists/order', { ids: [NIL, foreign.id, own.id, archived.id] }), 200, { ok: true });
    expect((await listRow(own.id))!.sort_order).toBe(2);
    expect((await listRow(archived.id))!.sort_order).toBe(3);
    expect((await listRow(archived.id))!.is_archived).toBe(1);
    expect((await listRow(foreign.id))!.sort_order).toBe(-1);
    // The archived list's new sort_order feeds MIN(sort_order) for the next new list: MIN(2, 3) - 1 = 1.
    const next = await createList(a.client, { name: 'Next' });
    expect((await listRow(next.id))!.sort_order).toBe(1);
  });

  parityTest('a member (non-admin) may reorder', async () => {
    const admin = await newHouseholdUser();
    const member = await newMember(admin.household);
    const a = await createList(admin.client, { name: 'A' });
    const b = await createList(admin.client, { name: 'B' });
    expectJson(await member.client.put('/api/lists/order', { ids: [a.id, b.id] }), 200, { ok: true });
    expect(await listIds(admin.client)).toEqual([a.id, b.id]);
  });

  parityTest('validation errors', async () => {
    const { client } = await newHouseholdUser();
    const v = (details: unknown) => ({ error: 'Validation failed', details });
    expectJson(await client.put('/api/lists/order', {}), 400, v({ ids: ['Invalid input: expected array, received undefined'] }));
    expectJson(await client.put('/api/lists/order', { ids: [] }), 400, v({ ids: ['Too small: expected array to have >=1 items'] }));
    expectJson(await client.put('/api/lists/order', { ids: ['x'] }), 400, v({ ids: ['Invalid GUID'] }));
    expectJson(await client.put('/api/lists/order', { ids: Array.from({ length: 501 }, () => NIL) }), 400,
      v({ ids: ['Too big: expected array to have <=500 items'] }));
    expectJson(await client.put('/api/lists/order', undefined, { body: 'nope' }), 400, { error: 'Invalid JSON' });
    // 500 ids is the inclusive upper bound.
    expectJson(await client.put('/api/lists/order', { ids: Array.from({ length: 500 }, () => NIL) }), 200, { ok: true });
  });
}, { modes: DB_MODES });

// ---- PATCH /api/lists/:id ----------------------------------------------------------

parityDescribe('PATCH /api/lists/:id', () => {
  parityTest('updates name, emoji and store (sanitised); store null clears it', async () => {
    const { client } = await newHouseholdUser();
    const list = (await client.post('/api/lists', { name: 'Old', store: 'Corner' })).json;
    expectJson(await client.patch(`/api/lists/${list.id}`, { name: ' <b>New</b> ', emoji: '🍎', store: 'Aldi' }), 200, { ok: true });
    let row = await listRow(list.id);
    expect([row!.name, row!.emoji, row!.store]).toEqual(['New', '🍎', 'Aldi']);
    expectJson(await client.patch(`/api/lists/${list.id}`, { store: null }), 200, { ok: true });
    row = await listRow(list.id);
    expect([row!.name, row!.emoji, row!.store]).toEqual(['New', '🍎', null]);
  });

  parityTest('store_ids replaces the links; foreign ids dropped; [] clears', async () => {
    const { client } = await newHouseholdUser();
    const other = await newHouseholdUser();
    const s1 = await createStore(client, 'Aldi');
    const s2 = await createStore(client, 'Rewe');
    const foreign = await createStore(other.client, 'Lidl');
    const list = (await client.post('/api/lists', { name: 'L', store_ids: [s1.id] })).json;
    const links = async () =>
      (await db()`SELECT store_id FROM list_stores WHERE list_id = ${list.id}`).map((r: any) => r.store_id).sort();

    expectJson(await client.patch(`/api/lists/${list.id}`, { store_ids: [s2.id, foreign.id] }), 200, { ok: true });
    expect(await links()).toEqual([s2.id]);
    // store_ids alone counts as an update even when every id is dropped.
    expectJson(await client.patch(`/api/lists/${list.id}`, { store_ids: [foreign.id] }), 200, { ok: true });
    expect(await links()).toEqual([]);
    expectJson(await client.patch(`/api/lists/${list.id}`, { store_ids: [s1.id, s2.id] }), 200, { ok: true });
    expect(await links()).toEqual([s1.id, s2.id].sort());
    expectJson(await client.patch(`/api/lists/${list.id}`, { store_ids: [] }), 200, { ok: true });
    expect(await links()).toEqual([]);
  });

  parityTest('a duplicated store id is a 500 and rolls back the whole update', async () => {
    const { client } = await newHouseholdUser();
    const s1 = await createStore(client, 'Aldi');
    const s2 = await createStore(client, 'Rewe');
    const list = (await client.post('/api/lists', { name: 'Old', store_ids: [s1.id] })).json;
    expectJson(await client.patch(`/api/lists/${list.id}`, { name: 'New', store_ids: [s2.id, s2.id] }), 500, { error: 'Internal server error' });
    expect((await listRow(list.id))!.name).toBe('Old');
    expect((await db()`SELECT store_id FROM list_stores WHERE list_id = ${list.id}`).map((r: any) => r.store_id)).toEqual([s1.id]);
  });

  parityTest('is_archived via PATCH archives without archived_at and can unarchive', async () => {
    const { client } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    expectJson(await client.patch(`/api/lists/${list.id}`, { is_archived: true }), 200, { ok: true });
    let row = await listRow(list.id);
    expect([row!.is_archived, row!.archived_at]).toEqual([1, null]);
    expect(await listIds(client)).toEqual([]);
    const archived = await client.get('/api/lists/archived');
    // archived_at falls back to updated_at.
    expectJson(archived, 200, [{
      id: list.id, name: 'L', emoji: '🛒', total_items: 0, checked_items: 0,
      archived_at: row!.updated_at.toISOString(),
    }]);
    expectJson(await client.patch(`/api/lists/${list.id}`, { is_archived: false }), 200, { ok: true });
    row = await listRow(list.id);
    expect(row!.is_archived).toBe(0);
    expect(await listIds(client)).toEqual([list.id]);
  });

  parityTest('unarchiving keeps the old archived_at', async () => {
    const { client } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    expectJson(await client.post(`/api/lists/${list.id}/archive`), 200, { ok: true });
    const archivedAt = (await listRow(list.id))!.archived_at;
    expect(archivedAt).toBeInstanceOf(Date);
    expectJson(await client.patch(`/api/lists/${list.id}`, { is_archived: false }), 200, { ok: true });
    const row = await listRow(list.id);
    expect([row!.is_archived, row!.archived_at]).toEqual([0, archivedAt]);
  });

  parityTest('nothing to update', async () => {
    const { client } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    expectJson(await client.patch(`/api/lists/${list.id}`, {}), 400, { error: 'No fields to update' });
    expectJson(await client.patch(`/api/lists/${list.id}`, { foo: 1, sort_order: 3 }), 400, { error: 'No fields to update' });
  });

  parityTest('validation errors (after the ownership check)', async () => {
    const { client } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    expectJson(await client.patch(`/api/lists/${list.id}`, { name: '', is_archived: 'yes', store: 5 }), 400, {
      error: 'Validation failed',
      details: {
        name: ['Too small: expected string to have >=1 characters'],
        store: ['Invalid input: expected string, received number'],
        is_archived: ['Invalid input: expected boolean, received string'],
      },
    });
    expectJson(await client.patch(`/api/lists/${list.id}`, { name: 'x'.repeat(101), emoji: '123456789', store_ids: [1] }), 400, {
      error: 'Validation failed',
      details: {
        name: ['Too big: expected string to have <=100 characters'],
        emoji: ['Too big: expected string to have <=8 characters'],
        store_ids: ['Invalid input: expected string, received number'],
      },
    });
    expectJson(await client.patch(`/api/lists/${list.id}`, undefined, { body: '{' }), 400, { error: 'Invalid JSON' });
  });

  parityTest('another household\'s or an unknown list is 404, checked before the body', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const foreign = await createList(b.client, { name: 'Foreign' });
    expectJson(await a.client.patch(`/api/lists/${foreign.id}`, { name: 'Hacked' }), 404, { error: 'Not found' });
    expectJson(await a.client.patch(`/api/lists/${foreign.id}`, undefined, { body: '{' }), 404, { error: 'Not found' });
    expectJson(await a.client.patch(`/api/lists/${NIL}`, { name: 'x' }), 404, { error: 'Not found' });
    expect((await listRow(foreign.id))!.name).toBe('Foreign');
  });

  parityTest('a member (non-admin) may update a list the admin created', async () => {
    const admin = await newHouseholdUser();
    const member = await newMember(admin.household);
    const list = await createList(admin.client, { name: 'L' });
    expectJson(await member.client.patch(`/api/lists/${list.id}`, { name: 'M' }), 200, { ok: true });
    expect((await listRow(list.id))!.name).toBe('M');
  });
}, { modes: DB_MODES });

// ---- DELETE /api/lists/:id -----------------------------------------------------------

parityDescribe('DELETE /api/lists/:id', () => {
  parityTest('deletes the list, its items and store links; history stays', async () => {
    const { client, household } = await newHouseholdUser();
    const s = await createStore(client, 'Aldi');
    const list = (await client.post('/api/lists', { name: 'L', store_ids: [s.id] })).json;
    const item = await addItem(client, list.id, { name: 'Milch' });
    expectJson(await client.delete(`/api/lists/${list.id}`), 200, { ok: true });
    expect(await listRow(list.id)).toBeUndefined();
    expect(await db()`SELECT id FROM items WHERE id = ${item.id}`).toEqual([]);
    expect(await db()`SELECT list_id FROM list_stores WHERE list_id = ${list.id}`).toEqual([]);
    expect((await db()`SELECT name FROM item_history WHERE household_id = ${household.id}`).map((r: any) => r.name)).toEqual(['Milch']);
    expect(await listIds(client)).toEqual([]);
    // Deleting again: 404.
    expectJson(await client.delete(`/api/lists/${list.id}`), 404, { error: 'Not found' });
  });

  parityTest('archived lists can be deleted too', async () => {
    const { client } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    await client.post(`/api/lists/${list.id}/archive`);
    expectJson(await client.delete(`/api/lists/${list.id}`), 200, { ok: true });
    expectJson(await client.get('/api/lists/archived'), 200, []);
  });

  parityTest('another household\'s or an unknown list is 404 and untouched', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const foreign = await createList(b.client, { name: 'Foreign' });
    expectJson(await a.client.delete(`/api/lists/${foreign.id}`), 404, { error: 'Not found' });
    expectJson(await a.client.delete(`/api/lists/${NIL}`), 404, { error: 'Not found' });
    expect(await listRow(foreign.id)).toBeDefined();
  });

  parityTest('a member (non-admin) may delete', async () => {
    const admin = await newHouseholdUser();
    const member = await newMember(admin.household);
    const list = await createList(admin.client, { name: 'L' });
    expectJson(await member.client.delete(`/api/lists/${list.id}`), 200, { ok: true });
    expect(await listRow(list.id)).toBeUndefined();
  });
}, { modes: DB_MODES });

// ---- POST /api/lists/:id/archive and GET /api/lists/archived ----------------------

parityDescribe('archive', () => {
  parityTest('archives: hidden from GET /api/lists, listed with counts, items kept', async () => {
    const { client } = await newHouseholdUser();
    const keep = await createList(client, { name: 'Keep' });
    const list = await createList(client, { name: 'Done', emoji: '✅' });
    const i1 = await addItem(client, list.id, { name: 'Milch' });
    await addItem(client, list.id, { name: 'Brot' });
    await client.patch(`/api/lists/${list.id}/items/${i1.id}`, { is_checked: true });

    const before = Date.now();
    expectJson(await client.post(`/api/lists/${list.id}/archive`), 200, { ok: true });
    const row = await listRow(list.id);
    expect(row!.is_archived).toBe(1);
    expect(row!.archived_at).toBeInstanceOf(Date);
    expect(Math.abs(row!.archived_at.getTime() - before)).toBeLessThan(5000);

    expect(await listIds(client)).toEqual([keep.id]);
    expectJson(await client.get('/api/lists/archived'), 200, [{
      id: list.id, name: 'Done', emoji: '✅', total_items: 2, checked_items: 1,
      archived_at: row!.archived_at.toISOString(),
    }]);
    // Items of an archived list are still readable.
    const items = await client.get(`/api/lists/${list.id}/items`);
    expect(items.status).toBe(200);
    expect(items.json[0].items.map((i: any) => [i.name, i.is_checked])).toEqual([['Milch', true], ['Brot', false]]);
  });

  parityTest('archiving again moves archived_at; archived lists newest first', async () => {
    const { client } = await newHouseholdUser();
    const a = await createList(client, { name: 'A' });
    const b = await createList(client, { name: 'B' });
    const c = await createList(client, { name: 'C' });
    await client.post(`/api/lists/${a.id}/archive`);
    await client.post(`/api/lists/${b.id}/archive`);
    await client.patch(`/api/lists/${c.id}`, { is_archived: true }); // archived_at NULL → uses updated_at
    // DB writes: the API stamps archived_at/updated_at with NOW() at second precision.
    await db()`UPDATE lists SET archived_at = '2026-01-01 10:00:00' WHERE id = ${a.id}`;
    await db()`UPDATE lists SET archived_at = '2026-01-01 12:00:00' WHERE id = ${b.id}`;
    await db()`UPDATE lists SET updated_at = '2026-01-01 11:00:00' WHERE id = ${c.id}`;
    const res = await client.get('/api/lists/archived');
    expectJson(res, 200, [
      { id: b.id, name: 'B', emoji: '🛒', total_items: 0, checked_items: 0, archived_at: '2026-01-01T12:00:00.000Z' },
      { id: c.id, name: 'C', emoji: '🛒', total_items: 0, checked_items: 0, archived_at: '2026-01-01T11:00:00.000Z' },
      { id: a.id, name: 'A', emoji: '🛒', total_items: 0, checked_items: 0, archived_at: '2026-01-01T10:00:00.000Z' },
    ]);
    // Archiving an already archived list succeeds and re-stamps archived_at.
    expectJson(await client.post(`/api/lists/${a.id}/archive`), 200, { ok: true });
    expect((await client.get('/api/lists/archived')).json.map((l: any) => l.id)).toEqual([a.id, b.id, c.id]);
  });

  parityTest('archived lists of another household are not shown', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const lb = await createList(b.client, { name: 'B' });
    await b.client.post(`/api/lists/${lb.id}/archive`);
    expectJson(await a.client.get('/api/lists/archived'), 200, []);
  });

  parityTest('another household\'s or an unknown list is 404', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const foreign = await createList(b.client, { name: 'Foreign' });
    expectJson(await a.client.post(`/api/lists/${foreign.id}/archive`), 404, { error: 'Not found' });
    expectJson(await a.client.post(`/api/lists/${NIL}/archive`), 404, { error: 'Not found' });
    expect((await listRow(foreign.id))!.is_archived).toBe(0);
  });

  parityTest('the body is ignored (even invalid JSON)', async () => {
    const { client } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    expectJson(await client.post(`/api/lists/${list.id}/archive`, undefined, { body: 'garbage' }), 200, { ok: true });
  });
}, { modes: DB_MODES });

// ---- POST /api/lists/:id/clear -------------------------------------------------------

parityDescribe('POST /api/lists/:id/clear', () => {
  parityTest('unchecks every item; history and stock untouched', async () => {
    const { client, household } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    const i1 = await addItem(client, list.id, { name: 'Milch', quantity: 2 });
    const i2 = await addItem(client, list.id, { name: 'Brot' });
    await addItem(client, list.id, { name: 'Eier' });
    await client.patch(`/api/lists/${list.id}/items/${i1.id}`, { is_checked: true });
    await client.patch(`/api/lists/${list.id}/items/${i2.id}`, { is_checked: true });
    const historyBefore = await db()`SELECT name, bought_count FROM item_history WHERE household_id = ${household.id} ORDER BY name`;
    const stockBefore = await db()`SELECT name, CAST(quantity AS CHAR) AS q FROM stock WHERE household_id = ${household.id} ORDER BY name`;
    expect(stockBefore).toEqual([{ name: 'Brot', q: '1.00' }, { name: 'Milch', q: '2.00' }]);

    expectJson(await client.post(`/api/lists/${list.id}/clear`), 200, { ok: true });

    const items = await db()`SELECT name, is_checked, checked_by, checked_at FROM items WHERE list_id = ${list.id} ORDER BY name`;
    expect(items).toEqual([
      { name: 'Brot', is_checked: 0, checked_by: null, checked_at: null },
      { name: 'Eier', is_checked: 0, checked_by: null, checked_at: null },
      { name: 'Milch', is_checked: 0, checked_by: null, checked_at: null },
    ]);
    expect(await db()`SELECT name, bought_count FROM item_history WHERE household_id = ${household.id} ORDER BY name`).toEqual(historyBefore);
    expect(await db()`SELECT name, CAST(quantity AS CHAR) AS q FROM stock WHERE household_id = ${household.id} ORDER BY name`).toEqual(stockBefore);
    const lists = await client.get('/api/lists');
    expect([lists.json[0].total_items, lists.json[0].checked_items]).toEqual([3, 0]);
  });

  parityTest('an empty list or an archived list can be cleared', async () => {
    const { client } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    expectJson(await client.post(`/api/lists/${list.id}/clear`), 200, { ok: true });
    await client.post(`/api/lists/${list.id}/archive`);
    expectJson(await client.post(`/api/lists/${list.id}/clear`), 200, { ok: true });
  });

  parityTest('another household\'s or an unknown list is 404 and untouched', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const foreign = await createList(b.client, { name: 'Foreign' });
    const item = await addItem(b.client, foreign.id, { name: 'Milch' });
    await b.client.patch(`/api/lists/${foreign.id}/items/${item.id}`, { is_checked: true });
    expectJson(await a.client.post(`/api/lists/${foreign.id}/clear`), 404, { error: 'Not found' });
    expectJson(await a.client.post(`/api/lists/${NIL}/clear`), 404, { error: 'Not found' });
    expect((await db()`SELECT is_checked FROM items WHERE id = ${item.id}`)[0].is_checked).toBe(1);
  });
}, { modes: DB_MODES });

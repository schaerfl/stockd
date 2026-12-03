// Items, categories, item history and search:
//   GET|POST /api/lists/:id/items, PUT /api/lists/:id/items/order,
//   PATCH|DELETE /api/lists/:id/items/:itemId,
//   GET|POST /api/categories, PATCH /api/categories/:id,
//   GET /api/categories/defaults, POST /api/categories/setup,
//   GET /api/households/me/history, POST /api/items/history,
//   PATCH|DELETE /api/items/history/:id, GET /api/search/items.
// Contract: tests/parity/contract/lists-items.md.

import { afterAll, beforeAll, expect } from 'bun:test';
import {
  DB_MODES,
  ParityClient,
  type HouseholdUser,
  type ParityResponse,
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
  openWs,
  parityDescribe,
  parityTest,
  securityHeaders,
  uuidV4,
} from './support';

// ---- helpers ----------------------------------------------------------------

function expectJson(res: ParityResponse, status: number, body: unknown): void {
  expect({ status: res.status, body: res.json }).toEqual({ status, body });
  expectHeaders(res, jsonHeaders());
}

/** GET /api/categories with a household answers `application/json` without charset. */
function expectCategoriesJson(res: ParityResponse, body: unknown): void {
  expect({ status: res.status, body: res.json }).toEqual({ status: 200, body });
  expectHeaders(res, { ...securityHeaders(), 'content-type': 'application/json' });
}

const v = (details: unknown) => ({ error: 'Validation failed', details });
const NIL = '00000000-0000-4000-8000-000000000000';
/** MySQL UUID() output: version 1, lower-case. */
const UUID_V1_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-1[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const DEFAULT_CATEGORIES = [
  { id: 'cat-produce', name: 'Produce', emoji: '🥦', sort_order: 1 },
  { id: 'cat-dairy', name: 'Dairy & Eggs', emoji: '🧈', sort_order: 2 },
  { id: 'cat-meat', name: 'Meat & Fish', emoji: '🍖', sort_order: 3 },
  { id: 'cat-bakery', name: 'Bakery', emoji: '🥐', sort_order: 4 },
  { id: 'cat-frozen', name: 'Frozen', emoji: '🧊', sort_order: 5 },
  { id: 'cat-beverages', name: 'Beverages', emoji: '🧃', sort_order: 6 },
  { id: 'cat-snacks', name: 'Snacks', emoji: '🍪', sort_order: 7 },
  { id: 'cat-personal-care', name: 'Personal Care', emoji: '🧴', sort_order: 8 },
  { id: 'cat-cleaning', name: 'Cleaning', emoji: '🧹', sort_order: 9 },
  { id: 'cat-other', name: 'Other', emoji: '🛒', sort_order: 99 },
];

async function addItem(client: ParityClient, listId: string, body: Record<string, unknown>): Promise<{ id: string }> {
  const res = await client.post(`/api/lists/${listId}/items`, body);
  if (res.status !== 201) throw new Error(`add item: ${res.status} ${res.text}`);
  return res.json;
}

async function patchItem(client: ParityClient, listId: string, itemId: string, body: Record<string, unknown>): Promise<void> {
  const res = await client.patch(`/api/lists/${listId}/items/${itemId}`, body);
  if (res.status !== 200) throw new Error(`patch item: ${res.status} ${res.text}`);
}

async function createStore(client: ParityClient, name: string): Promise<{ id: string; name: string }> {
  const res = await client.post('/api/stores', { name });
  if (res.status !== 201) throw new Error(`create store: ${res.status} ${res.text}`);
  return res.json;
}

async function createCategory(client: ParityClient, name: string, emoji = '🏷️'): Promise<{ id: string; sort_order: number }> {
  const res = await client.post('/api/categories', { name, emoji });
  if (res.status !== 201) throw new Error(`create category: ${res.status} ${res.text}`);
  return res.json;
}

/** POST /api/categories/setup and return the household's categories by name. */
async function setupCategories(client: ParityClient, cats: { id: string; name: string }[]): Promise<Record<string, string>> {
  const res = await client.post('/api/categories/setup', { categories: cats });
  if (res.status !== 201) throw new Error(`setup categories: ${res.status} ${res.text}`);
  const list = await client.get('/api/categories');
  return Object.fromEntries(list.json.map((c: any) => [c.name, c.id]));
}

async function postHistory(client: ParityClient, body: Record<string, unknown>): Promise<ParityResponse> {
  const res = await client.post('/api/items/history', body);
  if (res.status !== 201) throw new Error(`create history: ${res.status} ${res.text}`);
  return res;
}

async function historyRows(householdId: string): Promise<any[]> {
  return db()`SELECT id, name, description, category_id, CAST(quantity AS CHAR) AS quantity, unit, store_id,
                     CAST(price AS CHAR) AS price, bought_count, user_id
              FROM item_history WHERE household_id = ${householdId} ORDER BY name`;
}

async function historyId(householdId: string, name: string): Promise<string> {
  const rows = await db()`SELECT id FROM item_history WHERE household_id = ${householdId} AND name = ${name}`;
  return rows[0].id;
}

async function stockRows(householdId: string): Promise<any[]> {
  return db()`SELECT name, CAST(quantity AS CHAR) AS quantity, unit, category_id FROM stock WHERE household_id = ${householdId} ORDER BY name`;
}

async function itemRow(id: string): Promise<any> {
  const rows = await db()`SELECT id, list_id, category_id, added_by, checked_by, name, CAST(quantity AS CHAR) AS quantity, unit, note,
                                 is_checked, checked_at, sort_order, store_id, CAST(price AS CHAR) AS price
                          FROM items WHERE id = ${id}`;
  return rows[0];
}

/** Flatten GET /api/lists/:id/items into [group id, item name] pairs. */
async function itemOrder(client: ParityClient, listId: string): Promise<[string, string][]> {
  const res = await client.get(`/api/lists/${listId}/items`);
  expect(res.status).toBe(200);
  return res.json.flatMap((g: any) => g.items.map((i: any) => [g.category.id, i.name]));
}

// ---- authentication / household preconditions -------------------------------

parityDescribe('items/categories/history/search: session and household preconditions', () => {
  const id = NIL;
  const routes: [string, string, unknown?][] = [
    ['GET', `/api/lists/${id}/items`],
    ['POST', `/api/lists/${id}/items`, { name: 'x' }],
    ['PUT', `/api/lists/${id}/items/order`, { ids: [id] }],
    ['PATCH', `/api/lists/${id}/items/${id}`, { name: 'x' }],
    ['DELETE', `/api/lists/${id}/items/${id}`],
    ['GET', '/api/categories'],
    ['POST', '/api/categories', { name: 'x', emoji: 'y' }],
    ['PATCH', `/api/categories/${id}`, { name: 'x' }],
    ['GET', '/api/categories/defaults'],
    ['POST', '/api/categories/setup', { categories: [] }],
    ['GET', '/api/households/me/history'],
    ['POST', '/api/items/history', { name: 'x' }],
    ['PATCH', `/api/items/history/${id}`, { name: 'x' }],
    ['DELETE', `/api/items/history/${id}`],
    ['GET', '/api/search/items?q=x'],
  ];

  parityTest('every route is 401 without a session', async () => {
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
    const F: [number, unknown] = [403, { error: 'Forbidden' }];
    const expected: [number, unknown][] = [
      F, F, F, F, F, // items
      [200, []], // GET /api/categories (Response.json: with charset)
      F, F,
      [200, DEFAULT_CATEGORIES], // defaults need no household
      F,
      [200, []], // history
      F, F, F,
      [200, []], // search
    ];
    for (const [n, [method, path, json]] of routes.entries()) {
      const key = `${method} ${path}`;
      const res = await client.request(method, path, json === undefined ? {} : { json });
      expect({ route: key, status: res.status, body: res.json })
        .toEqual({ route: key, status: expected[n][0], body: expected[n][1] });
      expectHeaders(res, jsonHeaders());
    }
  });

  parityTest('unsupported methods are 404 with a session', async () => {
    const { client } = await newHouseholdUser();
    const list = await createList(client);
    for (const [method, path] of [
      ['PUT', `/api/lists/${list.id}/items`],
      ['DELETE', `/api/lists/${list.id}/items`],
      ['POST', `/api/lists/${list.id}/items/order`],
      ['PUT', `/api/lists/${list.id}/items/${NIL}`],
      ['GET', `/api/lists/${list.id}/items/${NIL}`],
      ['PUT', '/api/categories'],
      ['PUT', `/api/categories/${NIL}`],
      ['DELETE', `/api/categories/${NIL}`],
      ['GET', `/api/categories/${NIL}`],
      ['PATCH', '/api/categories/cat-produce'],
      ['POST', '/api/categories/defaults'],
      ['GET', '/api/categories/setup'],
      ['POST', '/api/households/me/history'],
      ['GET', '/api/items/history'],
      ['PUT', `/api/items/history/${NIL}`],
      ['POST', '/api/search/items'],
    ]) {
      const res = await client.request(method, path, method === 'GET' ? {} : { json: { name: 'x' } });
      expect({ route: `${method} ${path}`, status: res.status, body: res.json })
        .toEqual({ route: `${method} ${path}`, status: 404, body: { error: 'Not found' } });
    }
  });
}, { modes: DB_MODES });

// ---- POST /api/lists/:id/items --------------------------------------------------

parityDescribe('POST /api/lists/:id/items', () => {
  parityTest('adds an item with defaults; unit is absent from the response when not sent', async () => {
    const { client, id: userId, household } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    const res = await client.post(`/api/lists/${list.id}/items`, { name: 'Milch' });
    expectJson(res, 201, { id: uuidV4(), list_id: list.id, name: 'Milch', quantity: 1, is_checked: false });
    expect(Object.keys(res.json)).toEqual(['id', 'list_id', 'name', 'quantity', 'is_checked']);
    expect(await itemRow(res.json.id)).toEqual({
      id: res.json.id, list_id: list.id, category_id: null, added_by: userId, checked_by: null, name: 'Milch',
      quantity: '1.00', unit: null, note: null, is_checked: 0, checked_at: null, sort_order: 0, store_id: null, price: '0.00',
    });
    // An item_history row is created at once, bought_count 1.
    expect(await historyRows(household.id)).toEqual([{
      id: uuidV4(), name: 'Milch', description: null, category_id: null, quantity: '1.00', unit: null, store_id: null,
      price: '0.00', bought_count: 1, user_id: userId,
    }]);
  });

  parityTest('all fields; response echoes the request quantity unrounded, DB rounds to 2 decimals', async () => {
    const { client, household } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    const store = await createStore(client, 'Aldi');
    const cats = await setupCategories(client, [{ id: 'cat-dairy', name: 'Milchprodukte' }]);
    const res = await client.post(`/api/lists/${list.id}/items`, {
      name: ' <b>Vollmilch</b> ', quantity: 1.239, unit: ' l ', category_id: cats.Milchprodukte, note: '<i>3,5%</i>',
      store_id: store.id, price: 1.239, is_checked: true, sort_order: 7,
    });
    expectJson(res, 201, { id: uuidV4(), list_id: list.id, name: 'Vollmilch', quantity: 1.239, unit: 'l', is_checked: false });
    expect(Object.keys(res.json)).toEqual(['id', 'list_id', 'name', 'quantity', 'unit', 'is_checked']);
    const row = await itemRow(res.json.id);
    expect([row.name, row.quantity, row.unit, row.category_id, row.note, row.store_id, row.price, row.is_checked, row.sort_order])
      .toEqual(['Vollmilch', '1.24', 'l', cats.Milchprodukte, '3,5%', store.id, '1.24', 0, 0]);
    const hist = await historyRows(household.id);
    expect(hist.map((h) => [h.name, h.quantity, h.unit, h.category_id, h.store_id, h.price]))
      .toEqual([['Vollmilch', '1.24', 'l', cats.Milchprodukte, store.id, '1.24']]);
  });

  parityTest('a quantity below 0.005 is accepted and stored as 0', async () => {
    const { client } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    const res = await client.post(`/api/lists/${list.id}/items`, { name: 'Tiny', quantity: 0.001 });
    expectJson(res, 201, { id: uuidV4(), list_id: list.id, name: 'Tiny', quantity: 0.001, is_checked: false });
    expect((await itemRow(res.json.id)).quantity).toBe('0.00');
    const get = await client.get(`/api/lists/${list.id}/items`);
    expect(get.json[0].items[0].quantity).toBe(0);
  });

  parityTest('sort_order appends: max + 1, starting at 0', async () => {
    const { client } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    const a = await addItem(client, list.id, { name: 'A' });
    const b = await addItem(client, list.id, { name: 'B' });
    await patchItem(client, list.id, b.id, { sort_order: 10 });
    const c = await addItem(client, list.id, { name: 'C' });
    expect([(await itemRow(a.id)).sort_order, (await itemRow(b.id)).sort_order, (await itemRow(c.id)).sort_order]).toEqual([0, 10, 11]);
  });

  parityTest('history: one row per (household, name) compared case- and accent-insensitively; first values stick', async () => {
    const { client, household } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    await addItem(client, list.id, { name: 'Äpfel', quantity: 3, price: 2 });
    const firstId = await historyId(household.id, 'Äpfel');
    await addItem(client, list.id, { name: 'apfel ', quantity: 5, price: 9 });
    // ON DUPLICATE KEY UPDATE name = VALUES(name): the row is renamed, nothing else changes.
    expect(await historyRows(household.id)).toEqual([expect.objectContaining({
      id: firstId, name: 'apfel', quantity: '3.00', price: '2.00', bought_count: 1,
    })]);
    // Both items are on the list.
    expect((await itemOrder(client, list.id)).map((p) => p[1])).toEqual(['Äpfel', 'apfel']);
  });

  parityTest('global default and own categories accepted; foreign/unknown rejected', async () => {
    const { client } = await newHouseholdUser();
    const other = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    const own = await createCategory(client, 'Eigene');
    const foreign = await createCategory(other.client, 'Fremd');
    const res = await client.post(`/api/lists/${list.id}/items`, { name: 'A', category_id: 'cat-produce' });
    expect(res.status).toBe(201);
    expect((await itemRow(res.json.id)).category_id).toBe('cat-produce');
    expect((await client.post(`/api/lists/${list.id}/items`, { name: 'B', category_id: own.id })).status).toBe(201);
    expectJson(await client.post(`/api/lists/${list.id}/items`, { name: 'C', category_id: foreign.id }), 400, { error: 'Invalid category' });
    expectJson(await client.post(`/api/lists/${list.id}/items`, { name: 'C', category_id: 'nope' }), 400, { error: 'Invalid category' });
    expectJson(await client.post(`/api/lists/${list.id}/items`, { name: 'C', category_id: '' }), 400, { error: 'Invalid category' });
    // The category check runs before the store check.
    expectJson(await client.post(`/api/lists/${list.id}/items`, { name: 'C', category_id: 'nope', store_id: NIL }), 400, { error: 'Invalid category' });
    expect((await itemOrder(client, list.id)).map((p) => p[1]).sort()).toEqual(['A', 'B']);
  });

  parityTest('own store accepted; foreign/unknown store rejected', async () => {
    const { client } = await newHouseholdUser();
    const other = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    const own = await createStore(client, 'Aldi');
    const foreign = await createStore(other.client, 'Lidl');
    expect((await client.post(`/api/lists/${list.id}/items`, { name: 'A', store_id: own.id })).status).toBe(201);
    expectJson(await client.post(`/api/lists/${list.id}/items`, { name: 'B', store_id: foreign.id }), 400, { error: 'Invalid store' });
    expectJson(await client.post(`/api/lists/${list.id}/items`, { name: 'B', store_id: NIL }), 400, { error: 'Invalid store' });
  });

  parityTest('validation errors', async () => {
    const { client } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    const p = `/api/lists/${list.id}/items`;
    expectJson(await client.post(p, {}), 400, v({ name: ['Invalid input: expected string, received undefined'] }));
    expectJson(await client.post(p, {
      name: '', quantity: 0, unit: 'x'.repeat(21), category_id: 'x'.repeat(37), note: 'x'.repeat(501), store_id: 'nope', price: -1,
    }), 400, v({
      name: ['Too small: expected string to have >=1 characters'],
      quantity: ['Too small: expected number to be >0'],
      unit: ['Too big: expected string to have <=20 characters'],
      category_id: ['Too big: expected string to have <=36 characters'],
      note: ['Too big: expected string to have <=500 characters'],
      store_id: ['Invalid GUID'],
      price: ['Too small: expected number to be >=0'],
    }));
    expectJson(await client.post(p, { name: 'x'.repeat(201), quantity: 100000, price: 100000 }), 400, v({
      name: ['Too big: expected string to have <=200 characters'],
      quantity: ['Too big: expected number to be <=99999'],
      price: ['Too big: expected number to be <=99999'],
    }));
    expectJson(await client.post(p, { name: 5, quantity: '1', price: '1', unit: null, category_id: null, store_id: null, note: null }), 400, v({
      name: ['Invalid input: expected string, received number'],
      quantity: ['Invalid input: expected number, received string'],
      unit: ['Invalid input: expected string, received null'],
      category_id: ['Invalid input: expected string, received null'],
      note: ['Invalid input: expected string, received null'],
      store_id: ['Invalid input: expected string, received null'],
      price: ['Invalid input: expected number, received string'],
    }));
    expectJson(await client.post(p, { name: 'x', quantity: -1 }), 400, v({ quantity: ['Too small: expected number to be >0'] }));
    expectJson(await client.post(p, undefined, { body: 'nope' }), 400, { error: 'Invalid JSON' });
    // Inclusive upper bounds.
    expectJson(await client.post(p, { name: 'n'.repeat(200), quantity: 99999, price: 99999 }), 201, {
      id: uuidV4(), list_id: list.id, name: 'n'.repeat(200), quantity: 99999, is_checked: false,
    });
  });

  parityTest('another household\'s or an unknown list is 404, before the body is parsed', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const foreign = await createList(b.client, { name: 'F' });
    expectJson(await a.client.post(`/api/lists/${foreign.id}/items`, { name: 'x' }), 404, { error: 'Not found' });
    expectJson(await a.client.post(`/api/lists/${foreign.id}/items`, undefined, { body: '{' }), 404, { error: 'Not found' });
    expectJson(await a.client.post(`/api/lists/${NIL}/items`, { name: 'x' }), 404, { error: 'Not found' });
    expect(await db()`SELECT id FROM items WHERE list_id = ${foreign.id}`).toEqual([]);
  });

  parityTest('items can be added to an archived list', async () => {
    const { client } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    await client.post(`/api/lists/${list.id}/archive`);
    expect((await client.post(`/api/lists/${list.id}/items`, { name: 'x' })).status).toBe(201);
  });
}, { modes: DB_MODES });

// ---- GET /api/lists/:id/items --------------------------------------------------------

parityDescribe('GET /api/lists/:id/items', () => {
  parityTest('empty list', async () => {
    const { client } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    expectJson(await client.get(`/api/lists/${list.id}/items`), 200, []);
  });

  parityTest('full item shape, checked and unchecked', async () => {
    const admin = await newHouseholdUser();
    const member = await newMember(admin.household);
    const list = await createList(admin.client, { name: 'L' });
    const store = await createStore(admin.client, 'Aldi');
    const milk = await addItem(admin.client, list.id, {
      name: 'Milch', quantity: 2.5, unit: 'l', note: 'fettarm', store_id: store.id, price: 1.2, category_id: 'cat-dairy',
    });
    const bread = await addItem(admin.client, list.id, { name: 'Brot', category_id: 'cat-dairy' });
    await patchItem(member.client, list.id, milk.id, { is_checked: true });
    const res = await admin.client.get(`/api/lists/${list.id}/items`);
    expectJson(res, 200, [{
      category: { id: 'cat-dairy', name: 'Dairy & Eggs', emoji: '🧈' },
      items: [
        {
          id: milk.id, name: 'Milch', quantity: 2.5, unit: 'l', note: 'fettarm', store_id: store.id, store_name: 'Aldi',
          price: 1.2, is_checked: true, checked_at: isoTimestamp(), checked_by: member.username, added_by: admin.username,
          sort_order: 0, created_at: isoTimestamp(),
        },
        {
          id: bread.id, name: 'Brot', quantity: 1, unit: null, note: null, store_id: null, store_name: null,
          price: 0, is_checked: false, checked_at: null, checked_by: null, added_by: admin.username,
          sort_order: 1, created_at: isoTimestamp(),
        },
      ],
    }]);
    expect(Object.keys(res.json[0].items[0])).toEqual([
      'id', 'name', 'quantity', 'unit', 'note', 'store_id', 'store_name', 'price', 'is_checked', 'checked_at',
      'checked_by', 'added_by', 'sort_order', 'created_at',
    ]);
  });

  parityTest('groups: uncategorized first, then category sort_order; items by sort_order then created_at', async () => {
    const { client } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    const cats = await setupCategories(client, [
      { id: 'cat-produce', name: 'Obst' }, // sort 1
      { id: 'cat-frozen', name: 'TK' }, // sort 5
    ]);
    const bakery = 'cat-bakery'; // global default, sort 4
    await addItem(client, list.id, { name: 'TK-Pizza', category_id: cats.TK });
    await addItem(client, list.id, { name: 'Brot', category_id: bakery });
    await addItem(client, list.id, { name: 'Apfel', category_id: cats.Obst });
    await addItem(client, list.id, { name: 'Ohne1' });
    const banana = await addItem(client, list.id, { name: 'Banane', category_id: cats.Obst });
    await addItem(client, list.id, { name: 'Ohne2' });
    const res = await client.get(`/api/lists/${list.id}/items`);
    expect(res.json.map((g: any) => g.category)).toEqual([
      { id: 'uncategorized', name: 'Other', emoji: '🛒' },
      { id: cats.Obst, name: 'Obst', emoji: '🥦' },
      { id: bakery, name: 'Bakery', emoji: '🥐' },
      { id: cats.TK, name: 'TK', emoji: '🧊' },
    ]);
    expect(await itemOrder(client, list.id)).toEqual([
      ['uncategorized', 'Ohne1'], ['uncategorized', 'Ohne2'],
      [cats.Obst, 'Apfel'], [cats.Obst, 'Banane'],
      [bakery, 'Brot'],
      [cats.TK, 'TK-Pizza'],
    ]);
    // Moving Banane to sort_order -1 puts it first in its group only.
    await patchItem(client, list.id, banana.id, { sort_order: -1 });
    expect((await itemOrder(client, list.id)).slice(2, 4)).toEqual([[cats.Obst, 'Banane'], [cats.Obst, 'Apfel']]);
  });

  parityTest('equal sort_order falls back to created_at ascending', async () => {
    const { client } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    const a = await addItem(client, list.id, { name: 'A' });
    const b = await addItem(client, list.id, { name: 'B' });
    await patchItem(client, list.id, a.id, { sort_order: 5 });
    await patchItem(client, list.id, b.id, { sort_order: 5 });
    // DB write: the API cannot set created_at (second precision).
    await db()`UPDATE items SET created_at = DATE_SUB(NOW(), INTERVAL 1 HOUR) WHERE id = ${b.id}`;
    expect((await itemOrder(client, list.id)).map((p) => p[1])).toEqual(['B', 'A']);
  });

  parityTest('another household\'s or an unknown list is 404', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const foreign = await createList(b.client, { name: 'F' });
    await addItem(b.client, foreign.id, { name: 'Secret' });
    expectJson(await a.client.get(`/api/lists/${foreign.id}/items`), 404, { error: 'Not found' });
    expectJson(await a.client.get(`/api/lists/${NIL}/items`), 404, { error: 'Not found' });
  });
}, { modes: DB_MODES });

// ---- PATCH /api/lists/:id/items/:itemId ----------------------------------------------

parityDescribe('PATCH /api/lists/:id/items/:itemId', () => {
  parityTest('updates fields (sanitised); null clears unit/note/category/store; history untouched', async () => {
    const { client, household } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    const store = await createStore(client, 'Aldi');
    const item = await addItem(client, list.id, { name: 'Milch', unit: 'l', note: 'n', category_id: 'cat-dairy', store_id: store.id });
    const histBefore = await historyRows(household.id);
    expectJson(await client.patch(`/api/lists/${list.id}/items/${item.id}`, {
      name: ' <b>Hafermilch</b> ', quantity: 2, unit: 'pk', note: ' <i>bio</i> ', price: 0.99, sort_order: 4,
    }), 200, { ok: true });
    let row = await itemRow(item.id);
    expect([row.name, row.quantity, row.unit, row.note, row.price, row.sort_order, row.category_id, row.store_id])
      .toEqual(['Hafermilch', '2.00', 'pk', 'bio', '0.99', 4, 'cat-dairy', store.id]);
    expectJson(await client.patch(`/api/lists/${list.id}/items/${item.id}`, { unit: null, note: null, category_id: null, store_id: null }), 200, { ok: true });
    row = await itemRow(item.id);
    expect([row.unit, row.note, row.category_id, row.store_id]).toEqual([null, null, null, null]);
    expect(await historyRows(household.id)).toEqual(histBefore);
  });

  parityTest('checking off: item, history and stock', async () => {
    const admin = await newHouseholdUser();
    const member = await newMember(admin.household);
    const hh = admin.household.id;
    const list = await createList(admin.client, { name: 'L' });
    const item = await addItem(admin.client, list.id, { name: 'Milch', quantity: 2, unit: 'l', category_id: 'cat-dairy', price: 1.5 });
    const before = Date.now();
    expectJson(await member.client.patch(`/api/lists/${list.id}/items/${item.id}`, { is_checked: true }), 200, { ok: true });
    const row = await itemRow(item.id);
    expect([row.is_checked, row.checked_by, row.price]).toEqual([1, member.id, '1.50']);
    expect(Math.abs(row.checked_at.getTime() - before)).toBeLessThan(5000);
    expect(await historyRows(hh)).toEqual([{
      id: uuidV4(), name: 'Milch', description: null, category_id: 'cat-dairy', quantity: '2.00', unit: 'l', store_id: null,
      price: '1.50', bought_count: 2, user_id: member.id,
    }]);
    expect(await stockRows(hh)).toEqual([{ name: 'Milch', quantity: '2.00', unit: 'l', category_id: 'cat-dairy' }]);

    // Checking an already checked item is no state transition: the stock is not
    // added again and the item keeps its first checker (fixed after the Go port,
    // 2026-12). The history count still goes up (unchanged behaviour).
    expectJson(await admin.client.patch(`/api/lists/${list.id}/items/${item.id}`, { is_checked: true }), 200, { ok: true });
    expect((await itemRow(item.id)).checked_by).toBe(member.id);
    expect((await historyRows(hh))[0].bought_count).toBe(3);
    expect(await stockRows(hh)).toEqual([{ name: 'Milch', quantity: '2.00', unit: 'l', category_id: 'cat-dairy' }]);
  });

  parityTest('checking off together with other fields: history and stock get the pre-update name and quantity', async () => {
    const { client, household } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    const item = await addItem(client, list.id, { name: 'Milch', price: 1 });
    expectJson(await client.patch(`/api/lists/${list.id}/items/${item.id}`, { is_checked: true, quantity: 4, name: 'Hafermilch' }), 200, { ok: true });
    const row = await itemRow(item.id);
    expect([row.name, row.quantity, row.is_checked, row.price]).toEqual(['Hafermilch', '4.00', 1, '1.00']);
    expect((await historyRows(household.id)).map((h) => [h.name, h.quantity, h.bought_count])).toEqual([['Milch', '1.00', 2]]);
    expect(await stockRows(household.id)).toEqual([{ name: 'Milch', quantity: '1.00', unit: null, category_id: null }]);
  });

  parityTest('checking off with a price writes it to the item and history', async () => {
    const { client, household } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    const item = await addItem(client, list.id, { name: 'Brot', price: 1 });
    expectJson(await client.patch(`/api/lists/${list.id}/items/${item.id}`, { is_checked: true, price: 2.345 }), 200, { ok: true });
    expect((await itemRow(item.id)).price).toBe('2.35');
    expect((await historyRows(household.id))[0].price).toBe('2.35');
  });

  parityTest('unchecking subtracts from stock (floored at 0) only when the item really was checked', async () => {
    const { client, household } = await newHouseholdUser();
    const hh = household.id;
    const list = await createList(client, { name: 'L' });
    const item = await addItem(client, list.id, { name: 'Eier', quantity: 3 });
    await patchItem(client, list.id, item.id, { is_checked: true });
    await patchItem(client, list.id, item.id, { quantity: 1 });
    expect(await stockRows(hh)).toEqual([{ name: 'Eier', quantity: '3.00', unit: null, category_id: null }]);

    expectJson(await client.patch(`/api/lists/${list.id}/items/${item.id}`, { is_checked: false }), 200, { ok: true });
    const row = await itemRow(item.id);
    expect([row.is_checked, row.checked_by, row.checked_at]).toEqual([0, null, null]);
    // The current item quantity (1) is subtracted, not the 3 that were added.
    expect((await stockRows(hh))[0].quantity).toBe('2.00');
    // Unchecking an unchecked item changes no stock (fixed after the Go port, 2026-12).
    expectJson(await client.patch(`/api/lists/${list.id}/items/${item.id}`, { is_checked: false }), 200, { ok: true });
    expect((await stockRows(hh))[0].quantity).toBe('2.00');
    // With other fields in the same PATCH, the other fields are applied and the stock stays.
    await patchItem(client, list.id, item.id, { quantity: 0.25, is_checked: false });
    expect((await stockRows(hh))[0].quantity).toBe('2.00');
    expect((await itemRow(item.id)).quantity).toBe('0.25');
    // Check and uncheck again: the subtraction uses the quantity before the update (0.25), floored at 0.
    await patchItem(client, list.id, item.id, { is_checked: true });
    expect((await stockRows(hh))[0].quantity).toBe('2.25');
    await patchItem(client, list.id, item.id, { quantity: 5, is_checked: false });
    expect((await stockRows(hh))[0].quantity).toBe('2.00');
    expect((await itemRow(item.id)).quantity).toBe('5.00');
    await patchItem(client, list.id, item.id, { is_checked: true });
    // The stock was lowered by hand; unchecking cannot go below zero.
    const stock = (await client.get('/api/stock')).json[0];
    expect((await client.patch(`/api/stock/${stock.id}`, { quantity: 1 })).status).toBe(200);
    await patchItem(client, list.id, item.id, { is_checked: false });
    expect((await stockRows(hh))[0].quantity).toBe('0.00');
    // History is bumped by the checks only.
    expect((await historyRows(hh))[0].bought_count).toBe(4);
  });

  parityTest('stock follows transitions: double check adds once, double uncheck and uncheck of a never-checked item change nothing', async () => {
    const { client, household } = await newHouseholdUser();
    const hh = household.id;
    const list = await createList(client, { name: 'L' });
    const item = await addItem(client, list.id, { name: 'Reis', quantity: 2 });
    // Never checked: unchecking does not create or lower anything.
    await patchItem(client, list.id, item.id, { is_checked: false });
    expect(await stockRows(hh)).toEqual([]);
    // A stock row that exists for another reason is left alone too.
    expect((await client.post('/api/stock', { name: 'Reis', quantity: 10 })).status).toBe(201);
    await patchItem(client, list.id, item.id, { is_checked: false });
    expect((await stockRows(hh))[0].quantity).toBe('10.00');
    // Double check adds once.
    await patchItem(client, list.id, item.id, { is_checked: true });
    await patchItem(client, list.id, item.id, { is_checked: true });
    expect((await stockRows(hh))[0].quantity).toBe('12.00');
    // Double uncheck subtracts once.
    await patchItem(client, list.id, item.id, { is_checked: false });
    await patchItem(client, list.id, item.id, { is_checked: false });
    expect((await stockRows(hh))[0].quantity).toBe('10.00');
  });

  parityTest('concurrent checks and unchecks move the stock once per real transition', async () => {
    const { client, household } = await newHouseholdUser();
    const hh = household.id;
    const list = await createList(client, { name: 'L' });
    const item = await addItem(client, list.id, { name: 'Mehl', quantity: 2 });
    const url = `/api/lists/${list.id}/items/${item.id}`;
    const checks = await Promise.all(Array.from({ length: 6 }, () => client.patch(url, { is_checked: true })));
    expect(checks.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect((await stockRows(hh))[0].quantity).toBe('2.00');
    const unchecks = await Promise.all(Array.from({ length: 6 }, () => client.patch(url, { is_checked: false })));
    expect(unchecks.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect((await stockRows(hh))[0].quantity).toBe('0.00');
  });

  parityTest('unchecking without a stock row changes nothing else', async () => {
    const { client, household } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    const item = await addItem(client, list.id, { name: 'Salz' });
    expectJson(await client.patch(`/api/lists/${list.id}/items/${item.id}`, { is_checked: false }), 200, { ok: true });
    expect(await stockRows(household.id)).toEqual([]);
  });

  parityTest('unchecking can auto-replenish onto the household\'s replenish list', async () => {
    const { client, household, username } = await newHouseholdUser();
    const shop = await createList(client, { name: 'Shop' });
    const target = await createList(client, { name: 'Replenish' });
    const item = await addItem(client, shop.id, { name: 'Milch', unit: 'l', category_id: 'cat-dairy' });
    await patchItem(client, shop.id, item.id, { is_checked: true });
    const stockId = (await db()`SELECT id FROM stock WHERE household_id = ${household.id} AND name = 'Milch'`)[0].id;
    expect((await client.patch(`/api/stock/${stockId}`, { min_quantity: 1, target_quantity: 3, auto_replenish: true })).status).toBe(200);
    expect((await client.patch('/api/households/me', { replenish_list_id: target.id })).status).toBe(200);

    expectJson(await client.patch(`/api/lists/${shop.id}/items/${item.id}`, { is_checked: false }), 200, { ok: true });
    // stock 1 - 1 = 0 <= min 1 → top up to target 3.
    const res = await client.get(`/api/lists/${target.id}/items`);
    expectJson(res, 200, [{
      category: { id: 'cat-dairy', name: 'Dairy & Eggs', emoji: '🧈' },
      items: [{
        id: uuidV4(), name: 'Milch', quantity: 3, unit: 'l', note: null, store_id: null, store_name: null, price: 0,
        is_checked: false, checked_at: null, checked_by: null, added_by: username, sort_order: 0, created_at: isoTimestamp(),
      }],
    }]);
  });

  parityTest('no replenish when the replenish list is the item\'s own list: the row is unchecked first', async () => {
    const { client, household } = await newHouseholdUser();
    const list = await createList(client, { name: 'Shop' });
    const item = await addItem(client, list.id, { name: 'Milch' });
    await patchItem(client, list.id, item.id, { is_checked: true });
    const stockId = (await db()`SELECT id FROM stock WHERE household_id = ${household.id} AND name = 'Milch'`)[0].id;
    expect((await client.patch(`/api/stock/${stockId}`, { min_quantity: 1, target_quantity: 3, auto_replenish: true })).status).toBe(200);
    expect((await client.patch('/api/households/me', { replenish_list_id: list.id })).status).toBe(200);

    expectJson(await client.patch(`/api/lists/${list.id}/items/${item.id}`, { is_checked: false }), 200, { ok: true });
    // Stock fell to 0 <= 1, but the item already sits unchecked on the target list: nothing is added.
    expect((await stockRows(household.id))[0].quantity).toBe('0.00');
    const rows = await db()`SELECT id, is_checked FROM items WHERE list_id = ${list.id} AND name = 'Milch'`;
    expect(rows).toEqual([{ id: item.id, is_checked: 0 }]);
  });

  parityTest('nothing to update', async () => {
    const { client } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    const item = await addItem(client, list.id, { name: 'A' });
    expectJson(await client.patch(`/api/lists/${list.id}/items/${item.id}`, {}), 400, { error: 'No fields to update' });
    expectJson(await client.patch(`/api/lists/${list.id}/items/${item.id}`, { checked_by: 'x', list_id: list.id }), 400, { error: 'No fields to update' });
  });

  parityTest('category and store must belong to the household', async () => {
    const { client } = await newHouseholdUser();
    const other = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    const item = await addItem(client, list.id, { name: 'A' });
    const foreignCat = await createCategory(other.client, 'Fremd');
    const foreignStore = await createStore(other.client, 'Lidl');
    const p = `/api/lists/${list.id}/items/${item.id}`;
    expectJson(await client.patch(p, { category_id: foreignCat.id }), 400, { error: 'Invalid category' });
    expectJson(await client.patch(p, { category_id: 'nope', name: 'B' }), 400, { error: 'Invalid category' });
    expectJson(await client.patch(p, { store_id: foreignStore.id }), 400, { error: 'Invalid store' });
    expect((await itemRow(item.id)).name).toBe('A');
    expectJson(await client.patch(p, { category_id: 'cat-snacks' }), 200, { ok: true });
    expect((await itemRow(item.id)).category_id).toBe('cat-snacks');
  });

  parityTest('validation errors', async () => {
    const { client } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    const item = await addItem(client, list.id, { name: 'A' });
    const p = `/api/lists/${list.id}/items/${item.id}`;
    expectJson(await client.patch(p, {
      name: '', quantity: 0, unit: 'x'.repeat(21), category_id: 'x'.repeat(37), note: 'x'.repeat(501), store_id: 'x',
      price: -0.01, is_checked: 'yes', sort_order: 1.5,
    }), 400, v({
      name: ['Too small: expected string to have >=1 characters'],
      quantity: ['Too small: expected number to be >0'],
      unit: ['Too big: expected string to have <=20 characters'],
      category_id: ['Too big: expected string to have <=36 characters'],
      note: ['Too big: expected string to have <=500 characters'],
      store_id: ['Invalid GUID'],
      price: ['Too small: expected number to be >=0'],
      is_checked: ['Invalid input: expected boolean, received string'],
      sort_order: ['Invalid input: expected int, received number'],
    }));
    expectJson(await client.patch(p, { name: null, quantity: null, price: null, is_checked: null, sort_order: '1' }), 400, v({
      name: ['Invalid input: expected string, received null'],
      quantity: ['Invalid input: expected number, received null'],
      price: ['Invalid input: expected number, received null'],
      is_checked: ['Invalid input: expected boolean, received null'],
      sort_order: ['Invalid input: expected number, received string'],
    }));
    expectJson(await client.patch(p, undefined, { body: '[' }), 400, { error: 'Invalid JSON' });
  });

  parityTest('404: another household, another list of the same household, unknown ids; before the body', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const la = await createList(a.client, { name: 'A1' });
    const la2 = await createList(a.client, { name: 'A2' });
    const ia = await addItem(a.client, la.id, { name: 'Mine' });
    const lb = await createList(b.client, { name: 'B' });
    const ib = await addItem(b.client, lb.id, { name: 'Theirs' });
    const nf = { error: 'Not found' };
    expectJson(await a.client.patch(`/api/lists/${lb.id}/items/${ib.id}`, { name: 'x' }), 404, nf);
    expectJson(await a.client.patch(`/api/lists/${lb.id}/items/${ib.id}`, undefined, { body: '{' }), 404, nf);
    expectJson(await a.client.patch(`/api/lists/${la.id}/items/${ib.id}`, { name: 'x' }), 404, nf);
    expectJson(await a.client.patch(`/api/lists/${la2.id}/items/${ia.id}`, { name: 'x' }), 404, nf);
    expectJson(await a.client.patch(`/api/lists/${la.id}/items/${NIL}`, { name: 'x' }), 404, nf);
    expect([(await itemRow(ia.id)).name, (await itemRow(ib.id)).name]).toEqual(['Mine', 'Theirs']);
  });
}, { modes: DB_MODES });

// ---- PUT /api/lists/:id/items/order ---------------------------------------------------

parityDescribe('PUT /api/lists/:id/items/order', () => {
  parityTest('array position becomes sort_order; others keep theirs; foreign ids ignored', async () => {
    const { client } = await newHouseholdUser();
    const other = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    const list2 = await createList(client, { name: 'L2' });
    const a = await addItem(client, list.id, { name: 'A' }); // 0
    const b = await addItem(client, list.id, { name: 'B' }); // 1
    const c = await addItem(client, list.id, { name: 'C' }); // 2
    const elsewhere = await addItem(client, list2.id, { name: 'X' }); // 0 on list2
    const lf = await createList(other.client, { name: 'F' });
    await addItem(other.client, lf.id, { name: 'F0' });
    const foreign = await addItem(other.client, lf.id, { name: 'F1' });

    expectJson(await client.put(`/api/lists/${list.id}/items/order`, { ids: [c.id, elsewhere.id, foreign.id, a.id] }), 200, { ok: true });
    // c → 0, a → 3 (its index in the array, gaps included), b keeps 1.
    const so = async (id: string) => (await itemRow(id)).sort_order;
    expect([await so(a.id), await so(b.id), await so(c.id), await so(elsewhere.id), await so(foreign.id)]).toEqual([3, 1, 0, 0, 1]);
    expect((await itemOrder(client, list.id)).map((p) => p[1])).toEqual(['C', 'B', 'A']);
  });

  parityTest('validation errors (after the list check)', async () => {
    const { client } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    const p = `/api/lists/${list.id}/items/order`;
    expectJson(await client.put(p, {}), 400, v({ ids: ['Invalid input: expected array, received undefined'] }));
    expectJson(await client.put(p, { ids: [] }), 400, v({ ids: ['Too small: expected array to have >=1 items'] }));
    expectJson(await client.put(p, { ids: ['x', NIL] }), 400, v({ ids: ['Invalid GUID'] }));
    expectJson(await client.put(p, { ids: Array.from({ length: 501 }, () => NIL) }), 400, v({ ids: ['Too big: expected array to have <=500 items'] }));
    expectJson(await client.put(p, undefined, { body: 'x' }), 400, { error: 'Invalid JSON' });
  });

  parityTest('another household\'s or an unknown list is 404, before the body', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const lb = await createList(b.client, { name: 'B' });
    const ib = await addItem(b.client, lb.id, { name: 'x' });
    await addItem(b.client, lb.id, { name: 'y' });
    expectJson(await a.client.put(`/api/lists/${lb.id}/items/order`, { ids: [NIL, ib.id] }), 404, { error: 'Not found' });
    expectJson(await a.client.put(`/api/lists/${lb.id}/items/order`, { ids: [] }), 404, { error: 'Not found' });
    expectJson(await a.client.put(`/api/lists/${NIL}/items/order`, { ids: [NIL] }), 404, { error: 'Not found' });
    expect((await itemRow(ib.id)).sort_order).toBe(0);
  });
}, { modes: DB_MODES });

// ---- DELETE /api/lists/:id/items/:itemId ------------------------------------------------

parityDescribe('DELETE /api/lists/:id/items/:itemId', () => {
  parityTest('deletes the item; its history row stays', async () => {
    const { client, household } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    const item = await addItem(client, list.id, { name: 'Milch' });
    const before = await historyRows(household.id);
    expectJson(await client.delete(`/api/lists/${list.id}/items/${item.id}`), 200, { ok: true });
    expect(await itemRow(item.id)).toBeUndefined();
    expect(await historyRows(household.id)).toEqual(before);
    expectJson(await client.get(`/api/lists/${list.id}/items`), 200, []);
  });

  parityTest('re-creates a missing history row from the item before deleting it', async () => {
    const { client, household, id: userId } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    const store = await createStore(client, 'Aldi');
    const item = await addItem(client, list.id, { name: 'Milch' });
    // Renaming does not touch history, so "Hafermilch" has no history row yet.
    await patchItem(client, list.id, item.id, { name: 'Hafermilch', quantity: 2, unit: 'l', price: 1.79, store_id: store.id, category_id: 'cat-dairy' });
    expectJson(await client.delete(`/api/lists/${list.id}/items/${item.id}`), 200, { ok: true });
    expect(await historyRows(household.id)).toEqual([
      { id: uuidV4(), name: 'Hafermilch', description: null, category_id: 'cat-dairy', quantity: '2.00', unit: 'l', store_id: store.id, price: '1.79', bought_count: 1, user_id: userId },
      { id: uuidV4(), name: 'Milch', description: null, category_id: null, quantity: '1.00', unit: null, store_id: null, price: '0.00', bought_count: 1, user_id: userId },
    ]);
  });

  parityTest('unknown, foreign or mismatched ids are 404 "Not found" with no side effect (fixed after the Go port, 2026-12)', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const la = await createList(a.client, { name: 'A1' });
    const la2 = await createList(a.client, { name: 'A2' });
    const ia = await addItem(a.client, la.id, { name: 'Mine' });
    const lb = await createList(b.client, { name: 'B' });
    const ib = await addItem(b.client, lb.id, { name: 'Theirs' });
    const ws = await openWs(a.client);
    expectJson(await a.client.delete(`/api/lists/${lb.id}/items/${ib.id}`), 404, { error: 'Not found' });
    expectJson(await a.client.delete(`/api/lists/${la.id}/items/${ib.id}`), 404, { error: 'Not found' });
    expectJson(await a.client.delete(`/api/lists/${la2.id}/items/${ia.id}`), 404, { error: 'Not found' });
    expectJson(await a.client.delete(`/api/lists/${NIL}/items/${NIL}`), 404, { error: 'Not found' });
    expectJson(await a.client.delete(`/api/lists/${la.id}/items/${ia.id}`), 200, { ok: true });
    // A second delete of the same item is a 404 now.
    expectJson(await a.client.delete(`/api/lists/${la.id}/items/${ia.id}`), 404, { error: 'Not found' });
    expect(await itemRow(ia.id)).toBeUndefined();
    expect(await itemRow(ib.id)).toBeDefined();
    // Only the one real delete was announced; no history row leaked into household A for B's item.
    const messages = await ws.drain();
    await ws.close();
    expect(messages.filter((m: any) => m.type === 'ITEM_DELETED')).toHaveLength(1);
    expect((await historyRows(a.household.id)).map((h) => h.name)).toEqual(['Mine']);
  });
}, { modes: DB_MODES });

// ---- categories -----------------------------------------------------------------------

parityDescribe('GET /api/categories/defaults', () => {
  parityTest('the global default set (English names, fixed ids), the same for every household', async () => {
    const { client } = await newHouseholdUser();
    expectJson(await client.get('/api/categories/defaults'), 200, DEFAULT_CATEGORIES);
  });
}, { modes: DB_MODES });

parityDescribe('GET/POST /api/categories', () => {
  parityTest('a new household has no categories (content-type without charset)', async () => {
    const { client } = await newHouseholdUser();
    expectCategoriesJson(await client.get('/api/categories'), []);
    expectCategoriesJson(await client.get('/api/categories'), []);
  });

  parityTest('creates categories: sort_order 100 for the first, then max + 1', async () => {
    const admin = await newHouseholdUser();
    const member = await newMember(admin.household);
    const res = await member.client.post('/api/categories', { name: ' <b>Getränke</b> ', emoji: '🥤' });
    expectJson(res, 201, { id: uuidV4(), name: 'Getränke', emoji: '🥤', sort_order: 100 });
    const res2 = await admin.client.post('/api/categories', { name: 'Getränke', emoji: '🍺' });
    expectJson(res2, 201, { id: uuidV4(), name: 'Getränke', emoji: '🍺', sort_order: 101 });
    expectCategoriesJson(await admin.client.get('/api/categories'), [
      { id: res.json.id, name: 'Getränke', emoji: '🥤', sort_order: 100 },
      { id: res2.json.id, name: 'Getränke', emoji: '🍺', sort_order: 101 },
    ]);
  });

  parityTest('after setup, a created category goes after the highest cloned sort_order', async () => {
    const { client } = await newHouseholdUser();
    await setupCategories(client, [{ id: 'cat-meat', name: 'Fleisch' }]);
    const res = await client.post('/api/categories', { name: 'X', emoji: 'x' });
    expectJson(res, 201, { id: uuidV4(), name: 'X', emoji: 'x', sort_order: 4 });
  });

  parityTest('another household\'s categories are not listed', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const cb = await createCategory(b.client, 'B only');
    // B's list is cached first (Redis); A must still get its own (empty) list, and vice versa.
    expectCategoriesJson(await b.client.get('/api/categories'), [{ id: cb.id, name: 'B only', emoji: '🏷️', sort_order: 100 }]);
    expectCategoriesJson(await a.client.get('/api/categories'), []);
    expectCategoriesJson(await a.client.get('/api/categories'), []);
    expectCategoriesJson(await b.client.get('/api/categories'), [{ id: cb.id, name: 'B only', emoji: '🏷️', sort_order: 100 }]);
    // A member of B sees B's cached list.
    const mb = await newMember(b.household);
    expectCategoriesJson(await mb.client.get('/api/categories'), [{ id: cb.id, name: 'B only', emoji: '🏷️', sort_order: 100 }]);
  });

  parityTest('validation errors', async () => {
    const { client } = await newHouseholdUser();
    expectJson(await client.post('/api/categories', {}), 400, v({
      name: ['Invalid input: expected string, received undefined'],
      emoji: ['Invalid input: expected string, received undefined'],
    }));
    expectJson(await client.post('/api/categories', { name: '', emoji: '' }), 400, v({
      name: ['Too small: expected string to have >=1 characters'],
      emoji: ['Too small: expected string to have >=1 characters'],
    }));
    expectJson(await client.post('/api/categories', { name: 'x'.repeat(51), emoji: '123456789' }), 400, v({
      name: ['Too big: expected string to have <=50 characters'],
      emoji: ['Too big: expected string to have <=8 characters'],
    }));
    expectJson(await client.post('/api/categories', undefined, { body: '' }), 400, { error: 'Invalid JSON' });
    expectCategoriesJson(await client.get('/api/categories'), []);
  });

  parityTest('query cache: reads are cached for 60 s with Redis, writes invalidate', async () => {
    const { client } = await newHouseholdUser();
    const cat = await createCategory(client, 'Original', '🅰️');
    expectCategoriesJson(await client.get('/api/categories'), [{ id: cat.id, name: 'Original', emoji: '🅰️', sort_order: 100 }]);
    // DB write: simulate a change that bypasses the API's cache invalidation.
    await db()`UPDATE categories SET name = 'Changed in DB' WHERE id = ${cat.id}`;
    const stale = await client.get('/api/categories');
    if (inMode('redis')) {
      expectCategoriesJson(stale, [{ id: cat.id, name: 'Original', emoji: '🅰️', sort_order: 100 }]);
    } else {
      expectCategoriesJson(stale, [{ id: cat.id, name: 'Changed in DB', emoji: '🅰️', sort_order: 100 }]);
    }
    // Any category write drops the household's cache.
    expectJson(await client.patch(`/api/categories/${cat.id}`, { emoji: '🅱️' }), 200, { ok: true });
    expectCategoriesJson(await client.get('/api/categories'), [{ id: cat.id, name: 'Changed in DB', emoji: '🅱️', sort_order: 100 }]);
  });

  parityTest('query cache: every write route of this area invalidates it; list routes and failed writes do not', async () => {
    const { client } = await newHouseholdUser();
    const cat = await createCategory(client, 'C0', '🅰️');
    const list = await createList(client, { name: 'L' });
    const item = await addItem(client, list.id, { name: 'Item' });
    const item2 = await addItem(client, list.id, { name: 'Item2' });
    const hist = (await postHistory(client, { name: 'Hist' })).json.id;
    const spare = await createList(client, { name: 'Spare' });
    await addItem(client, spare.id, { name: 'SpareItem' });
    const redis = inMode('redis');
    let current = 'C0'; // what a cached read returns
    let n = 0;
    const nameOf = (res: ParityResponse) => res.json.find((c: any) => c.id === cat.id).name;

    /**
     * Warm the cache, rename the category behind the API's back (DB write), check the
     * read is stale with Redis, run `write`, then check whether the next read is fresh.
     */
    async function step(label: string, write: () => Promise<ParityResponse>, status: number, invalidates: boolean) {
      expect((await client.get('/api/categories')).status).toBe(200);
      const fresh = `Renamed ${++n}`;
      await db()`UPDATE categories SET name = ${fresh} WHERE id = ${cat.id}`;
      expect({ label, before: nameOf(await client.get('/api/categories')) }).toEqual({ label, before: redis ? current : fresh });
      const res = await write();
      expect({ label, status: res.status }).toEqual({ label, status });
      const after = await client.get('/api/categories');
      const expected = redis && !invalidates ? current : fresh;
      expect({ label, after: nameOf(after) }).toEqual({ label, after: expected });
      current = expected;
      return after;
    }

    let after = await step('POST /api/categories', () => client.post('/api/categories', { name: 'New', emoji: '🆕' }), 201, true);
    expectCategoriesJson(after, [
      { id: cat.id, name: 'Renamed 1', emoji: '🅰️', sort_order: 100 },
      { id: uuidV4(), name: 'New', emoji: '🆕', sort_order: 101 },
    ]);
    after = await step('POST /api/categories/setup', () => client.post('/api/categories/setup', { categories: [{ id: 'cat-produce', name: 'Obst' }] }), 201, true);
    expectCategoriesJson(after, [
      { id: matching(UUID_V1_RE), name: 'Obst', emoji: '🥦', sort_order: 1 },
      { id: cat.id, name: 'Renamed 2', emoji: '🅰️', sort_order: 100 },
      { id: uuidV4(), name: 'New', emoji: '🆕', sort_order: 101 },
    ]);
    await step('PATCH /api/categories/:id', () => client.patch(`/api/categories/${cat.id}`, { emoji: '🅱️' }), 200, true);
    await step('POST items', () => client.post(`/api/lists/${list.id}/items`, { name: 'Item3' }), 201, true);
    await step('PATCH item', () => client.patch(`/api/lists/${list.id}/items/${item.id}`, { quantity: 2 }), 200, true);
    await step('PATCH item check', () => client.patch(`/api/lists/${list.id}/items/${item.id}`, { is_checked: true }), 200, true);
    await step('PATCH item uncheck', () => client.patch(`/api/lists/${list.id}/items/${item.id}`, { is_checked: false }), 200, true);
    await step('PUT items/order', () => client.put(`/api/lists/${list.id}/items/order`, { ids: [item2.id, item.id] }), 200, true);
    await step('DELETE item', () => client.delete(`/api/lists/${list.id}/items/${item2.id}`), 200, true);
    await step('DELETE unknown item (404, nothing changed)', () => client.delete(`/api/lists/${list.id}/items/${NIL}`), 404, false);
    await step('POST history', () => client.post('/api/items/history', { name: 'Hist2' }), 201, true);
    await step('PATCH history', () => client.patch(`/api/items/history/${hist}`, { quantity: 3 }), 200, true);
    await step('DELETE history', () => client.delete(`/api/items/history/${hist}`), 200, true);
    // Not invalidating: list routes, reads, and writes that fail before the write.
    await step('POST /api/lists', () => client.post('/api/lists', { name: 'L2' }), 201, false);
    await step('PATCH /api/lists/:id', () => client.patch(`/api/lists/${list.id}`, { name: 'L1' }), 200, false);
    await step('POST clear', () => client.post(`/api/lists/${list.id}/clear`), 200, false);
    await step('PUT /api/lists/order', () => client.put('/api/lists/order', { ids: [spare.id, list.id] }), 200, false);
    await step('POST archive', () => client.post(`/api/lists/${spare.id}/archive`), 200, false);
    await step('DELETE /api/lists/:id', () => client.delete(`/api/lists/${spare.id}`), 200, false);
    await step('GET items', () => client.get(`/api/lists/${list.id}/items`), 200, false);
    await step('PATCH item no fields', () => client.patch(`/api/lists/${list.id}/items/${item.id}`, {}), 400, false);
    await step('POST category invalid', () => client.post('/api/categories', { name: '' , emoji: 'x' }), 400, false);
  });
}, { modes: DB_MODES });

// ---- Redis query-cache keys (Bun and Go pods share Redis during a rolling deploy) ----

let redisClient: Bun.RedisClient | undefined;
/** Raw client on the backend's Redis (run.sh exports REDIS_URL in redis mode; README: :36379/0). */
function redis(): Bun.RedisClient {
  redisClient ??= new Bun.RedisClient(process.env.REDIS_URL || 'redis://127.0.0.1:36379/0');
  return redisClient;
}

parityDescribe('Redis query cache keys', () => {
  afterAll(() => redisClient?.close());

  parityTest('cache:<household_id>:categories holds the exact response body with TTL 60', async () => {
    const { client, household } = await newHouseholdUser();
    const key = `cache:${household.id}:categories`;
    const cat = await createCategory(client, 'Äpfel & "Birnen"', '🍐');
    expect(await redis().get(key)).toBeNull();
    const res = await client.get('/api/categories');
    expect(res.text).toBe(`[{"id":"${cat.id}","name":"Äpfel & \\"Birnen\\"","emoji":"🍐","sort_order":100}]`);
    expect(await redis().get(key)).toBe(res.text);
    const ttl = await redis().ttl(key);
    expect(ttl).toBeGreaterThanOrEqual(55);
    expect(ttl).toBeLessThanOrEqual(60);
    // A hit serves the stored bytes as they are.
    const again = await client.get('/api/categories');
    expect(again.text).toBe(res.text);
    expectHeaders(again, { ...securityHeaders(), 'content-type': 'application/json' });
    // A hit does not refresh the TTL.
    await redis().expire(key, 30);
    await client.get('/api/categories');
    expect(await redis().ttl(key)).toBeLessThanOrEqual(30);
  });

  parityTest('a value written by another pod is served verbatim', async () => {
    const { client, household } = await newHouseholdUser();
    const key = `cache:${household.id}:categories`;
    // Redis write: stands in for a value cached by another (Bun or Go) pod.
    const planted = '[{"id":"planted","name":"From another pod","emoji":"x","sort_order":7}]';
    await redis().set(key, planted);
    await redis().expire(key, 60);
    const res = await client.get('/api/categories');
    expect(res.text).toBe(planted);
    expectHeaders(res, { ...securityHeaders(), 'content-type': 'application/json' });
  });

  parityTest('a write drops every cache:<household_id>:* key of that household only', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    await createCategory(a.client, 'A');
    expect((await a.client.get('/api/categories')).status).toBe(200);
    expect((await a.client.get('/api/stores')).status).toBe(200);
    expect((await b.client.get('/api/categories')).text).toBe('[]');
    const aCats = `cache:${a.household.id}:categories`;
    const aStores = `cache:${a.household.id}:stores`;
    const bCats = `cache:${b.household.id}:categories`;
    expect(await redis().get(aStores)).toBe('[]');
    expect(await redis().get(bCats)).toBe('[]');
    // Redis write: an unrelated key under A's prefix is dropped too (SCAN MATCH cache:<id>:*).
    await redis().set(`cache:${a.household.id}:other`, 'x');
    await postHistory(a.client, { name: 'x' });
    expect([await redis().get(aCats), await redis().get(aStores), await redis().get(`cache:${a.household.id}:other`)])
      .toEqual([null, null, null]);
    expect(await redis().get(bCats)).toBe('[]');
  });

  parityTest('no household: nothing is cached', async () => {
    const { client } = await newUser();
    expectJson(await client.get('/api/categories'), 200, []);
    expect(await redis().get('cache:null:categories')).toBeNull();
    expect(await redis().get('cache:undefined:categories')).toBeNull();
  });
}, { modes: ['redis'] });

parityDescribe('PATCH /api/categories/:id', () => {
  parityTest('updates name and emoji (sanitised)', async () => {
    const admin = await newHouseholdUser();
    const member = await newMember(admin.household);
    const cat = await createCategory(admin.client, 'Old', '🅰️');
    expectJson(await member.client.patch(`/api/categories/${cat.id}`, { name: ' <b>New</b> ' }), 200, { ok: true });
    expectJson(await member.client.patch(`/api/categories/${cat.id}`, { emoji: '🍕', sort_order: 1 }), 200, { ok: true });
    expectCategoriesJson(await admin.client.get('/api/categories'), [{ id: cat.id, name: 'New', emoji: '🍕', sort_order: 100 }]);
  });

  parityTest('setup-cloned categories (UUID v1 ids) can be renamed', async () => {
    const { client } = await newHouseholdUser();
    const cats = await setupCategories(client, [{ id: 'cat-produce', name: 'Obst' }]);
    expectJson(await client.patch(`/api/categories/${cats.Obst}`, { name: 'Obst & Gemüse' }), 200, { ok: true });
    expectCategoriesJson(await client.get('/api/categories'), [{ id: cats.Obst, name: 'Obst & Gemüse', emoji: '🥦', sort_order: 1 }]);
  });

  parityTest('nothing to update, validation errors', async () => {
    const { client } = await newHouseholdUser();
    const cat = await createCategory(client, 'C');
    const p = `/api/categories/${cat.id}`;
    expectJson(await client.patch(p, {}), 400, { error: 'No fields to update' });
    expectJson(await client.patch(p, { sort_order: 1 }), 400, { error: 'No fields to update' });
    expectJson(await client.patch(p, { name: '', emoji: '123456789' }), 400, v({
      name: ['Too small: expected string to have >=1 characters'],
      emoji: ['Too big: expected string to have <=8 characters'],
    }));
    expectJson(await client.patch(p, { name: 'x'.repeat(51), emoji: '' }), 400, v({
      name: ['Too big: expected string to have <=50 characters'],
      emoji: ['Too small: expected string to have >=1 characters'],
    }));
    expectJson(await client.patch(p, undefined, { body: '{' }), 400, { error: 'Invalid JSON' });
  });

  parityTest('another household\'s or an unknown category is 404, before the body', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const foreign = await createCategory(b.client, 'Theirs');
    expectJson(await a.client.patch(`/api/categories/${foreign.id}`, { name: 'x' }), 404, { error: 'Not found' });
    expectJson(await a.client.patch(`/api/categories/${foreign.id}`, undefined, { body: '{' }), 404, { error: 'Not found' });
    expectJson(await a.client.patch(`/api/categories/${NIL}`, { name: 'x' }), 404, { error: 'Not found' });
    expectCategoriesJson(await b.client.get('/api/categories'), [{ id: foreign.id, name: 'Theirs', emoji: '🏷️', sort_order: 100 }]);
  });
}, { modes: DB_MODES });

parityDescribe('POST /api/categories/setup', () => {
  parityTest('clones the chosen defaults with the given names, keeping emoji and sort_order', async () => {
    const { client } = await newHouseholdUser();
    const res = await client.post('/api/categories/setup', { categories: [
      { id: 'cat-other', name: 'Sonstiges' },
      { id: 'cat-produce', name: 'Obst & Gemüse' },
      { id: 'cat-dairy', name: 'Milchprodukte' },
    ] });
    expectJson(res, 201, { ok: true });
    expectCategoriesJson(await client.get('/api/categories'), [
      { id: matching(UUID_V1_RE), name: 'Obst & Gemüse', emoji: '🥦', sort_order: 1 },
      { id: matching(UUID_V1_RE), name: 'Milchprodukte', emoji: '🧈', sort_order: 2 },
      { id: matching(UUID_V1_RE), name: 'Sonstiges', emoji: '🛒', sort_order: 99 },
    ]);
  });

  parityTest('skips names that exist, ignores unknown ids, does not sanitise, accepts []', async () => {
    const { client } = await newHouseholdUser();
    const existing = await createCategory(client, 'Obst', '🍏');
    expectJson(await client.post('/api/categories/setup', { categories: [] }), 201, { ok: true });
    expectJson(await client.post('/api/categories/setup', { categories: [
      { id: 'cat-produce', name: 'Obst' }, // name exists → skipped
      { id: 'cat-nope', name: 'Ghost' }, // unknown id → nothing
      { id: existing.id, name: 'Copy' }, // household (not global) id → nothing
      { id: 'cat-bakery', name: ' <b>Brot</b> ' }, // stored verbatim
      { id: 'cat-snacks', name: '' }, // empty name allowed
    ] }), 201, { ok: true });
    expectCategoriesJson(await client.get('/api/categories'), [
      { id: matching(UUID_V1_RE), name: ' <b>Brot</b> ', emoji: '🥐', sort_order: 4 },
      { id: matching(UUID_V1_RE), name: '', emoji: '🍪', sort_order: 7 },
      { id: existing.id, name: 'Obst', emoji: '🍏', sort_order: 100 },
    ]);
    // Running the same setup again adds nothing (names now exist).
    expectJson(await client.post('/api/categories/setup', { categories: [{ id: 'cat-bakery', name: ' <b>Brot</b> ' }] }), 201, { ok: true });
    expect((await client.get('/api/categories')).json).toHaveLength(3);
  });

  parityTest('the same default twice under two names gives two categories', async () => {
    const { client } = await newHouseholdUser();
    await client.post('/api/categories/setup', { categories: [{ id: 'cat-frozen', name: 'TK' }, { id: 'cat-frozen', name: 'Eis' }] });
    const res = await client.get('/api/categories');
    expect(res.json.map((c: any) => [c.name, c.sort_order]).sort()).toEqual([['Eis', 5], ['TK', 5]]);
  });

  parityTest('a name over 50 characters is a 500; earlier entries stay inserted', async () => {
    const { client } = await newHouseholdUser();
    const res = await client.post('/api/categories/setup', { categories: [
      { id: 'cat-produce', name: 'Obst' },
      { id: 'cat-dairy', name: 'y'.repeat(51) },
      { id: 'cat-meat', name: 'Fleisch' },
    ] });
    expectJson(res, 500, { error: 'Internal server error' });
    expect((await client.get('/api/categories')).json.map((c: any) => c.name)).toEqual(['Obst']);
  });

  parityTest('validation errors', async () => {
    const { client } = await newHouseholdUser();
    const p = '/api/categories/setup';
    expectJson(await client.post(p, {}), 400, v({ categories: ['Invalid input: expected array, received undefined'] }));
    expectJson(await client.post(p, { categories: [{ id: 'x'.repeat(37), name: 'x'.repeat(101) }, {}] }), 400, v({
      categories: [
        'Too big: expected string to have <=36 characters',
        'Too big: expected string to have <=100 characters',
        'Invalid input: expected string, received undefined',
        'Invalid input: expected string, received undefined',
      ],
    }));
    expectJson(await client.post(p, { categories: Array.from({ length: 51 }, () => ({ id: 'a', name: 'b' })) }), 400,
      v({ categories: ['Too big: expected array to have <=50 items'] }));
    expectJson(await client.post(p, undefined, { body: 'x' }), 400, { error: 'Invalid JSON' });
  });
}, { modes: DB_MODES });

// ---- GET /api/households/me/history ---------------------------------------------------

parityDescribe('GET /api/households/me/history', () => {
  parityTest('shape and order: bought_count DESC', async () => {
    const { client } = await newHouseholdUser();
    const list = await createList(client, { name: 'L' });
    const milk = await addItem(client, list.id, { name: 'Milch', quantity: 2, unit: 'l', category_id: 'cat-dairy' });
    const bread = await addItem(client, list.id, { name: 'Brot' });
    await addItem(client, list.id, { name: 'Salz' });
    await patchItem(client, list.id, milk.id, { is_checked: true });
    await patchItem(client, list.id, milk.id, { is_checked: true });
    await patchItem(client, list.id, bread.id, { is_checked: true });
    const res = await client.get('/api/households/me/history');
    expectJson(res, 200, [
      { id: uuidV4(), name: 'Milch', category_id: 'cat-dairy', category_name: 'Dairy & Eggs', category_emoji: '🧈', quantity: 2, unit: 'l', bought_count: 3, last_bought_at: isoTimestamp() },
      { id: uuidV4(), name: 'Brot', category_id: null, category_name: null, category_emoji: null, quantity: 1, unit: null, bought_count: 2, last_bought_at: isoTimestamp() },
      { id: uuidV4(), name: 'Salz', category_id: null, category_name: null, category_emoji: null, quantity: 1, unit: null, bought_count: 1, last_bought_at: isoTimestamp() },
    ]);
  });

  parityTest('equal bought_count: last_bought_at DESC', async () => {
    const { client, household } = await newHouseholdUser();
    await postHistory(client, { name: 'A' });
    await postHistory(client, { name: 'B' });
    // DB write: last_bought_at has second precision and only check-off moves it.
    await db()`UPDATE item_history SET last_bought_at = DATE_SUB(NOW(), INTERVAL 1 DAY) WHERE household_id = ${household.id} AND name = 'A'`;
    expect((await client.get('/api/households/me/history')).json.map((h: any) => h.name)).toEqual(['B', 'A']);
    await db()`UPDATE item_history SET last_bought_at = DATE_SUB(NOW(), INTERVAL 2 DAY) WHERE household_id = ${household.id} AND name = 'B'`;
    expect((await client.get('/api/households/me/history')).json.map((h: any) => h.name)).toEqual(['A', 'B']);
  });

  parityTest('q is a LIKE %q% filter: case- and accent-insensitive, wildcards not escaped', async () => {
    const { client } = await newHouseholdUser();
    for (const name of ['Äpfel', 'Apfelsaft', 'Milch', '100% Saft', 'a_b']) await postHistory(client, { name });
    const names = async (q: string) =>
      ((await client.get(`/api/households/me/history?q=${encodeURIComponent(q)}`)).json as any[]).map((h) => h.name).sort();
    expect(await names('APFEL')).toEqual(['Apfelsaft', 'Äpfel']);
    expect(await names('äpfel')).toEqual(['Apfelsaft', 'Äpfel']);
    expect(await names('milch')).toEqual(['Milch']);
    expect(await names('mlch')).toEqual([]);
    expect(await names('%')).toEqual(['100% Saft', 'Apfelsaft', 'a_b', 'Milch', 'Äpfel'].sort());
    expect(await names('_')).toEqual(['100% Saft', 'Apfelsaft', 'a_b', 'Milch', 'Äpfel'].sort());
    expect(await names('a_b')).toEqual(['a_b']);
    expect(await names('')).toHaveLength(5);
  });

  parityTest('at most 20 rows', async () => {
    const { client } = await newHouseholdUser();
    for (let i = 0; i < 21; i++) await postHistory(client, { name: `Item ${String(i).padStart(2, '0')}` });
    expect((await client.get('/api/households/me/history')).json).toHaveLength(20);
  });

  parityTest('only the own household', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    await postHistory(b.client, { name: 'Theirs' });
    expectJson(await a.client.get('/api/households/me/history'), 200, []);
  });
}, { modes: DB_MODES });

// ---- POST /api/items/history ------------------------------------------------------------

parityDescribe('POST /api/items/history', () => {
  parityTest('creates a catalog entry', async () => {
    const { client, household, id: userId } = await newHouseholdUser();
    const store = await createStore(client, 'Aldi');
    const res = await client.post('/api/items/history', {
      name: ' <b>Tomaten</b> ', description: ' Dose, <i>passiert</i> ', category_id: 'cat-produce', quantity: 2, unit: 'Dose', store_id: store.id, price: 0.895,
    });
    expectJson(res, 201, { id: uuidV4(), name: 'Tomaten', category_id: 'cat-produce' });
    expect(await historyRows(household.id)).toEqual([{
      id: res.json.id, name: 'Tomaten', description: 'Dose, passiert', category_id: 'cat-produce', quantity: '2.00', unit: 'Dose',
      store_id: store.id, price: '0.90', bought_count: 1, user_id: userId,
    }]);
    const minimal = await client.post('/api/items/history', { name: 'Salz' });
    expectJson(minimal, 201, { id: uuidV4(), name: 'Salz', category_id: null });
    expect((await historyRows(household.id))[0]).toEqual({
      id: minimal.json.id, name: 'Salz', description: null, category_id: null, quantity: '1.00', unit: null, store_id: null,
      price: '0.00', bought_count: 1, user_id: userId,
    });
  });

  parityTest('an existing name (case/accent-insensitive) is overwritten; the response id is not the row id', async () => {
    const { client, household, id: userId } = await newHouseholdUser();
    const first = await postHistory(client, { name: 'Äpfel', description: 'rot', quantity: 3, unit: 'kg', price: 2 });
    const second = await postHistory(client, { name: 'APFEL' });
    expect(second.json).toEqual({ id: uuidV4(), name: 'APFEL', category_id: null });
    expect(second.json.id).not.toBe(first.json.id);
    // Unset optional fields reset to NULL / defaults; bought_count unchanged.
    expect(await historyRows(household.id)).toEqual([{
      id: first.json.id, name: 'APFEL', description: null, category_id: null, quantity: '1.00', unit: null, store_id: null,
      price: '0.00', bought_count: 1, user_id: userId,
    }]);
  });

  parityTest('a foreign or unknown category is 400 "Invalid category", an own or global one is accepted; the store is still not checked (category fixed after the Go port, 2026-12)', async () => {
    const { client, household } = await newHouseholdUser();
    const other = await newHouseholdUser();
    const foreignCat = await createCategory(other.client, 'Fremd');
    const foreignStore = await createStore(other.client, 'Lidl');
    for (const category_id of [foreignCat.id, 'nope', '']) {
      expectJson(await client.post('/api/items/history', { name: 'X', category_id }), 400, { error: 'Invalid category' });
    }
    expect(await historyRows(household.id)).toEqual([]);
    const own = await createCategory(client, 'Eigen');
    expectJson(await client.post('/api/items/history', { name: 'Y', category_id: own.id }), 201, { id: uuidV4(), name: 'Y', category_id: own.id });
    expectJson(await client.post('/api/items/history', { name: 'Z', category_id: 'cat-dairy' }), 201, { id: uuidV4(), name: 'Z', category_id: 'cat-dairy' });
    // Store ownership is not checked (unchanged): any GUID is stored.
    expectJson(await client.post('/api/items/history', { name: 'W', store_id: foreignStore.id }), 201, { id: uuidV4(), name: 'W', category_id: null });
    expect((await historyRows(household.id)).map((r) => [r.name, r.category_id, r.store_id])).toEqual([
      ['W', null, foreignStore.id], ['Y', own.id, null], ['Z', 'cat-dairy', null],
    ]);
  });

  parityTest('validation errors', async () => {
    const { client } = await newHouseholdUser();
    const p = '/api/items/history';
    expectJson(await client.post(p, {}), 400, v({ name: ['Invalid input: expected string, received undefined'] }));
    expectJson(await client.post(p, {
      name: '', description: 'x'.repeat(501), quantity: 0, price: -1, store_id: 'x', category_id: 'x'.repeat(37), unit: 'x'.repeat(21),
    }), 400, v({
      name: ['Too small: expected string to have >=1 characters'],
      description: ['Too big: expected string to have <=500 characters'],
      category_id: ['Too big: expected string to have <=36 characters'],
      quantity: ['Too small: expected number to be >0'],
      unit: ['Too big: expected string to have <=20 characters'],
      store_id: ['Invalid GUID'],
      price: ['Too small: expected number to be >=0'],
    }));
    expectJson(await client.post(p, { name: 'x'.repeat(201), quantity: 100000, price: 100000, description: null }), 400, v({
      name: ['Too big: expected string to have <=200 characters'],
      description: ['Invalid input: expected string, received null'],
      quantity: ['Too big: expected number to be <=99999'],
      price: ['Too big: expected number to be <=99999'],
    }));
    expectJson(await client.post(p, undefined, { body: '{' }), 400, { error: 'Invalid JSON' });
  });
}, { modes: DB_MODES });

// ---- PATCH /api/items/history/:id ----------------------------------------------------------

parityDescribe('PATCH /api/items/history/:id', () => {
  parityTest('updates fields; quantity 0 is allowed here; nulls clear', async () => {
    const { client, household, id: userId } = await newHouseholdUser();
    const store = await createStore(client, 'Aldi');
    const { json: { id } } = await postHistory(client, { name: 'Milch', description: 'd', unit: 'l', store_id: store.id, category_id: 'cat-dairy' });
    expectJson(await client.patch(`/api/items/history/${id}`, {
      name: ' <b>Hafermilch</b> ', description: ' <i>bio</i> ', quantity: 0, unit: 'pk', price: 1.5, bought_count: 9,
    }), 200, { ok: true });
    expect(await historyRows(household.id)).toEqual([{
      id, name: 'Hafermilch', description: 'bio', category_id: 'cat-dairy', quantity: '0.00', unit: 'pk', store_id: store.id,
      price: '1.50', bought_count: 1, user_id: userId,
    }]);
    expectJson(await client.patch(`/api/items/history/${id}`, { description: null, category_id: null, unit: null, store_id: null }), 200, { ok: true });
    expect((await historyRows(household.id))[0]).toEqual(expect.objectContaining({ description: null, category_id: null, unit: null, store_id: null }));
    // GET history shows quantity 0 as 0; search reports it as 1 (Number(q) || 1).
    expect((await client.get('/api/households/me/history')).json[0].quantity).toBe(0);
    const search = await client.get('/api/search/items?q=hafermilch');
    expect(search.json.map((e: any) => [e.name, e.quantity])).toEqual([['Hafermilch', 1]]);
    expect((await client.get('/api/search/items')).json.map((e: any) => [e.name, e.quantity])).toEqual([['Hafermilch', 1]]);
  });

  parityTest('a foreign or unknown category is 400 "Invalid category" and nothing is written (fixed after the Go port, 2026-12)', async () => {
    const { client, household } = await newHouseholdUser();
    const other = await newHouseholdUser();
    const foreignCat = await createCategory(other.client, 'Fremd');
    const own = await createCategory(client, 'Eigen');
    const { json: { id } } = await postHistory(client, { name: 'Milch', unit: 'l' });
    for (const category_id of [foreignCat.id, 'nope', '']) {
      expectJson(await client.patch(`/api/items/history/${id}`, { unit: 'ml', category_id }), 400, { error: 'Invalid category' });
    }
    expect((await historyRows(household.id))[0]).toEqual(expect.objectContaining({ unit: 'l', category_id: null }));
    expectJson(await client.patch(`/api/items/history/${id}`, { category_id: own.id }), 200, { ok: true });
    expectJson(await client.patch(`/api/items/history/${id}`, { category_id: 'cat-dairy' }), 200, { ok: true });
    expectJson(await client.patch(`/api/items/history/${id}`, { category_id: null }), 200, { ok: true });
    expect((await historyRows(household.id))[0].category_id).toBeNull();
  });

  parityTest('renaming onto an existing name (case-insensitive) is a 500', async () => {
    const { client } = await newHouseholdUser();
    await postHistory(client, { name: 'Milch' });
    const { json: { id } } = await postHistory(client, { name: 'Brot' });
    expectJson(await client.patch(`/api/items/history/${id}`, { name: 'MILCH' }), 500, { error: 'Internal server error' });
  });

  parityTest('nothing to update, validation errors', async () => {
    const { client } = await newHouseholdUser();
    const { json: { id } } = await postHistory(client, { name: 'Milch' });
    const p = `/api/items/history/${id}`;
    expectJson(await client.patch(p, {}), 400, { error: 'No fields to update' });
    expectJson(await client.patch(p, {
      name: '', description: 'x'.repeat(501), category_id: 'x'.repeat(37), quantity: -1, unit: 'x'.repeat(21), store_id: 'x', price: -1,
    }), 400, v({
      name: ['Too small: expected string to have >=1 characters'],
      description: ['Too big: expected string to have <=500 characters'],
      category_id: ['Too big: expected string to have <=36 characters'],
      quantity: ['Too small: expected number to be >=0'],
      unit: ['Too big: expected string to have <=20 characters'],
      store_id: ['Invalid GUID'],
      price: ['Too small: expected number to be >=0'],
    }));
    expectJson(await client.patch(p, { name: null, quantity: null, price: null }), 400, v({
      name: ['Invalid input: expected string, received null'],
      quantity: ['Invalid input: expected number, received null'],
      price: ['Invalid input: expected number, received null'],
    }));
    expectJson(await client.patch(p, undefined, { body: '{' }), 400, { error: 'Invalid JSON' });
  });

  parityTest('another household\'s or an unknown entry is 404, before the body', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const { json: { id } } = await postHistory(b.client, { name: 'Theirs' });
    expectJson(await a.client.patch(`/api/items/history/${id}`, { name: 'x' }), 404, { error: 'Not found' });
    expectJson(await a.client.patch(`/api/items/history/${id}`, undefined, { body: '{' }), 404, { error: 'Not found' });
    expectJson(await a.client.patch(`/api/items/history/${NIL}`, { name: 'x' }), 404, { error: 'Not found' });
    expect((await historyRows(b.household.id))[0].name).toBe('Theirs');
  });
}, { modes: DB_MODES });

// ---- DELETE /api/items/history/:id -----------------------------------------------------------

parityDescribe('DELETE /api/items/history/:id', () => {
  parityTest('removes the entry, same-name items on active lists and the stock row; archived lists untouched', async () => {
    const { client, household } = await newHouseholdUser();
    const hh = household.id;
    const l1 = await createList(client, { name: 'L1' });
    const l2 = await createList(client, { name: 'L2' });
    const old = await createList(client, { name: 'Old' });
    const m1 = await addItem(client, l1.id, { name: 'Milch' });
    const m2 = await addItem(client, l2.id, { name: 'milch' }); // same name under the collation
    const m3 = await addItem(client, l2.id, { name: 'Milch' });
    const keep = await addItem(client, l1.id, { name: 'Brot' });
    const archived = await addItem(client, old.id, { name: 'Milch' });
    await client.post(`/api/lists/${old.id}/archive`);
    await patchItem(client, l1.id, m1.id, { is_checked: true });
    expect((await stockRows(hh)).map((s) => s.name)).toEqual(['Milch']);

    const id = await historyId(hh, 'milch');
    expectJson(await client.delete(`/api/items/history/${id}`), 200, { ok: true, removed_from_lists: 3, removed_from_stock: 1 });
    for (const gone of [m1, m2, m3]) expect(await itemRow(gone.id)).toBeUndefined();
    expect(await itemRow(keep.id)).toBeDefined();
    expect(await itemRow(archived.id)).toBeDefined();
    expect(await stockRows(hh)).toEqual([]);
    expect((await historyRows(hh)).map((h) => h.name)).toEqual(['Brot']);
  });

  parityTest('nothing on lists or in stock: zero counts', async () => {
    const { client } = await newHouseholdUser();
    const { json: { id } } = await postHistory(client, { name: 'Solo' });
    expectJson(await client.delete(`/api/items/history/${id}`), 200, { ok: true, removed_from_lists: 0, removed_from_stock: 0 });
    expectJson(await client.delete(`/api/items/history/${id}`), 404, { error: 'Not found' });
  });

  parityTest('another household\'s or an unknown entry is 404; their items stay', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const lb = await createList(b.client, { name: 'B' });
    const ib = await addItem(b.client, lb.id, { name: 'Milch' });
    const la = await createList(a.client, { name: 'A' });
    const ia = await addItem(a.client, la.id, { name: 'Milch' });
    const id = await historyId(b.household.id, 'Milch');
    expectJson(await a.client.delete(`/api/items/history/${id}`), 404, { error: 'Not found' });
    expectJson(await a.client.delete(`/api/items/history/${NIL}`), 404, { error: 'Not found' });
    expect(await itemRow(ib.id)).toBeDefined();
    // Deleting A's own "Milch" never touches B's "Milch".
    expectJson(await a.client.delete(`/api/items/history/${await historyId(a.household.id, 'Milch')}`), 200,
      { ok: true, removed_from_lists: 1, removed_from_stock: 0 });
    expect(await itemRow(ia.id)).toBeUndefined();
    expect(await itemRow(ib.id)).toBeDefined();
  });
}, { modes: DB_MODES });

// ---- GET /api/search/items ---------------------------------------------------------------

parityDescribe('GET /api/search/items', () => {
  // Read-only fixture shared by the ranking tests below.
  let u: HouseholdUser;
  let other: HouseholdUser;
  const ids: Record<string, string> = {};
  let dairy = '';
  let store = '';

  beforeAll(async () => {
    u = await newHouseholdUser();
    other = await newHouseholdUser();
    const c = u.client;
    dairy = (await setupCategories(c, [{ id: 'cat-dairy', name: 'Milchprodukte' }])).Milchprodukte;
    store = (await createStore(c, 'Aldi')).id;
    const a = await createList(c, { name: 'Wocheneinkauf' });
    const b = await createList(c, { name: 'Drogerie', emoji: '🧴' });
    const old = await createList(c, { name: 'Alt' });
    ids.listA = a.id; ids.listB = b.id;
    ids.aepfel = (await addItem(c, a.id, { name: 'Äpfel' })).id;
    ids.apfelsaft = (await addItem(c, a.id, { name: 'Apfelsaft' })).id;
    ids.milchA = (await addItem(c, a.id, { name: 'Milch', quantity: 2, unit: 'l', category_id: dairy, store_id: store, price: 1.15 })).id;
    ids.hafermilch = (await addItem(c, a.id, { name: 'Hafermilch' })).id;
    ids.vollmilch = (await addItem(c, a.id, { name: 'Vollmilch', category_id: dairy })).id;
    ids.kaese = (await addItem(c, a.id, { name: 'Käse' })).id;
    ids.mehl = (await addItem(c, a.id, { name: 'Mehl' })).id;
    ids.milchB = (await addItem(c, b.id, { name: 'Milch' })).id;
    // DB writes: created_at has second precision. Make the order inside the "Milch" group deterministic,
    // and make "Äpfel" the oldest item so creation order disagrees with the name order of the catalog.
    await db()`UPDATE items SET created_at = DATE_SUB(NOW(), INTERVAL 1 HOUR) WHERE id = ${ids.milchB}`;
    await db()`UPDATE items SET created_at = DATE_SUB(NOW(), INTERVAL 2 HOUR) WHERE id = ${ids.aepfel}`;
    await patchItem(c, b.id, ids.milchB, { is_checked: true });
    const zucker = await addItem(c, old.id, { name: 'Zucker' });
    await patchItem(c, old.id, zucker.id, { is_checked: true }); // bought_count 2
    await c.post(`/api/lists/${old.id}/archive`);
    await postHistory(c, { name: 'Tomaten', description: 'Dose, passiert' });
    // Another household with similar names must never leak in.
    const lo = await createList(other.client, { name: 'Other' });
    await addItem(other.client, lo.id, { name: 'Milchreis' });
    await addItem(other.client, lo.id, { name: 'Milch' });
  });

  const names = async (q: string, extra = '') => {
    const res = await u.client.get(`/api/search/items?q=${encodeURIComponent(q)}${extra}`);
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    return (res.json as any[]).map((e) => e.name);
  };

  parityTest('ranking basics: exact before prefix, substring ties keep catalog order, subsequence by length ratio', async () => {
    expect(await names('apfel')).toEqual(['Äpfel', 'Apfelsaft']);
    expect(await names('MILCH')).toEqual(['Milch', 'Hafermilch', 'Vollmilch']);
    expect(await names('el')).toEqual(['Äpfel', 'Apfelsaft', 'Mehl', 'Hafermilch']);
  });

  parityTest('case and umlauts: diacritics are stripped on both sides; "ae" is not "ä"', async () => {
    expect(await names('ÄPFEL')).toEqual(['Äpfel', 'Apfelsaft']);
    expect(await names('kase')).toEqual(['Käse']);
    expect(await names('KÄSE')).toEqual(['Käse']);
    expect(await names('kaese')).toEqual([]);
  });

  parityTest('typos: subsequence matches score by length ratio', async () => {
    expect(await names('mlch')).toEqual(['Milch', 'Vollmilch', 'Hafermilch']);
    expect(await names('zuker')).toEqual(['Zucker']);
    expect(await names('xyz')).toEqual([]);
  });

  parityTest('the description counts at 0.6 of its score', async () => {
    expect(await names('passiert')).toEqual(['Tomaten']);
    expect(await names('dose')).toEqual(['Tomaten']);
  });

  parityTest('the query is trimmed', async () => {
    expect(await names('  milch  ')).toEqual(['Milch', 'Hafermilch', 'Vollmilch']);
  });

  parityTest('entry shape: list occurrences newest first, values from the history row', async () => {
    const res = await u.client.get('/api/search/items?q=milch');
    expect(res.json[0]).toEqual({
      history_id: await historyId(u.household.id, 'Milch'),
      name: 'Milch', description: null, category_id: dairy, category_name: 'Milchprodukte', category_emoji: '🧈',
      // Checking off B's "Milch" overwrote quantity/unit/store/price in history, not the category.
      quantity: 1, unit: null, store_id: null, price: 0,
      lists: [
        { item_id: ids.milchA, list_id: ids.listA, list_name: 'Wocheneinkauf', list_emoji: '🛒', is_checked: false, quantity: 2, unit: 'l' },
        { item_id: ids.milchB, list_id: ids.listB, list_name: 'Drogerie', list_emoji: '🧴', is_checked: true, quantity: 1, unit: null },
      ],
    });
    expect(Object.keys(res.json[0])).toEqual([
      'history_id', 'name', 'description', 'category_id', 'category_name', 'category_emoji', 'quantity', 'unit', 'store_id', 'price', 'lists',
    ]);
    // Archived lists do not count: "Zucker" is history-only.
    const z = await u.client.get('/api/search/items?q=zucker');
    expectJson(z, 200, [{
      history_id: await historyId(u.household.id, 'Zucker'), name: 'Zucker', description: null, category_id: null,
      category_name: null, category_emoji: null, quantity: 1, unit: null, store_id: null, price: 0, lists: [],
    }]);
  });

  parityTest('category_id filter', async () => {
    expect(await names('milch', `&category_id=${dairy}`)).toEqual(['Milch', 'Vollmilch']);
    const res = await u.client.get(`/api/search/items?q=milch&category_id=${dairy}`);
    expect(res.json[0].lists.map((l: any) => l.item_id)).toEqual([ids.milchA]);
    expect(await names('tomaten', `&category_id=${dairy}`)).toEqual([]);
    expect(await names('milch', '&category_id=nope')).toEqual([]);
  });

  parityTest('empty query: full catalog, list items by name then history-only by bought_count', async () => {
    const expected = ['Äpfel', 'Apfelsaft', 'Hafermilch', 'Käse', 'Mehl', 'Milch', 'Vollmilch', 'Zucker', 'Tomaten'];
    expect(await names('')).toEqual(expected);
    expect(await names('   ')).toEqual(expected);
    const res = await u.client.get('/api/search/items');
    expect(res.json.map((e: any) => e.name)).toEqual(expected);
    expect(await names('', `&category_id=${dairy}`)).toEqual(['Milch', 'Vollmilch']);
  });

  parityTest('another household sees only its own entries', async () => {
    const res = await other.client.get('/api/search/items?q=milch');
    expect(res.json.map((e: any) => e.name)).toEqual(['Milch', 'Milchreis']);
    expect(res.json[0].lists).toHaveLength(1);
  });
}, { modes: DB_MODES });

parityDescribe('GET /api/search/items score tiers', () => {
  // Fixture where the score order is (mostly) the reverse of the catalog (name) order, so
  // every tier, the tie rule and the 0.6 description weight are visible.
  let u: HouseholdUser;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    u = await newHouseholdUser();
    const c = u.client;
    const list = await createList(c, { name: 'Tiers' });
    for (const name of ['Ahornmilch', 'Bio Milch', 'Frische Milch', 'Milch', 'Milchreis', 'Mineralwasser leicht', 'Soja\u00a0Milch']) {
      ids[name] = (await addItem(c, list.id, { name })).id;
    }
    // History-only entries scored through their description only.
    await postHistory(c, { name: 'Ziegenkäse', description: 'milch' }); // 1.0 × 0.6 = 0.6
    // History-only exact match that sorts after its prefix match in the catalog.
    await postHistory(c, { name: 'Ahorn' });
    await postHistory(c, { name: 'Quark', description: 'Frische Milch, mager' }); // word prefix 0.8 × 0.6 = 0.48
    // Two spellings that MySQL treats as one name but JS groups apart (F5).
    ids.Aepfel = (await addItem(c, list.id, { name: 'Äpfel', quantity: 3 })).id;
    ids.apfel = (await addItem(c, list.id, { name: 'apfel', quantity: 5 })).id;
    // DB write: created_at has second precision; make 'Äpfel' the older row of the two.
    await db()`UPDATE items SET created_at = DATE_SUB(NOW(), INTERVAL 1 HOUR) WHERE id = ${ids.Aepfel}`;
  });

  const names = async (q: string) => {
    const res = await u.client.get(`/api/search/items?q=${encodeURIComponent(q)}`);
    expect(res.status).toBe(200);
    return (res.json as any[]).map((e) => e.name);
  };

  parityTest('exact 1.0 > prefix 0.9 > word prefix 0.8 > substring 0.7 > description × 0.6 > subsequence', async () => {
    expect(await names('milch')).toEqual([
      'Milch', // exact 1.0
      'Milchreis', // prefix 0.9
      'Bio Milch', // word prefix 0.8 (tie: catalog order)
      'Frische Milch', // word prefix 0.8
      'Soja\u00a0Milch', // word prefix 0.8: NBSP is whitespace for the word split
      'Ahornmilch', // substring 0.7, first in catalog order
      'Ziegenkäse', // description equals q: 0.6
      'Quark', // description word prefix: 0.48
      'Mineralwasser leicht', // subsequence 0.4 + 0.2 × 5/20 = 0.45
    ]);
  });

  parityTest('exact 1.0 beats prefix 0.9 even when the exact entry comes later in the catalog', async () => {
    expect(await names('ahorn')).toEqual(['Ahorn', 'Ahornmilch']);
  });

  parityTest('the query is trimmed with Unicode whitespace (NBSP, U+2003, U+FEFF)', async () => {
    const expected = await names('milch');
    expect(await names('\u00a0milch\u2003')).toEqual(expected);
    expect(await names('\ufeffmilch')).toEqual(expected);
  });

  parityTest('history is matched per JS lower-case name, not per collation', async () => {
    const res = await u.client.get('/api/search/items?q=apfel');
    // One catalog row exists (collation-unique, last spelling "apfel"); it fills only the "apfel" group.
    const hist = await db()`SELECT id, name FROM item_history WHERE household_id = ${u.household.id} AND name = 'apfel'`;
    expect(hist.map((h: any) => h.name)).toEqual(['apfel']);
    expect(res.json.map((e: any) => [e.name, e.history_id, e.quantity, e.lists.map((l: any) => l.item_id)])).toEqual([
      ['apfel', hist[0].id, 3, [ids.apfel]], // history row values (first insert's quantity 3)
      ['Äpfel', null, 1, [ids.Aepfel]], // no history match: defaults
    ]);
  });
}, { modes: DB_MODES });

parityDescribe('GET /api/search/items limits', () => {
  parityTest('at most 50 results for a query, at most 50 history-only rows for an empty query', async () => {
    const { client } = await newHouseholdUser();
    for (let i = 0; i < 51; i++) await postHistory(client, { name: `Item ${String(i).padStart(2, '0')}` });
    expect((await client.get('/api/search/items?q=item')).json).toHaveLength(50);
    expect((await client.get('/api/search/items')).json).toHaveLength(50);
  });
}, { modes: DB_MODES });

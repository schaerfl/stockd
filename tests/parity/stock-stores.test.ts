// Stock and store routes (and the stock side effects of auto-replenish and of
// checking items off a list). Contract:
// tests/parity/contract/stock-stores-templates-receipts-ws-demo.md
// (sections "Stock" and "Stores").

import { expect } from 'bun:test';
import { RedisClient } from 'bun';
import {
  DB_MODES,
  ParityClient,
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
  securityHeaders,
  uuidV4,
} from './support';

// ---- helpers --------------------------------------------------------------

const MISSING_ID = '00000000-0000-4000-8000-000000000000';

/** GET /api/stores answers with a bare `application/json` (no charset). */
const storesHeaders = () => ({ ...securityHeaders(), 'content-type': 'application/json' });

async function mkCategory(client: ParityClient, name: string, emoji = '🧪') {
  const res = await client.post('/api/categories', { name, emoji });
  expect(res.status).toBe(201);
  return res.json as { id: string; name: string; emoji: string; sort_order: number };
}

async function addStock(client: ParityClient, body: Record<string, unknown>) {
  const res = await client.post('/api/stock', body);
  expect(res.status).toBe(201);
  return res.json as { id: string; name: string; quantity: number };
}

async function stockRows(client: ParityClient) {
  const res = await client.get('/api/stock');
  expect(res.status).toBe(200);
  return res.json as any[];
}

async function stockRow(client: ParityClient, name: string) {
  return (await stockRows(client)).find((r) => r.name === name);
}

async function listItems(client: ParityClient, listId: string) {
  const res = await client.get(`/api/lists/${listId}/items`);
  expect(res.status).toBe(200);
  return (res.json as any[]).flatMap((g) => g.items) as any[];
}

async function setReplenishList(client: ParityClient, listId: string | null) {
  const res = await client.patch('/api/households/me', { replenish_list_id: listId });
  expect(res.status).toBe(200);
}

async function addListItem(client: ParityClient, listId: string, body: Record<string, unknown>) {
  const res = await client.post(`/api/lists/${listId}/items`, body);
  expect(res.status).toBe(201);
  return res.json as { id: string };
}

async function patchStock(client: ParityClient, id: string, body: Record<string, unknown>) {
  const res = await client.patch(`/api/stock/${id}`, body);
  expect(res.status).toBe(200);
}

/** Household with a replenish list and one auto-replenishing stock item. */
async function replenishSetup(opts: { name?: string; quantity?: number; min?: number | null; target?: number | null; unit?: string } = {}) {
  const u = await newHouseholdUser();
  const list = await createList(u.client, { name: 'Weekly' });
  await setReplenishList(u.client, list.id);
  const name = opts.name ?? 'Milk';
  const stock = await addStock(u.client, { name, quantity: opts.quantity ?? 5, unit: opts.unit ?? 'l' });
  await patchStock(u.client, stock.id, {
    min_quantity: opts.min === undefined ? 2 : opts.min,
    target_quantity: opts.target === undefined ? 6 : opts.target,
    auto_replenish: true,
  });
  return { ...u, list, stock };
}

// ---- GET /api/stock -------------------------------------------------------

parityDescribe('GET /api/stock', () => {
  parityTest('requires a session', async () => {
    const res = await new ParityClient().get('/api/stock');
    expect(res.status).toBe(401);
    expect(res.json).toEqual({ error: 'Unauthorized' });
    expectHeaders(res, jsonHeaders());
  });

  parityTest('a user without a household gets an empty array', async () => {
    const { client } = await newUser();
    const res = await client.get('/api/stock');
    expect(res.status).toBe(200);
    expect(res.json).toEqual([]);
    expectHeaders(res, jsonHeaders());
  });

  parityTest('an empty household gets an empty array', async () => {
    const { client } = await newHouseholdUser();
    const res = await client.get('/api/stock');
    expect(res.status).toBe(200);
    expect(res.json).toEqual([]);
  });

  parityTest('returns the full row shape with category data and numeric quantities', async () => {
    const { client } = await newHouseholdUser();
    const cat = await mkCategory(client, 'Dairy', '🥛');
    const created = await addStock(client, { name: 'Milk', quantity: 2.5, unit: 'l', category_id: cat.id });
    await patchStock(client, created.id, { target_quantity: 6, min_quantity: 1.5, auto_replenish: true });

    const res = await client.get('/api/stock');
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual([
      {
        id: created.id,
        name: 'Milk',
        quantity: 2.5,
        target_quantity: 6,
        min_quantity: 1.5,
        auto_replenish: true,
        expires_on: null,
        unit: 'l',
        category_id: cat.id,
        category_name: 'Dairy',
        category_emoji: '🥛',
        updated_at: isoTimestamp(),
      },
    ]);
  });

  parityTest('a fresh row has null target/minimum/unit/category and auto_replenish false', async () => {
    const { client } = await newHouseholdUser();
    const created = await addStock(client, { name: 'Salt' });
    expect(await stockRows(client)).toEqual([
      {
        id: created.id,
        name: 'Salt',
        quantity: 1,
        target_quantity: null,
        min_quantity: null,
        auto_replenish: false,
        expires_on: null,
        unit: null,
        category_id: null,
        category_name: null,
        category_emoji: null,
        updated_at: isoTimestamp(),
      },
    ]);
  });

  parityTest('quantities are DECIMAL(8,2): the stored value is rounded to two places', async () => {
    const { client } = await newHouseholdUser();
    const created = await addStock(client, { name: 'Rice', quantity: 2.555 });
    // The POST response echoes the number as sent, the table keeps 2 decimals.
    expect(created.quantity).toBe(2.555);
    expect((await stockRow(client, 'Rice')).quantity).toBe(2.56);
  });

  parityTest('orders by category sort order (uncategorised first), then by name case-insensitively', async () => {
    const { client } = await newHouseholdUser();
    const c1 = await mkCategory(client, 'First');
    const c2 = await mkCategory(client, 'Second');
    // Categories created by hand get sort_order 100, 101 in a fresh household.
    expect([c1.sort_order, c2.sort_order]).toEqual([100, 101]);
    await addStock(client, { name: 'Zebra' });
    await addStock(client, { name: 'Bread', category_id: c2.id });
    await addStock(client, { name: 'butter', category_id: c1.id });
    await addStock(client, { name: 'Apple', category_id: c1.id });
    await addStock(client, { name: 'beta' });
    expect((await stockRows(client)).map((r) => r.name)).toEqual(['beta', 'Zebra', 'Apple', 'butter', 'Bread']);
  });

  parityTest('only the own household is listed, the same name may exist in both households', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const ra = await addStock(a.client, { name: 'Milk', quantity: 3 });
    const rb = await addStock(b.client, { name: 'Milk', quantity: 7 });
    await addStock(b.client, { name: 'Only B' });
    expect((await stockRows(a.client)).map((r) => [r.id, r.name, r.quantity])).toEqual([[ra.id, 'Milk', 3]]);
    expect((await stockRows(b.client)).map((r) => [r.id, r.name, r.quantity])).toEqual([
      [rb.id, 'Milk', 7],
      [expect.any(String), 'Only B', 1],
    ]);
  });

  parityTest('every member of the household sees the same rows', async () => {
    const a = await newHouseholdUser();
    const m = await newMember(a.household);
    const r = await addStock(m.client, { name: 'Tea' });
    expect((await stockRows(a.client)).map((x) => x.id)).toEqual([r.id]);
  });
}, { modes: DB_MODES });

// ---- POST /api/stock ------------------------------------------------------

parityDescribe('POST /api/stock', () => {
  parityTest('requires a session', async () => {
    const res = await new ParityClient().post('/api/stock', { name: 'Milk' });
    expect(res.status).toBe(401);
    expect(res.json).toEqual({ error: 'Unauthorized' });
  });

  parityTest('without a household it is a 400', async () => {
    const { client } = await newUser();
    const res = await client.post('/api/stock', { name: 'Milk' });
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ error: 'Join a household first' });
    expectHeaders(res, jsonHeaders());
  });

  parityTest('creates a row: 201 with id, trimmed name and quantity', async () => {
    const { client } = await newHouseholdUser();
    const res = await client.post('/api/stock', { name: '  Milk  ', quantity: 4, unit: 'l' });
    expect(res.status).toBe(201);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ id: uuidV4(), name: 'Milk', quantity: 4 });
    const row = await stockRow(client, 'Milk');
    expect(row).toMatchObject({ id: res.json.id, quantity: 4, unit: 'l', category_id: null });
  });

  parityTest('quantity defaults to 1 and the unit and category default to null', async () => {
    const { client } = await newHouseholdUser();
    const res = await client.post('/api/stock', { name: 'Eggs' });
    expect(res.json).toEqual({ id: uuidV4(), name: 'Eggs', quantity: 1 });
    expect(await stockRow(client, 'Eggs')).toMatchObject({ quantity: 1, unit: null, category_id: null });
  });

  parityTest('quantity coercion: 0, null, text and NaN become 1, negatives become 0, numeric text is parsed', async () => {
    const { client } = await newHouseholdUser();
    const cases: [string, unknown, number][] = [
      ['zero', 0, 1],
      ['null', null, 1],
      ['text', 'abc', 1],
      ['empty', '', 1],
      ['negative', -3, 0],
      ['numeric text', '2.5', 2.5],
      ['boolean', true, 1],
    ];
    for (const [name, quantity, expected] of cases) {
      const res = await client.post('/api/stock', { name, quantity });
      expect(res.status).toBe(201);
      expect(res.json.quantity).toBe(expected);
      expect((await stockRow(client, name)).quantity).toBe(expected);
    }
  });

  parityTest('quantity is clamped to the DECIMAL(8,2) maximum 999999.99, Infinity included (Q-S8)', async () => {
    const { client } = await newHouseholdUser();
    const cases: [string, unknown][] = [
      ['huge finite', 1e308],
      ['over the max', 1000000],
      ['infinity text', '1e999'],
    ];
    for (const [name, quantity] of cases) {
      const res = await client.post('/api/stock', { name, quantity });
      expect(res.status).toBe(201);
      expect(res.json.quantity).toBe(999999.99);
      expect((await stockRow(client, name)).quantity).toBe(999999.99);
    }
  });

  parityTest('merging into an existing row caps the sum at 999999.99 instead of overflowing (Q-S8)', async () => {
    const { client } = await newHouseholdUser();
    const first = await addStock(client, { name: 'Milk', quantity: 600000 });
    expect(first.quantity).toBe(600000);
    // 600000 + 600000 = 1_200_000 would overflow DECIMAL(8,2) → 500 before the fix.
    const merged = await client.post('/api/stock', { name: 'Milk', quantity: 600000 });
    expect(merged.status).toBe(201);
    expect(merged.json.quantity).toBe(999999.99);
    expect((await stockRow(client, 'Milk')).quantity).toBe(999999.99);
  });

  parityTest('strings are sanitised: tags stripped, name trimmed, empty unit becomes null', async () => {
    const { client } = await newHouseholdUser();
    const res = await client.post('/api/stock', { name: ' <b>Oat</b> milk ', unit: '', quantity: 1 });
    expect(res.status).toBe(201);
    expect(res.json.name).toBe('Oat milk');
    expect(await stockRow(client, 'Oat milk')).toMatchObject({ unit: null });
  });

  parityTest('a name that is missing, not a string or empty after sanitising is "Name is required"', async () => {
    const { client } = await newHouseholdUser();
    for (const body of [{}, { name: '' }, { name: '   ' }, { name: '<i></i>' }, { name: 5 }, { name: null }, { name: ['a'] }, [], 7, 'text']) {
      const res = await client.post('/api/stock', body);
      expect(res.status).toBe(400);
      expect(res.json).toEqual({ error: 'Name is required' });
      expectHeaders(res, jsonHeaders());
    }
    expect(await stockRows(client)).toEqual([]);
  });

  parityTest('invalid or empty JSON is 400 "Invalid JSON", a JSON null body the validation error (fixed after the Go port, 2026-12)', async () => {
    const { client } = await newHouseholdUser();
    for (const body of ['{not json', '', '{"name":"Milk"']) {
      const res = await client.post('/api/stock', undefined, { body });
      expect(res.status).toBe(400);
      expect(res.json).toEqual({ error: 'Invalid JSON' });
      expectHeaders(res, jsonHeaders());
    }
    const nul = await client.post('/api/stock', null);
    expect(nul.status).toBe(400);
    expect(nul.json).toEqual({ error: 'Validation failed', details: {} });
    expectHeaders(nul, jsonHeaders());
    expect(await stockRows(client)).toEqual([]);
  });

  parityTest('adding an existing name adds to its quantity (case-insensitive), keeps the stored name, fills unit/category only when given', async () => {
    const { client } = await newHouseholdUser();
    const cat = await mkCategory(client, 'Pantry');
    const first = await addStock(client, { name: 'Flour', quantity: 2 });
    const second = await client.post('/api/stock', { name: 'FLOUR', quantity: 1.5, unit: 'kg', category_id: cat.id });
    expect(second.status).toBe(201);
    // Fixed after the Go port (2026-12): the response is the existing row, post-merge.
    expect(second.json).toEqual({ id: first.id, name: 'Flour', quantity: 3.5 });
    expect((await stockRows(client)).map((r) => r.id)).toContain(second.json.id);

    const rows = await stockRows(client);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: first.id, name: 'Flour', quantity: 3.5, unit: 'kg', category_id: cat.id });

    // A third add without unit/category keeps the existing ones.
    await addStock(client, { name: 'flour', quantity: 1 });
    expect(await stockRow(client, 'Flour')).toMatchObject({ quantity: 4.5, unit: 'kg', category_id: cat.id });
  });

  parityTest('an amount in another unit of weight or volume is converted to the unit of the stock', async () => {
    const { client } = await newHouseholdUser();
    for (const [name, have, unit, add, addUnit, sum] of [
      ['Flour', 1, 'kg', 500, 'g', 1.5],
      ['Sugar', 250, 'g', 1, 'kg', 1250],
      ['Milk', 1, 'L', 250, 'ml', 1.25],
      ['Oil', 500, 'ml', 1, 'l', 1500],
    ] as const) {
      await addStock(client, { name, quantity: have, unit });
      await addStock(client, { name, quantity: add, unit: addUnit });
      expect(await stockRow(client, name)).toMatchObject({ quantity: sum, unit });
    }
    // Nothing to convert: the numbers are added and the new unit is kept, as before.
    await addStock(client, { name: 'Eggs', quantity: 6, unit: 'pcs' });
    await addStock(client, { name: 'Eggs', quantity: 1, unit: 'pack' });
    expect(await stockRow(client, 'Eggs')).toMatchObject({ quantity: 7, unit: 'pack' });
  });

  parityTest('checking an item off in another unit and taking it back leaves the stock as it was', async () => {
    const { client } = await newHouseholdUser();
    await addStock(client, { name: 'Flour', quantity: 1, unit: 'kg' });
    const list = (await client.post('/api/lists', { name: 'Shop' })).json;
    const item = await addListItem(client, list.id, { name: 'Flour', quantity: 500, unit: 'g' });
    const url = `/api/lists/${list.id}/items/${item.id}`;
    expect((await client.patch(url, { is_checked: true })).status).toBe(200);
    expect(await stockRow(client, 'Flour')).toMatchObject({ quantity: 1.5, unit: 'kg' });
    expect((await client.patch(url, { is_checked: false })).status).toBe(200);
    expect(await stockRow(client, 'Flour')).toMatchObject({ quantity: 1, unit: 'kg' });
  });

  parityTest('a household name that differs only by accents or case is the same row; another household is independent', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    await addStock(a.client, { name: 'Crème', quantity: 1 });
    await addStock(a.client, { name: 'creme', quantity: 1 });
    await addStock(b.client, { name: 'creme', quantity: 5 });
    expect((await stockRows(a.client)).map((r) => [r.name, r.quantity])).toEqual([['Crème', 2]]);
    expect((await stockRows(b.client)).map((r) => [r.name, r.quantity])).toEqual([['creme', 5]]);
  });

  parityTest('a category id of another household or one that does not exist is 400 "Invalid category" and nothing is stored (fixed after the Go port, 2026-12)', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const foreign = await mkCategory(b.client, 'Foreign', '🛰');
    for (const category_id of [foreign.id, MISSING_ID, 'not-a-category', 5, true, ['x'], {}]) {
      const res = await a.client.post('/api/stock', { name: 'Thing', category_id });
      expect(res.status).toBe(400);
      expect(res.json).toEqual({ error: 'Invalid category' });
    }
    expect(await stockRows(a.client)).toEqual([]);
    // A merge with a foreign category is rejected too and leaves the row alone.
    const row = await addStock(a.client, { name: 'Thing', quantity: 2 });
    const merge = await a.client.post('/api/stock', { name: 'thing', quantity: 1, category_id: foreign.id });
    expect(merge.status).toBe(400);
    expect(merge.json).toEqual({ error: 'Invalid category' });
    expect(await stockRow(a.client, 'Thing')).toMatchObject({ id: row.id, quantity: 2, category_id: null });
  });

  parityTest('an own category is accepted by POST', async () => {
    const { client } = await newHouseholdUser();
    const cat = await mkCategory(client, 'Pantry', '🥫');
    const res = await client.post('/api/stock', { name: 'Thing', category_id: cat.id });
    expect(res.status).toBe(201);
    expect(await stockRow(client, 'Thing')).toMatchObject({ category_id: cat.id, category_name: 'Pantry', category_emoji: '🥫' });
  });

  parityTest('an empty category_id is stored as null', async () => {
    const { client } = await newHouseholdUser();
    await addStock(client, { name: 'Thing', category_id: '' });
    expect(await stockRow(client, 'Thing')).toMatchObject({ category_id: null });
  });
}, { modes: DB_MODES });

// ---- PATCH /api/stock/:id -------------------------------------------------

parityDescribe('PATCH /api/stock/:id', () => {
  parityTest('requires a session', async () => {
    const res = await new ParityClient().patch(`/api/stock/${MISSING_ID}`, { quantity: 1 });
    expect(res.status).toBe(401);
    expect(res.json).toEqual({ error: 'Unauthorized' });
  });

  parityTest('without a household it is a 403 Forbidden', async () => {
    const { client } = await newUser();
    const res = await client.patch(`/api/stock/${MISSING_ID}`, { quantity: 1 });
    expect(res.status).toBe(403);
    expect(res.json).toEqual({ error: 'Forbidden' });
    expectHeaders(res, jsonHeaders());
  });

  parityTest('unknown id and another household\'s id are 404 (checked before the body)', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const foreign = await addStock(b.client, { name: 'Theirs', quantity: 4 });
    for (const id of [MISSING_ID, foreign.id]) {
      const res = await a.client.patch(`/api/stock/${id}`, { quantity: 99 });
      expect(res.status).toBe(404);
      expect(res.json).toEqual({ error: 'Not found' });
      expectHeaders(res, jsonHeaders());
    }
    // A bad body on an unknown id is still a 404.
    const bad = await a.client.patch(`/api/stock/${MISSING_ID}`, undefined, { body: 'nope' });
    expect(bad.status).toBe(404);
    expect((await stockRow(b.client, 'Theirs')).quantity).toBe(4);
  });

  parityTest('a non-uuid id never matches the route', async () => {
    const { client } = await newHouseholdUser();
    const res = await client.patch('/api/stock/abc', { quantity: 1 });
    expect(res.status).toBe(404);
    expect(res.json).toEqual({ error: 'Not found' });
  });

  parityTest('updates the quantity and returns { ok: true }', async () => {
    const { client } = await newHouseholdUser();
    const row = await addStock(client, { name: 'Milk', quantity: 2 });
    const res = await client.patch(`/api/stock/${row.id}`, { quantity: 7.25 });
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ ok: true });
    expect((await stockRow(client, 'Milk')).quantity).toBe(7.25);
  });

  parityTest('updates every supported field at once, ignores unknown fields and never renames', async () => {
    const { client } = await newHouseholdUser();
    const cat = await mkCategory(client, 'Drinks', '🥤');
    const row = await addStock(client, { name: 'Milk', quantity: 2 });
    const res = await client.patch(`/api/stock/${row.id}`, {
      name: 'Renamed',
      quantity: 3,
      target_quantity: 9,
      min_quantity: 2,
      auto_replenish: true,
      expires_on: null,
      unit: 'l',
      category_id: cat.id,
      household_id: 'ignored',
    });
    expect(res.status).toBe(200);
    expect(await stockRows(client)).toEqual([
      {
        id: row.id,
        name: 'Milk',
        quantity: 3,
        target_quantity: 9,
        min_quantity: 2,
        auto_replenish: true,
        expires_on: null,
        unit: 'l',
        category_id: cat.id,
        category_name: 'Drinks',
        category_emoji: '🥤',
        updated_at: isoTimestamp(),
      },
    ]);
  });

  parityTest('numbers are clamped at 0; null clears target and minimum', async () => {
    const { client } = await newHouseholdUser();
    const row = await addStock(client, { name: 'Milk', quantity: 5 });
    await patchStock(client, row.id, { target_quantity: 8, min_quantity: 2 });
    await patchStock(client, row.id, { quantity: -4, target_quantity: -1, min_quantity: -2 });
    expect(await stockRow(client, 'Milk')).toMatchObject({ quantity: 0, target_quantity: 0, min_quantity: 0 });
    await patchStock(client, row.id, { target_quantity: null, min_quantity: null });
    expect(await stockRow(client, 'Milk')).toMatchObject({ target_quantity: null, min_quantity: null });
  });

  parityTest('numeric text is accepted; QUIRK: quantity null or "" is 0', async () => {
    const { client } = await newHouseholdUser();
    const row = await addStock(client, { name: 'Milk', quantity: 5 });
    await patchStock(client, row.id, { quantity: '3.5', target_quantity: '10', min_quantity: '1' });
    expect(await stockRow(client, 'Milk')).toMatchObject({ quantity: 3.5, target_quantity: 10, min_quantity: 1 });
    await patchStock(client, row.id, { quantity: null });
    expect((await stockRow(client, 'Milk')).quantity).toBe(0);
    await patchStock(client, row.id, { quantity: 4 });
    await patchStock(client, row.id, { quantity: '' });
    expect((await stockRow(client, 'Milk')).quantity).toBe(0);
  });

  parityTest('a non-numeric quantity, target or minimum is 400 "Invalid number" and changes nothing', async () => {
    const { client } = await newHouseholdUser();
    const row = await addStock(client, { name: 'Milk', quantity: 5, unit: 'l' });
    const bodies = [
      { quantity: 'abc' },
      { quantity: {} },
      { target_quantity: 'abc' },
      { min_quantity: 'abc' },
      // The valid unit must not be applied when a later field is invalid.
      { unit: 'kg', quantity: 'abc' },
      { unit: 'kg', min_quantity: 'abc' },
    ];
    for (const body of bodies) {
      const res = await client.patch(`/api/stock/${row.id}`, body);
      expect(res.status).toBe(400);
      expect(res.json).toEqual({ error: 'Invalid number' });
      expectHeaders(res, jsonHeaders());
    }
    expect(await stockRow(client, 'Milk')).toMatchObject({ quantity: 5, unit: 'l' });
  });

  parityTest('quantity/target/min are clamped to 999999.99; a non-finite number is still rejected (Q-S8)', async () => {
    const { client } = await newHouseholdUser();
    const s = await addStock(client, { name: 'Flour', quantity: 1 });
    await patchStock(client, s.id, { quantity: 1e308, target_quantity: 1000000, min_quantity: 5e9 });
    expect(await stockRow(client, 'Flour')).toMatchObject({
      quantity: 999999.99,
      target_quantity: 999999.99,
      min_quantity: 999999.99,
    });
    // '1e999' is Infinity: rejected before the clamp, leaving the row unchanged.
    const bad = await client.patch(`/api/stock/${s.id}`, { quantity: '1e999' });
    expect(bad.status).toBe(400);
    expect(bad.json).toEqual({ error: 'Invalid number' });
    expect((await stockRow(client, 'Flour')).quantity).toBe(999999.99);
  });

  parityTest('auto_replenish is truthiness: false, 0, null and "" are off, any other value is on', async () => {
    const { client } = await newHouseholdUser();
    const row = await addStock(client, { name: 'Milk' });
    const cases: [unknown, boolean][] = [
      [true, true],
      [false, false],
      [1, true],
      [0, false],
      ['yes', true],
      ['', false],
      // QUIRK: the string "false" is truthy.
      ['false', true],
      [null, false],
    ];
    for (const [value, expected] of cases) {
      await patchStock(client, row.id, { auto_replenish: value });
      expect((await stockRow(client, 'Milk')).auto_replenish).toBe(expected);
    }
  });

  parityTest('unit can be set and cleared with null', async () => {
    const { client } = await newHouseholdUser();
    const row = await addStock(client, { name: 'Milk', unit: 'l' });
    await patchStock(client, row.id, { unit: 'ml' });
    expect((await stockRow(client, 'Milk')).unit).toBe('ml');
    await patchStock(client, row.id, { unit: null });
    expect((await stockRow(client, 'Milk')).unit).toBeNull();
  });

  parityTest('category can be set to an own one and cleared with null; a foreign or unknown id is 400 "Invalid category" (fixed after the Go port, 2026-12)', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const own = await mkCategory(a.client, 'Own');
    const foreign = await mkCategory(b.client, 'Foreign');
    const row = await addStock(a.client, { name: 'Milk' });
    await patchStock(a.client, row.id, { category_id: own.id });
    expect(await stockRow(a.client, 'Milk')).toMatchObject({ category_id: own.id, category_name: 'Own' });
    for (const category_id of [foreign.id, MISSING_ID, '', 5, true]) {
      const res = await a.client.patch(`/api/stock/${row.id}`, { category_id });
      expect(res.status).toBe(400);
      expect(res.json).toEqual({ error: 'Invalid category' });
    }
    // Nothing was written by the rejected requests (also not the other fields of the same body).
    const mixed = await a.client.patch(`/api/stock/${row.id}`, { quantity: 9, category_id: foreign.id });
    expect(mixed.status).toBe(400);
    expect(await stockRow(a.client, 'Milk')).toMatchObject({ quantity: 1, category_id: own.id, category_name: 'Own' });
    await patchStock(a.client, row.id, { category_id: null });
    expect(await stockRow(a.client, 'Milk')).toMatchObject({ category_id: null, category_name: null });
  });

  parityTest('no updatable field (empty object, unknown fields, undefined) is 400 "No fields to update"', async () => {
    const { client } = await newHouseholdUser();
    const row = await addStock(client, { name: 'Milk' });
    for (const body of [{}, { name: 'x' }, { household_id: 'x' }, []]) {
      const res = await client.patch(`/api/stock/${row.id}`, body);
      expect(res.status).toBe(400);
      expect(res.json).toEqual({ error: 'No fields to update' });
    }
  });

  parityTest('invalid or empty JSON is 400 "Invalid JSON", a JSON null body the validation error (fixed after the Go port, 2026-12)', async () => {
    const { client } = await newHouseholdUser();
    const row = await addStock(client, { name: 'Milk' });
    for (const body of ['{oops', '']) {
      const bad = await client.patch(`/api/stock/${row.id}`, undefined, { body });
      expect(bad.status).toBe(400);
      expect(bad.json).toEqual({ error: 'Invalid JSON' });
    }
    const nul = await client.patch(`/api/stock/${row.id}`, null);
    expect(nul.status).toBe(400);
    expect(nul.json).toEqual({ error: 'Validation failed', details: {} });
    // The 404 check still comes before the body is read.
    const missing = await client.patch(`/api/stock/${MISSING_ID}`, null);
    expect(missing.status).toBe(404);
    expect(await stockRow(client, 'Milk')).toMatchObject({ quantity: 1 });
  });
}, { modes: DB_MODES });

// ---- expires_on ------------------------------------------------------------

parityDescribe('expiry date of a stock row', () => {
  const dateOf = async (client: ParityClient, name = 'Milk') => (await stockRow(client, name)).expires_on;

  parityTest('POST stores it and GET returns the plain day', async () => {
    const { client } = await newHouseholdUser();
    await addStock(client, { name: 'Milk', expires_on: '2027-02-28' });
    expect(await dateOf(client)).toBe('2027-02-28');
  });

  parityTest('anything but a real day is 400 and writes nothing', async () => {
    const { client } = await newHouseholdUser();
    const { id } = await addStock(client, { name: 'Milk', quantity: 2, expires_on: '2027-01-05' });
    for (const bad of ['2027-02-29', '2027-1-5', '05.01.2027', '2027-01-05T00:00:00Z', '0000-01-01', 20270105, true, ['2027-01-05'], {}]) {
      const patch = await client.patch(`/api/stock/${id}`, { quantity: 9, expires_on: bad });
      expect([patch.status, patch.json]).toEqual([400, { error: 'Invalid date' }]);
      const post = await client.post('/api/stock', { name: 'Ham', expires_on: bad });
      expect([post.status, post.json]).toEqual([400, { error: 'Invalid date' }]);
    }
    expect((await client.patch(`/api/stock/${id}`, { expires_on: '' })).status).toBe(400);
    expect(await stockRows(client)).toMatchObject([{ name: 'Milk', quantity: 2, expires_on: '2027-01-05' }]);
  });

  parityTest('PATCH changes and clears it, and leaves it alone when it is not sent', async () => {
    const { client } = await newHouseholdUser();
    const { id } = await addStock(client, { name: 'Milk', quantity: 3 });
    await patchStock(client, id, { expires_on: '2027-01-05' });
    await patchStock(client, id, { quantity: 1 });
    expect(await dateOf(client)).toBe('2027-01-05');
    await patchStock(client, id, { expires_on: null });
    expect(await dateOf(client)).toBeNull();
  });

  parityTest('merging keeps the earlier date', async () => {
    const { client } = await newHouseholdUser();
    await addStock(client, { name: 'Milk' });
    await addStock(client, { name: 'Milk', expires_on: '2027-01-10' });
    expect(await dateOf(client)).toBe('2027-01-10');
    await addStock(client, { name: 'Milk', expires_on: '2027-01-20' });
    await addStock(client, { name: 'Milk' });
    expect(await dateOf(client)).toBe('2027-01-10');
    await addStock(client, { name: 'Milk', expires_on: '2027-01-03' });
    expect(await stockRow(client, 'Milk')).toMatchObject({ quantity: 5, expires_on: '2027-01-03' });
  });

  parityTest('using an item up clears it, so a new pack does not inherit it', async () => {
    const { client } = await newHouseholdUser();
    const { id } = await addStock(client, { name: 'Milk', expires_on: '2027-01-03' });
    await patchStock(client, id, { quantity: 0 });
    expect(await dateOf(client)).toBeNull();
    // Even a date set on an empty row gives way to the next pack.
    await patchStock(client, id, { expires_on: '2027-01-03' });
    await addStock(client, { name: 'Milk', expires_on: '2027-02-01' });
    expect(await dateOf(client)).toBe('2027-02-01');
  });

  parityTest('checking an item off keeps it, unchecking down to nothing clears it', async () => {
    const { client } = await newHouseholdUser();
    const list = await createList(client, { name: 'Weekly' });
    const item = await addListItem(client, list.id, { name: 'Milk', quantity: 2 });
    const { id } = await addStock(client, { name: 'Milk', quantity: 1, expires_on: '2027-01-03' });
    const check = (is_checked: boolean) => client.patch(`/api/lists/${list.id}/items/${item.id}`, { is_checked });
    expect((await check(true)).status).toBe(200);
    expect(await stockRow(client, 'Milk')).toMatchObject({ quantity: 3, expires_on: '2027-01-03' });
    expect((await check(false)).status).toBe(200);
    expect(await stockRow(client, 'Milk')).toMatchObject({ quantity: 1, expires_on: '2027-01-03' });
    await check(true);
    await patchStock(client, id, { quantity: 2 });
    await check(false);
    expect(await stockRow(client, 'Milk')).toMatchObject({ quantity: 0, expires_on: null });
  });
}, { modes: DB_MODES });

// ---- DELETE /api/stock/:id ------------------------------------------------

parityDescribe('DELETE /api/stock/:id', () => {
  parityTest('requires a session', async () => {
    const res = await new ParityClient().delete(`/api/stock/${MISSING_ID}`);
    expect(res.status).toBe(401);
    expect(res.json).toEqual({ error: 'Unauthorized' });
  });

  parityTest('without a household it is a 403 Forbidden', async () => {
    const { client } = await newUser();
    const res = await client.delete(`/api/stock/${MISSING_ID}`);
    expect(res.status).toBe(403);
    expect(res.json).toEqual({ error: 'Forbidden' });
  });

  parityTest('deletes the row and returns { ok: true }', async () => {
    const { client } = await newHouseholdUser();
    const row = await addStock(client, { name: 'Milk' });
    const keep = await addStock(client, { name: 'Tea' });
    const res = await client.delete(`/api/stock/${row.id}`);
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ ok: true });
    expect((await stockRows(client)).map((r) => r.id)).toEqual([keep.id]);
  });

  parityTest('QUIRK: an unknown id is still 200 { ok: true }', async () => {
    const { client } = await newHouseholdUser();
    const res = await client.delete(`/api/stock/${MISSING_ID}`);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true });
  });

  parityTest('another household\'s row is not deleted, the answer is still 200', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const foreign = await addStock(b.client, { name: 'Theirs' });
    const res = await a.client.delete(`/api/stock/${foreign.id}`);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true });
    expect((await stockRows(b.client)).map((r) => r.id)).toEqual([foreign.id]);
  });

  parityTest('a non-uuid id is a 404 from the router', async () => {
    const { client } = await newHouseholdUser();
    const res = await client.delete('/api/stock/abc');
    expect(res.status).toBe(404);
    expect(res.json).toEqual({ error: 'Not found' });
  });
}, { modes: DB_MODES });

// ---- auto-replenish -------------------------------------------------------

parityDescribe('stock auto-replenish', () => {
  parityTest('falling to the minimum adds the item to the replenish list, topped up to the target', async () => {
    const { client, list, household, username } = await replenishSetup({ name: 'Milk', quantity: 5, min: 2, target: 6, unit: 'l' });
    // Switching it on does not add anything: only a quantity change triggers.
    expect(await listItems(client, list.id)).toEqual([]);

    await patchStock(client, (await stockRow(client, 'Milk')).id, { quantity: 1 });
    const res = await client.get(`/api/lists/${list.id}/items`);
    expect(res.json).toEqual([
      {
        category: { id: 'uncategorized', name: 'Other', emoji: '🛒' },
        items: [
          {
            id: uuidV4(),
            name: 'Milk',
            quantity: 5,
            unit: 'l',
            note: null,
            store_id: null,
            store_name: null,
            price: 0,
            is_checked: false,
            checked_at: null,
            checked_by: null,
            added_by: username,
            sort_order: 0,
            created_at: isoTimestamp(),
          },
        ],
      },
    ]);

    // The history entry is written with the replenished quantity and price 0.
    const history = await client.get('/api/households/me/history?q=Milk');
    expect(history.json).toEqual([
      {
        id: uuidV4(),
        name: 'Milk',
        category_id: null,
        category_name: null,
        category_emoji: null,
        quantity: 5,
        unit: 'l',
        bought_count: 1,
        last_bought_at: isoTimestamp(),
      },
    ]);
    expect(household.id).toBeTruthy();
  });

  parityTest('the item takes the category and unit of the stock row and is attributed to the acting member', async () => {
    const a = await newHouseholdUser();
    const m = await newMember(a.household);
    const cat = await mkCategory(a.client, 'Dairy', '🥛');
    const list = await createList(a.client, { name: 'Weekly' });
    await setReplenishList(a.client, list.id);
    const row = await addStock(a.client, { name: 'Butter', quantity: 4, unit: 'Stk', category_id: cat.id });
    await patchStock(a.client, row.id, { min_quantity: 1, target_quantity: 3, auto_replenish: true });
    // The member (not the admin) triggers it.
    await patchStock(m.client, row.id, { quantity: 0 });
    const items = await listItems(a.client, list.id);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ name: 'Butter', quantity: 3, unit: 'Stk', price: 0, is_checked: false, added_by: m.username });
    const grouped = (await a.client.get(`/api/lists/${list.id}/items`)).json;
    expect(grouped[0].category).toEqual({ id: cat.id, name: 'Dairy', emoji: '🥛' });
  });

  parityTest('quantity: at the minimum it fires, above it does not', async () => {
    const u = await newHouseholdUser();
    const list = await createList(u.client, { name: 'Weekly' });
    await setReplenishList(u.client, list.id);
    const at = await addStock(u.client, { name: 'AtMin', quantity: 9 });
    const above = await addStock(u.client, { name: 'AboveMin', quantity: 9 });
    for (const id of [at.id, above.id]) await patchStock(u.client, id, { min_quantity: 3, auto_replenish: true });
    await patchStock(u.client, above.id, { quantity: 3.01 });
    expect(await listItems(u.client, list.id)).toEqual([]);
    await patchStock(u.client, at.id, { quantity: 3 });
    // No target: topped up to the minimum, at least 1.
    expect((await listItems(u.client, list.id)).map((i) => [i.name, i.quantity])).toEqual([['AtMin', 1]]);
  });

  parityTest('quantity rounding: ceil(full - quantity), at least 1; without a target the minimum is "full"', async () => {
    const u = await newHouseholdUser();
    const list = await createList(u.client, { name: 'Weekly' });
    await setReplenishList(u.client, list.id);
    const cases: { name: string; quantity: number; min: number; target: number | null; expected: number }[] = [
      { name: 'frac-min', quantity: 1.5, min: 3, target: null, expected: 2 },
      { name: 'target', quantity: 2.5, min: 3, target: 10, expected: 8 },
      { name: 'zero', quantity: 0, min: 3, target: 10, expected: 10 },
      { name: 'target-below', quantity: 2, min: 3, target: 1, expected: 1 },
      { name: 'exact', quantity: 3, min: 3, target: 3, expected: 1 },
    ];
    for (const c of cases) {
      const row = await addStock(u.client, { name: c.name, quantity: 50 });
      await patchStock(u.client, row.id, { min_quantity: c.min, target_quantity: c.target, auto_replenish: true });
      await patchStock(u.client, row.id, { quantity: c.quantity });
    }
    const items = await listItems(u.client, list.id);
    for (const c of cases) expect(items.find((i) => i.name === c.name)?.quantity).toBe(c.expected);
    expect(items).toHaveLength(cases.length);
  });

  parityTest('nothing is added when auto_replenish is off, the minimum is unset or no replenish list is set', async () => {
    const u = await newHouseholdUser();
    const list = await createList(u.client, { name: 'Weekly' });
    await setReplenishList(u.client, list.id);
    const off = await addStock(u.client, { name: 'Off', quantity: 9 });
    await patchStock(u.client, off.id, { min_quantity: 5 });
    await patchStock(u.client, off.id, { quantity: 0 });
    const noMin = await addStock(u.client, { name: 'NoMin', quantity: 9 });
    await patchStock(u.client, noMin.id, { auto_replenish: true });
    await patchStock(u.client, noMin.id, { quantity: 0 });
    expect(await listItems(u.client, list.id)).toEqual([]);

    // A household without a replenish list.
    const v = await newHouseholdUser();
    const vlist = await createList(v.client, { name: 'Other' });
    const row = await addStock(v.client, { name: 'Milk', quantity: 9 });
    await patchStock(v.client, row.id, { min_quantity: 5, auto_replenish: true });
    await patchStock(v.client, row.id, { quantity: 0 });
    expect(await listItems(v.client, vlist.id)).toEqual([]);
  });

  parityTest('only a quantity update triggers the rule, not changes to minimum, target or the switch', async () => {
    const u = await newHouseholdUser();
    const list = await createList(u.client, { name: 'Weekly' });
    await setReplenishList(u.client, list.id);
    const row = await addStock(u.client, { name: 'Milk', quantity: 1 });
    await patchStock(u.client, row.id, { min_quantity: 5 });
    await patchStock(u.client, row.id, { target_quantity: 9 });
    await patchStock(u.client, row.id, { auto_replenish: true });
    await patchStock(u.client, row.id, { unit: 'l' });
    expect(await listItems(u.client, list.id)).toEqual([]);
    await patchStock(u.client, row.id, { quantity: 1 });
    expect((await listItems(u.client, list.id)).map((i) => [i.name, i.quantity, i.unit])).toEqual([['Milk', 9 - 1, 'l']]);
  });

  parityTest('an unchecked item of the same name (any case) already on the list blocks a second row', async () => {
    const { client, list, stock } = await replenishSetup({ name: 'Milk', quantity: 5, min: 2, target: 6 });
    await patchStock(client, stock.id, { quantity: 1 });
    expect(await listItems(client, list.id)).toHaveLength(1);
    await patchStock(client, stock.id, { quantity: 0 });
    expect(await listItems(client, list.id)).toHaveLength(1);

    // Same with a hand-added item whose name differs only in case.
    const other = await replenishSetup({ name: 'Bread', quantity: 5, min: 2, target: 6 });
    await addListItem(other.client, other.list.id, { name: 'BREAD' });
    await patchStock(other.client, other.stock.id, { quantity: 0 });
    expect((await listItems(other.client, other.list.id)).map((i) => i.name)).toEqual(['BREAD']);
  });

  parityTest('a checked item of the same name does not block: a new row is added', async () => {
    const { client, list, stock } = await replenishSetup({ name: 'Milk', quantity: 5, min: 2, target: 6 });
    const item = await addListItem(client, list.id, { name: 'Milk', quantity: 1 });
    const checked = await client.patch(`/api/lists/${list.id}/items/${item.id}`, { is_checked: true });
    expect(checked.status).toBe(200);
    // Checking the item added its quantity to the stock (5 + 1).
    expect((await stockRow(client, 'Milk')).quantity).toBe(6);
    await patchStock(client, stock.id, { quantity: 1 });
    const items = await listItems(client, list.id);
    expect(items.map((i) => [i.name, i.is_checked, i.quantity])).toEqual(
      expect.arrayContaining([['Milk', true, 1], ['Milk', false, 5]]),
    );
    expect(items).toHaveLength(2);
  });

  parityTest('an archived or deleted replenish list stops the rule', async () => {
    const a = await replenishSetup({ name: 'Milk', quantity: 5, min: 2, target: 6 });
    const archived = await a.client.post(`/api/lists/${a.list.id}/archive`);
    expect(archived.status).toBe(200);
    await patchStock(a.client, a.stock.id, { quantity: 0 });
    expect(await listItems(a.client, a.list.id)).toEqual([]);

    const b = await replenishSetup({ name: 'Milk', quantity: 5, min: 2, target: 6 });
    const deleted = await b.client.delete(`/api/lists/${b.list.id}`);
    expect(deleted.status).toBe(200);
    const hh = await b.client.get('/api/households/me');
    expect(hh.json.replenish_list_id).toBeNull();
    await patchStock(b.client, b.stock.id, { quantity: 0 });
    // Nothing to add to; the stock update itself still worked.
    expect((await stockRow(b.client, 'Milk')).quantity).toBe(0);
  });

  parityTest('the item goes to the list of the acting household only', async () => {
    const a = await replenishSetup({ name: 'Milk', quantity: 5, min: 2, target: 6 });
    const b = await replenishSetup({ name: 'Milk', quantity: 5, min: 2, target: 6 });
    await patchStock(a.client, a.stock.id, { quantity: 0 });
    expect(await listItems(a.client, a.list.id)).toHaveLength(1);
    expect(await listItems(b.client, b.list.id)).toEqual([]);
  });
}, { modes: DB_MODES });

// ---- stock side effects of list items ------------------------------------

parityDescribe('stock and list items', () => {
  parityTest('checking an item off creates or increments the stock row, unchecking subtracts (floor 0)', async () => {
    const { client } = await newHouseholdUser();
    const cat = await mkCategory(client, 'Dairy', '🥛');
    const list = await createList(client, { name: 'Weekly' });
    const i1 = await addListItem(client, list.id, { name: 'Milk', quantity: 2, unit: 'l', category_id: cat.id });
    const i2 = await addListItem(client, list.id, { name: 'milk', quantity: 3 });
    expect(await stockRows(client)).toEqual([]);

    await client.patch(`/api/lists/${list.id}/items/${i1.id}`, { is_checked: true });
    expect(await stockRow(client, 'Milk')).toMatchObject({ quantity: 2, unit: 'l', category_id: cat.id });
    await client.patch(`/api/lists/${list.id}/items/${i2.id}`, { is_checked: true });
    expect((await stockRows(client)).map((r) => [r.name, r.quantity, r.unit])).toEqual([['Milk', 5, 'l']]);

    await client.patch(`/api/lists/${list.id}/items/${i2.id}`, { is_checked: false });
    expect((await stockRow(client, 'Milk')).quantity).toBe(2);
    // The stock was lowered by hand; unchecking cannot go below zero.
    await patchStock(client, (await stockRow(client, 'Milk')).id, { quantity: 1 });
    await client.patch(`/api/lists/${list.id}/items/${i1.id}`, { is_checked: false });
    expect((await stockRow(client, 'Milk')).quantity).toBe(0);
  });

  parityTest('checking an item off caps the stock total at 999999.99 instead of overflowing (Q-S8)', async () => {
    const { client } = await newHouseholdUser();
    const seeded = await addStock(client, { name: 'Flour', quantity: 999000 });
    expect(seeded.quantity).toBe(999000);
    const list = await createList(client, { name: 'Weekly' });
    const item = await addListItem(client, list.id, { name: 'Flour', quantity: 99999 });
    // 999000 + 99999 = 1_098_999 would overflow DECIMAL(8,2) → 500 before the fix.
    const res = await client.patch(`/api/lists/${list.id}/items/${item.id}`, { is_checked: true });
    expect(res.status).toBe(200);
    expect((await stockRow(client, 'Flour')).quantity).toBe(999999.99);
  });

  parityTest('deleting an item from the catalog removes its stock row too', async () => {
    const { client } = await newHouseholdUser();
    const list = await createList(client, { name: 'Weekly' });
    await addListItem(client, list.id, { name: 'Milk', quantity: 1 });
    await addStock(client, { name: 'Milk', quantity: 2 });
    const history = await client.get('/api/households/me/history?q=Milk');
    expect(history.json).toHaveLength(1);
    const res = await client.delete(`/api/items/history/${history.json[0].id}`);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true, removed_from_lists: 1, removed_from_stock: 1 });
    expect(await stockRows(client)).toEqual([]);
  });
}, { modes: DB_MODES });

// ---- stores ---------------------------------------------------------------

parityDescribe('GET /api/stores', () => {
  parityTest('requires a session', async () => {
    const res = await new ParityClient().get('/api/stores');
    expect(res.status).toBe(401);
    expect(res.json).toEqual({ error: 'Unauthorized' });
  });

  parityTest('a user without a household gets an empty array (JSON with charset)', async () => {
    const { client } = await newUser();
    const res = await client.get('/api/stores');
    expect(res.status).toBe(200);
    expect(res.json).toEqual([]);
    expectHeaders(res, jsonHeaders());
  });

  parityTest('QUIRK: a household answer has Content-Type "application/json" without charset', async () => {
    const { client } = await newHouseholdUser();
    const res = await client.get('/api/stores');
    expect(res.status).toBe(200);
    expect(res.json).toEqual([]);
    expectHeaders(res, storesHeaders());
  });

  parityTest('lists { id, name, created_at } ordered by name (case-insensitive) and only the own household', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    for (const name of ['Rewe', 'aldi', 'Lidl', 'Edeka']) {
      expect((await a.client.post('/api/stores', { name })).status).toBe(201);
    }
    await b.client.post('/api/stores', { name: 'Theirs' });
    const res = await a.client.get('/api/stores');
    expect(res.status).toBe(200);
    expectHeaders(res, storesHeaders());
    expect(res.json).toEqual([
      { id: uuidV4(), name: 'aldi', category_order: null, created_at: isoTimestamp() },
      { id: uuidV4(), name: 'Edeka', category_order: null, created_at: isoTimestamp() },
      { id: uuidV4(), name: 'Lidl', category_order: null, created_at: isoTimestamp() },
      { id: uuidV4(), name: 'Rewe', category_order: null, created_at: isoTimestamp() },
    ]);
  });

  parityTest('a write is visible in the next read (the cache is invalidated)', async () => {
    const { client } = await newHouseholdUser();
    expect((await client.get('/api/stores')).json).toEqual([]);
    const created = await client.post('/api/stores', { name: 'Aldi' });
    expect((await client.get('/api/stores')).json.map((s: any) => s.id)).toEqual([created.json.id]);
    await client.delete(`/api/stores/${created.json.id}`);
    expect((await client.get('/api/stores')).json).toEqual([]);
  });

  parityTest('members of a household share the stores', async () => {
    const a = await newHouseholdUser();
    const m = await newMember(a.household);
    const created = await m.client.post('/api/stores', { name: 'Aldi' });
    expect((await a.client.get('/api/stores')).json.map((s: any) => s.id)).toEqual([created.json.id]);
  });
}, { modes: DB_MODES });

parityDescribe('POST /api/stores', () => {
  parityTest('requires a session', async () => {
    const res = await new ParityClient().post('/api/stores', { name: 'Aldi' });
    expect(res.status).toBe(401);
    expect(res.json).toEqual({ error: 'Unauthorized' });
  });

  parityTest('without a household it is a 400', async () => {
    const { client } = await newUser();
    const res = await client.post('/api/stores', { name: 'Aldi' });
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ error: 'Join a household first' });
    expectHeaders(res, jsonHeaders());
  });

  parityTest('creates a store: 201 { id, name }', async () => {
    const { client } = await newHouseholdUser();
    const res = await client.post('/api/stores', { name: 'Aldi' });
    expect(res.status).toBe(201);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ id: uuidV4(), name: 'Aldi' });
    const rows = await db()`SELECT name FROM stores WHERE id = ${res.json.id}`;
    expect(rows.map((r: any) => r.name)).toEqual(['Aldi']);
  });

  parityTest('the name is sanitised (tags stripped, trimmed) after validation; unknown keys are dropped', async () => {
    const { client } = await newHouseholdUser();
    const res = await client.post('/api/stores', { name: '  <b>Coop</b>  ', extra: 1 });
    expect(res.status).toBe(201);
    expect(res.json).toEqual({ id: uuidV4(), name: 'Coop' });
  });

  parityTest('QUIRK: a name that is empty only after sanitising is accepted as an empty store name', async () => {
    const { client } = await newHouseholdUser();
    for (const name of ['   ', '<b></b>']) {
      const res = await client.post('/api/stores', { name });
      expect(res.status === 201 || res.status === 200).toBe(true);
      expect(res.json).toMatchObject({ name: '' });
    }
    // The first one creates the row (201), the second finds it again.
    expect((await client.get('/api/stores')).json.map((s: any) => s.name)).toEqual(['']);
  });

  parityTest('validation: missing, wrong type, empty and too long names', async () => {
    const { client } = await newHouseholdUser();
    const cases: [unknown, Record<string, string[]>][] = [
      [{}, { name: ['Invalid input: expected string, received undefined'] }],
      [{ name: '' }, { name: ['Too small: expected string to have >=1 characters'] }],
      [{ name: 5 }, { name: ['Invalid input: expected string, received number'] }],
      [{ name: null }, { name: ['Invalid input: expected string, received null'] }],
      [{ name: 'x'.repeat(101) }, { name: ['Too big: expected string to have <=100 characters'] }],
      [[], {}],
      [null, {}],
      ['text', {}],
      [7, {}],
    ];
    for (const [body, details] of cases) {
      const res = await client.post('/api/stores', body);
      expect(res.status).toBe(400);
      expect(res.json).toEqual({ error: 'Validation failed', details });
      expectHeaders(res, jsonHeaders());
    }
    expect((await client.post('/api/stores', { name: 'x'.repeat(100) })).status).toBe(201);
  });

  parityTest('invalid JSON is 400 "Invalid JSON"', async () => {
    const { client } = await newHouseholdUser();
    for (const body of ['{oops', '']) {
      const res = await client.post('/api/stores', undefined, { body });
      expect(res.status).toBe(400);
      expect(res.json).toEqual({ error: 'Invalid JSON' });
    }
  });

  parityTest('a duplicate name (case/accent-insensitive) returns the existing store with 200 and the requested spelling, nothing is created', async () => {
    const { client } = await newHouseholdUser();
    const first = await client.post('/api/stores', { name: 'Müller' });
    expect(first.status).toBe(201);
    const again = await client.post('/api/stores', { name: 'muller' });
    expect(again.status).toBe(200);
    expectHeaders(again, jsonHeaders());
    // QUIRK: the stored name keeps its spelling, the answer echoes the request.
    expect(again.json).toEqual({ id: first.json.id, name: 'muller' });
    expect((await client.get('/api/stores')).json.map((s: any) => s.name)).toEqual(['Müller']);
  });

  parityTest('the same name may exist in another household', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const ra = await a.client.post('/api/stores', { name: 'Aldi' });
    const rb = await b.client.post('/api/stores', { name: 'Aldi' });
    expect(ra.status).toBe(201);
    expect(rb.status).toBe(201);
    expect(ra.json.id).not.toBe(rb.json.id);
  });
}, { modes: DB_MODES });

parityDescribe('PUT /api/stores/:id/category-order', () => {
  const orderOf = async (client: ParityClient, id: string) => (await client.get('/api/stores')).json.find((s: any) => s.id === id).category_order;

  parityTest('requires a session and a household', async () => {
    expect((await new ParityClient().put(`/api/stores/${MISSING_ID}/category-order`, { ids: [] })).status).toBe(401);
    const { client } = await newUser();
    const res = await client.put(`/api/stores/${MISSING_ID}/category-order`, { ids: [] });
    expect(res.status).toBe(403);
    expect(res.json).toEqual({ error: 'Forbidden' });
  });

  parityTest('a new store has none; the order is kept as sent, for the whole household, and an empty one clears it', async () => {
    const a = await newHouseholdUser();
    const m = await newMember(a.household);
    const store = (await a.client.post('/api/stores', { name: 'Aldi' })).json;
    const other = (await a.client.post('/api/stores', { name: 'Coop' })).json;
    expect(await orderOf(a.client, store.id)).toBeNull();
    const [x, y, z] = [await mkCategory(a.client, 'X'), await mkCategory(a.client, 'Y'), await mkCategory(a.client, 'Z')].map((c) => c.id);
    const res = await m.client.put(`/api/stores/${store.id}/category-order`, { ids: [z, x, y] });
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ ok: true });
    // Read right after a cached read, so the cache was dropped.
    expect(await orderOf(a.client, store.id)).toEqual([z, x, y]);
    expect(await orderOf(a.client, other.id)).toBeNull();
    expect((await a.client.put(`/api/stores/${store.id}/category-order`, { ids: [] })).status).toBe(200);
    expect(await orderOf(a.client, store.id)).toBeNull();
  });

  parityTest('unknown, foreign and repeated ids are dropped, built-in categories are allowed', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const store = (await a.client.post('/api/stores', { name: 'Aldi' })).json;
    const mine = await mkCategory(a.client, 'Mine');
    const theirs = await mkCategory(b.client, 'Theirs');
    const put = (ids: string[]) => a.client.put(`/api/stores/${store.id}/category-order`, { ids });
    expect((await put([theirs.id, 'cat-dairy', mine.id, 'cat-dairy', MISSING_ID])).status).toBe(200);
    expect(await orderOf(a.client, store.id)).toEqual(['cat-dairy', mine.id]);
    expect((await put([theirs.id])).status).toBe(200);
    expect(await orderOf(a.client, store.id)).toBeNull();
  });

  parityTest('another household\'s store is 404 and stays as it is', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const store = (await b.client.post('/api/stores', { name: 'Theirs' })).json;
    for (const id of [store.id, MISSING_ID]) {
      const res = await a.client.put(`/api/stores/${id}/category-order`, { ids: ['cat-dairy'] });
      expect(res.status).toBe(404);
      expect(res.json).toEqual({ error: 'Not found' });
    }
    expect(await orderOf(b.client, store.id)).toBeNull();
  });

  parityTest('validation: ids must be an array of short strings', async () => {
    const { client } = await newHouseholdUser();
    const store = (await client.post('/api/stores', { name: 'Aldi' })).json;
    for (const body of [{}, { ids: null }, { ids: 'cat-dairy' }, { ids: [1] }, { ids: [''] }, { ids: ['x'.repeat(37)] }, { ids: Array(501).fill('cat-dairy') }, []]) {
      const res = await client.put(`/api/stores/${store.id}/category-order`, body);
      expect(res.status).toBe(400);
      expect(res.json.error).toBe('Validation failed');
    }
    expect(await orderOf(client, store.id)).toBeNull();
  });
}, { modes: DB_MODES });

parityDescribe('DELETE /api/stores/:id', () => {
  parityTest('requires a session', async () => {
    const res = await new ParityClient().delete(`/api/stores/${MISSING_ID}`);
    expect(res.status).toBe(401);
    expect(res.json).toEqual({ error: 'Unauthorized' });
  });

  parityTest('without a household it is a 403 Forbidden', async () => {
    const { client } = await newUser();
    const res = await client.delete(`/api/stores/${MISSING_ID}`);
    expect(res.status).toBe(403);
    expect(res.json).toEqual({ error: 'Forbidden' });
    expectHeaders(res, jsonHeaders());
  });

  parityTest('deletes the store and returns { ok: true }', async () => {
    const { client } = await newHouseholdUser();
    const keep = await client.post('/api/stores', { name: 'Keep' });
    const gone = await client.post('/api/stores', { name: 'Gone' });
    const res = await client.delete(`/api/stores/${gone.json.id}`);
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ ok: true });
    expect((await client.get('/api/stores')).json.map((s: any) => s.id)).toEqual([keep.json.id]);
  });

  parityTest('QUIRK: an unknown id is still 200 { ok: true }; another household\'s store is not deleted', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const theirs = await b.client.post('/api/stores', { name: 'Theirs' });
    for (const id of [MISSING_ID, theirs.json.id]) {
      const res = await a.client.delete(`/api/stores/${id}`);
      expect(res.status).toBe(200);
      expect(res.json).toEqual({ ok: true });
    }
    expect((await b.client.get('/api/stores')).json.map((s: any) => s.id)).toEqual([theirs.json.id]);
  });

  parityTest('a non-uuid id is a 404 from the router', async () => {
    const { client } = await newHouseholdUser();
    const res = await client.delete('/api/stores/abc');
    expect(res.status).toBe(404);
    expect(res.json).toEqual({ error: 'Not found' });
  });

  parityTest('list-store links are removed with the store; QUIRK: items keep the dangling store_id and lose the name', async () => {
    const { client } = await newHouseholdUser();
    const store = await client.post('/api/stores', { name: 'Aldi' });
    const list = await client.post('/api/lists', { name: 'Weekly', store_ids: [store.json.id] });
    expect(list.status).toBe(201);
    const item = await client.post(`/api/lists/${list.json.id}/items`, { name: 'Milk', store_id: store.json.id });
    expect(item.status).toBe(201);
    const before = await db()`SELECT COUNT(*) AS c FROM list_stores WHERE store_id = ${store.json.id}`;
    expect(Number((before[0] as any).c)).toBe(1);
    expect((await listItems(client, list.json.id))[0]).toMatchObject({ store_id: store.json.id, store_name: 'Aldi' });

    expect((await client.delete(`/api/stores/${store.json.id}`)).status).toBe(200);
    const after = await db()`SELECT COUNT(*) AS c FROM list_stores WHERE store_id = ${store.json.id}`;
    expect(Number((after[0] as any).c)).toBe(0);
    expect((await listItems(client, list.json.id))[0]).toMatchObject({ store_id: store.json.id, store_name: null });
  });
}, { modes: DB_MODES });

// ---- stores query cache ---------------------------------------------------

const redisUrl = () => process.env.REDIS_URL ?? 'redis://127.0.0.1:36379/0';

async function uploadReceipt(client: ParityClient, listId: string, lines: { name: string; quantity: number; price: number }[]) {
  const f = new FormData();
  f.append('image', new File([new Uint8Array([1, 2, 3])], 'r.png', { type: 'image/png' }));
  f.append('list_id', listId);
  f.append('items', JSON.stringify(lines));
  const res = await client.post('/api/receipts', undefined, { body: f });
  expect(res.status).toBe(201);
  return res.json as { matches: { matched: unknown[] } };
}

parityDescribe('GET /api/stores cache (Redis)', () => {
  parityTest('the response body is cached under cache:<household>:stores for at most 60 s and served stale until a write drops it', async () => {
    const redis = new RedisClient(redisUrl());
    try {
      const { client, household } = await newHouseholdUser();
      const key = `cache:${household.id}:stores`;
      const first = (await client.post('/api/stores', { name: 'Aldi' })).json;
      // The write dropped any cache entry.
      expect(await redis.get(key)).toBeNull();

      const read = await client.get('/api/stores');
      expect(read.status).toBe(200);
      expect(await redis.get(key)).toBe(read.text);
      const ttl = await redis.ttl(key);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(60);

      // Behind the API's back: the next read is the cached (stale) body.
      await db()`UPDATE stores SET name = 'Changed behind the API' WHERE id = ${first.id}`;
      const stale = await client.get('/api/stores');
      expect(stale.text).toBe(read.text);
      expectHeaders(stale, storesHeaders());
      expect(stale.json.map((x: any) => x.name)).toEqual(['Aldi']);

      // A store created through the API invalidates; the read is fresh again.
      const second = await client.post('/api/stores', { name: 'Zeta' });
      expect(second.status).toBe(201);
      expect(await redis.get(key)).toBeNull();
      const fresh = await client.get('/api/stores');
      expect(fresh.json.map((x: any) => x.name)).toEqual(['Changed behind the API', 'Zeta']);
      expect(await redis.get(key)).toBe(fresh.text);

      // A duplicate answer (200) writes nothing and does not invalidate.
      expect((await client.post('/api/stores', { name: 'zeta' })).status).toBe(200);
      expect(await redis.get(key)).toBe(fresh.text);

      // Delete invalidates (also for an unknown id).
      expect((await client.delete(`/api/stores/${second.json.id}`)).status).toBe(200);
      expect(await redis.get(key)).toBeNull();
      expect((await client.get('/api/stores')).json.map((x: any) => x.name)).toEqual(['Changed behind the API']);
      expect(await redis.get(key)).not.toBeNull();
      expect((await client.delete(`/api/stores/${MISSING_ID}`)).status).toBe(200);
      expect(await redis.get(key)).toBeNull();
    } finally {
      redis.close();
    }
  });

  parityTest('a store write drops every cache:<household>:* entry (categories too) and no other household\'s', async () => {
    const redis = new RedisClient(redisUrl());
    try {
      const a = await newHouseholdUser();
      const b = await newHouseholdUser();
      for (const u of [a, b]) {
        expect((await u.client.get('/api/stores')).status).toBe(200);
        expect((await u.client.get('/api/categories')).status).toBe(200);
      }
      const keys = (h: string) => [`cache:${h}:stores`, `cache:${h}:categories`];
      for (const k of [...keys(a.household.id), ...keys(b.household.id)]) expect(await redis.get(k)).not.toBeNull();
      expect((await a.client.post('/api/stores', { name: 'Aldi' })).status).toBe(201);
      for (const k of keys(a.household.id)) expect(await redis.get(k)).toBeNull();
      for (const k of keys(b.household.id)) expect(await redis.get(k)).not.toBeNull();
    } finally {
      redis.close();
    }
  });

  parityTest('a receipt that ticks items drops the cache; one that ticks nothing leaves it', async () => {
    const redis = new RedisClient(redisUrl());
    try {
      const { client, household } = await newHouseholdUser();
      const key = `cache:${household.id}:stores`;
      const list = await createList(client, { name: 'Weekly' });
      await addListItem(client, list.id, { name: 'Tomaten' });
      expect((await client.get('/api/stores')).status).toBe(200);
      expect(await redis.get(key)).not.toBeNull();

      const nothing = await uploadReceipt(client, list.id, [{ name: 'Gurke', quantity: 1, price: 1 }]);
      expect(nothing.matches.matched).toEqual([]);
      expect(await redis.get(key)).not.toBeNull();

      const ticked = await uploadReceipt(client, list.id, [{ name: 'Tomaten', quantity: 1, price: 1 }]);
      expect(ticked.matches.matched).toHaveLength(1);
      expect(await redis.get(key)).toBeNull();
    } finally {
      redis.close();
    }
  });
}, { modes: ['redis'] });

parityDescribe('GET /api/stores without Redis', () => {
  parityTest('every read is fresh: a change behind the API shows immediately', async () => {
    const { client } = await newHouseholdUser();
    const created = await client.post('/api/stores', { name: 'Aldi' });
    expect((await client.get('/api/stores')).json.map((x: any) => x.name)).toEqual(['Aldi']);
    await db()`UPDATE stores SET name = 'Changed behind the API' WHERE id = ${created.json.id}`;
    const res = await client.get('/api/stores');
    expectHeaders(res, storesHeaders());
    expect(res.json.map((x: any) => x.name)).toEqual(['Changed behind the API']);
  });
}, { modes: ['noredis'] });

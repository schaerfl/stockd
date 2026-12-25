// DEMO_MODE (run.sh bun --demo): fixture API without authentication or
// database. Every test here runs only in demo mode. Contract:
// tests/parity/contract/stock-stores-templates-receipts-ws-demo.md
// (section "Demo mode").

import { expect } from 'bun:test';
import {
  CT,
  ParityClient,
  db,
  expectHeaders,
  expectRawHeaders,
  jsonHeaders,
  parity,
  parityDescribe,
  parityTest,
  wsUpgradeRaw,
} from './support';

// ---- expected fixtures, written out ---------------------------------------

/** The fixtures' id scheme: `<n padded to 8 digits>-0000-4000-8000-000000000000`. */
const U = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;

const CATEGORIES = [
  { id: U(1), name: 'Produce', emoji: '🥦', sort_order: 1 },
  { id: U(2), name: 'Dairy & Eggs', emoji: '🧈', sort_order: 2 },
  { id: U(3), name: 'Meat & Fish', emoji: '🍖', sort_order: 3 },
  { id: U(4), name: 'Bakery', emoji: '🥐', sort_order: 4 },
  { id: U(5), name: 'Beverages', emoji: '🧃', sort_order: 6 },
  { id: U(6), name: 'Snacks', emoji: '🍪', sort_order: 7 },
  { id: U(7), name: 'Personal Care', emoji: '🧴', sort_order: 8 },
  { id: U(8), name: 'Cleaning', emoji: '🧹', sort_order: 9 },
];
const catRef = (i: number) => ({ category_id: U(i), category_name: CATEGORIES[i - 1].name, category_emoji: CATEGORIES[i - 1].emoji });

const MEMBERS = [
  { id: U(31), username: 'Demo', role: 'admin', avatar_url: null },
  { id: U(32), username: 'Marie', role: 'admin', avatar_url: null },
  { id: U(33), username: 'Jonas', role: 'member', avatar_url: null },
  { id: U(34), username: 'Anna', role: 'member', avatar_url: null },
];

const STORES = [
  { id: U(41), name: 'Migros' },
  { id: U(42), name: 'Coop' },
  { id: U(43), name: 'Denner' },
  { id: U(44), name: 'Müller' },
];

/** GET /api/stores: the first store has its own aisle order. */
const STORE_ROWS = STORES.map((s, i) => ({ ...s, category_order: i === 0 ? [4, 1, 2, 3, 5, 6, 7, 8].map(U) : null }));

const USER = {
  id: U(31),
  username: 'Demo',
  email: 'demo@stockd.local',
  avatar_url: null,
  household_id: U(70),
  household_role: 'admin',
  totp_enabled: false,
};

const HOUSEHOLD = {
  id: U(70),
  name: 'Demo Haushalt',
  invite_code: 'DEMO-1234',
  list_mode: 'rotating',
  archive_days: 14,
  currency: 'EUR',
  role: 'owner',
  members: MEMBERS,
};

const LISTS = [
  { id: U(51), name: 'Wocheneinkauf', emoji: '🛒', store: null, stores: [STORES[0], STORES[1]], total_items: 8, checked_items: 3, members: MEMBERS },
  { id: U(52), name: 'Grillabend', emoji: '🎉', store: null, stores: [STORES[2]], total_items: 12, checked_items: 3, members: MEMBERS.slice(0, 2) },
  { id: U(53), name: 'Drogerie', emoji: '🧴', store: null, stores: [STORES[3]], total_items: 5, checked_items: 1, members: MEMBERS.slice(0, 3) },
];

const ARCHIVED = [
  {
    id: U(54), name: 'Weihnachten', emoji: '🎄', store: null, stores: [], total_items: 18, checked_items: 18,
    members: MEMBERS.slice(0, 2), archived_at: '2026-07-20T10:00:00.000Z',
  },
];

function listItem(n: number, name: string, quantity: number, unit: string, checked: boolean, price: number, store: number) {
  return {
    id: U(n), name, quantity, unit, is_checked: checked, note: null,
    store_id: STORES[store].id, store_name: STORES[store].name, price,
    added_by: 'Demo', checked_by: checked ? 'Marie' : null,
  };
}

const LIST_ITEMS = [
  {
    category: { id: U(1), name: 'Produce', emoji: '🥦' },
    items: [
      listItem(101, 'Tomaten', 1, 'kg', true, 4.2, 0),
      listItem(102, 'Spinat', 2, 'Bund', true, 2.6, 0),
      listItem(103, 'Avocado', 3, 'Stk', false, 2.0, 0),
    ],
  },
  {
    category: { id: U(2), name: 'Dairy & Eggs', emoji: '🧈' },
    items: [
      listItem(104, 'Vollmilch', 2, 'L', false, 1.55, 0),
      listItem(105, 'Gruyère', 1, 'Stk', false, 8.9, 1),
      listItem(106, 'Eier', 10, 'Stk', true, 0.54, 0),
    ],
  },
  {
    category: { id: U(4), name: 'Bakery', emoji: '🥐' },
    items: [
      listItem(107, 'Ruchbrot', 1, 'Stk', false, 3.6, 1),
      listItem(108, 'Gipfeli', 6, 'Stk', false, 0.8, 1),
    ],
  },
];

// [name, quantity, target_quantity, unit, category index]
const STOCK_SPEC: [string, number, number | null, string, number][] = [
  ['Vollmilch', 4, 6, 'L', 2], ['Gruyère', 180, 400, 'g', 2], ['Eier', 10, 12, 'Stk', 2],
  ['Kaffeebohnen', 120, 1000, 'g', 5], ['Reis', 0.4, 3, 'kg', 6], ['Duschgel', 90, 500, 'ml', 7],
  ['Pasta', 2, 4, 'kg', 6], ['WC-Papier', 8, 12, 'Rollen', 8], ['Tomaten', 3, 10, 'Stk', 1],
  ['Butter', 1, 4, 'Stk', 2], ['Schoggi', 2, null, 'Tafel', 6], ['Spülmittel', 1, 3, 'Fl', 8],
];
// Days from today (UTC) on which some of the demo stock expires.
const EXPIRES: Record<string, number> = { Vollmilch: 2, 'Gruyère': 6, Tomaten: 1, Eier: 12, Butter: 40 };
const expiresOn = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const STOCK = STOCK_SPEC.map(([name, quantity, target_quantity, unit, c], i) => ({
  id: U(200 + i), name, quantity, target_quantity, ...(name in EXPIRES && { expires_on: expiresOn(EXPIRES[name]!) }), unit, ...catRef(c), updated_at: '2026-08-03T07:00:00.000Z',
}));

const HISTORY_SPEC: [string, number][] = [
  ['Milch', 2], ['Brot', 4], ['Eier', 2], ['Käse', 2], ['Kaffee', 5],
  ['Äpfel', 1], ['Bananen', 1], ['Joghurt', 2], ['Butter', 2], ['Nudeln', 6],
];
const HISTORY = HISTORY_SPEC.map(([name, c], i) => ({ id: U(300 + i), name, ...catRef(c), bought_count: 12 - i }));

const SEARCH_SPEC: [string, number][] = [
  ['Tomaten', 1], ['Vollmilch', 2], ['Gipfeli', 4], ['Gruyère', 2], ['Avocado', 1],
  ['Kaffeebohnen', 5], ['Schoggi', 6], ['Duschgel', 7], ['Ruchbrot', 4], ['Eier', 2],
  ['Spinat', 1], ['Pasta', 6], ['Reis', 6], ['WC-Papier', 8], ['Butter', 2], ['Lachs', 3],
];
const SEARCH = SEARCH_SPEC.map(([name, c], i) => ({
  id: U(400 + i), history_id: U(400 + i), name, description: null, ...catRef(c),
  quantity: 1, unit: null, store_id: null, price: 0,
  // Every third entry sits on the first list.
  lists: i % 3 === 0
    ? [{ item_id: U(400 + i), list_id: U(51), list_name: 'Wocheneinkauf', list_emoji: '🛒', is_checked: false, quantity: 1, unit: null }]
    : [],
}));

const TEMPLATE_SPEC: [string, string, number, [string, number][]][] = [
  ['Sonntagsbrunch', '🥐', 9, [['Gipfeli', 4], ['Eier', 2], ['Butter', 2], ['Orangensaft', 5]]],
  ['Pasta Abend', '🍝', 6, [['Spaghetti', 6], ['Passata', 6], ['Parmesan', 2]]],
  ['Haushalt Refill', '🧼', 12, [['WC-Papier', 8], ['Spülmittel', 8], ['Waschmittel', 8]]],
];
const TEMPLATES = TEMPLATE_SPEC.map(([name, emoji, item_count, items], t) => ({
  id: U(61 + t), name, emoji, item_count,
  items: items.map(([iname, c], i) => ({ id: U(500 + t * 10 + i), name: iname, quantity: 1, unit: null, ...catRef(c) })),
}));

const OK_DEMO = { ok: true, demo: true };

// ---- helpers --------------------------------------------------------------

const client = () => new ParityClient();

async function getJson(path: string, c = client()) {
  const res = await c.get(path);
  expect(res.status).toBe(200);
  expectHeaders(res, jsonHeaders());
  return res.json;
}

const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

/** Restore the original order of lists and items after a reorder test. */
async function restoreOrder(c: ParityClient) {
  await c.put('/api/lists/order', { ids: LISTS.map((l) => l.id) });
  await c.put('/api/lists/any/items/order', { ids: LIST_ITEMS.flatMap((g) => g.items.map((i) => i.id)) });
}

// ---- fixtures -------------------------------------------------------------

parityDescribe('demo GET fixtures', () => {
  const fixtures: [string, unknown][] = [
    ['/api/auth/me', USER],
    ['/api/households/me', HOUSEHOLD],
    ['/api/households/me/history', HISTORY],
    ['/api/categories', CATEGORIES],
    ['/api/categories/defaults', CATEGORIES],
    ['/api/stores', STORE_ROWS],
    ['/api/lists', LISTS],
    ['/api/lists/archived', ARCHIVED],
    ['/api/stock', STOCK],
    ['/api/templates', TEMPLATES],
    ['/api/search/items', SEARCH],
  ];

  for (const [path, expected] of fixtures) {
    parityTest(`GET ${path} answers the fixture without a session`, async () => {
      const res = await client().get(path);
      expect(res.status).toBe(200);
      expectHeaders(res, jsonHeaders());
      expect(res.json).toEqual(expected);
      expect(res.setCookies).toEqual([]);
    }, { modes: ['demo'] });
  }

  parityTest('the query string is ignored: filters do not filter', async () => {
    const c = client();
    expect(await getJson('/api/search/items?q=zzz-nothing', c)).toEqual(SEARCH);
    expect(await getJson('/api/search/items?q=milch&category_id=' + U(2), c)).toEqual(SEARCH);
    expect(await getJson('/api/households/me/history?q=zzz', c)).toEqual(HISTORY);
    expect(await getJson('/api/lists?x=1', c)).toEqual(LISTS);
  }, { modes: ['demo'] });

  parityTest('GET /api/lists/<anything>/items answers the one shared basket for every list', async () => {
    for (const id of [U(51), U(52), U(54), 'abc', '00000000-0000-4000-8000-000000000000']) {
      const res = await client().get(`/api/lists/${id}/items`);
      expect(res.status).toBe(200);
      expectHeaders(res, jsonHeaders());
      expect(res.json).toEqual(LIST_ITEMS);
    }
  }, { modes: ['demo'] });

  parityTest('every demo response is a fixture: any session cookie or none gives the same answer', async () => {
    const c = client();
    c.cookies.set('session', 'bogus');
    expect(await getJson('/api/auth/me', c)).toEqual(USER);
    expect(await getJson('/api/auth/me')).toEqual(USER);
  }, { modes: ['demo'] });
});

// ---- other GETs -----------------------------------------------------------

parityDescribe('demo other GETs', () => {
  parityTest('avatars are never stored: any /api/avatars/ path is 404 "Not found" (octet-stream)', async () => {
    for (const path of [`/api/avatars/${U(31)}`, '/api/avatars/x', '/api/avatars/a/b']) {
      const res = await client().get(path);
      expect(res.status).toBe(404);
      expect(res.text).toBe('Not found');
      expectHeaders(res, { ...jsonHeaders(), 'content-type': CT.octet });
    }
  }, { modes: ['demo'] });

  parityTest('any other GET below /api/ is 200 with an empty array', async () => {
    const paths = [
      '/api/nothing-here',
      '/api/',
      '/api/lists/order',
      '/api/lists/abc',
      '/api/lists/abc/items/',
      `/api/lists/${U(51)}/items/${U(101)}`,
      '/api/stock/abc',
      '/api/stores/x',
      '/api/receipts',
      '/api/ws/x',
      '/api/invite/abc',
      '/api/auth/2fa/setup',
      '/api/auth/logout',
      '/api/households',
      '/api/households/members/abc',
    ];
    for (const path of paths) {
      const res = await client().get(path);
      expect(res.status).toBe(200);
      expectHeaders(res, jsonHeaders());
      expect(res.json).toEqual([]);
    }
  }, { modes: ['demo'] });

  parityTest('QUIRK: "/api" and "/apifoo" are not below "/api/": they reach the real API and are 401 without a session', async () => {
    for (const path of ['/api', '/apifoo', '/apifoo/bar']) {
      const res = await client().get(path);
      expect(res.status).toBe(401);
      expect(res.json).toEqual({ error: 'Unauthorized' });
      expectHeaders(res, jsonHeaders());
    }
    const post = await client().post('/api', { a: 1 });
    expect(post.status).toBe(401);
  }, { modes: ['demo'] });

  parityTest('OPTIONS is the normal 204 preflight, not a fixture', async () => {
    const res = await client().request('OPTIONS', '/api/stock');
    expect(res.status).toBe(204);
    expect(res.text).toBe('');
  }, { modes: ['demo'] });
});

// ---- writes ---------------------------------------------------------------

parityDescribe('demo writes', () => {
  parityTest('POST /api/auth/logout is { ok: true } and sets no cookie', async () => {
    const res = await client().post('/api/auth/logout');
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ ok: true });
    expect(res.setCookies).toEqual([]);
  }, { modes: ['demo'] });

  parityTest('every POST, PATCH, PUT and DELETE below /api/ is accepted and answers { ok: true, demo: true }', async () => {
    const cases: [string, string, unknown?][] = [
      ['POST', '/api/auth/login', { email: 'a@b.c', password: 'x' }],
      ['POST', '/api/auth/register', { username: 'x' }],
      ['POST', '/api/auth/forgot-password', { email: 'a@b.c' }],
      ['POST', '/api/auth/2fa/setup'],
      ['POST', '/api/auth/password', {}],
      ['PATCH', '/api/auth/profile', { username: 'Hacker' }],
      ['DELETE', '/api/auth/account', { password: 'x' }],
      ['POST', '/api/households', { name: 'Mine' }],
      ['POST', '/api/households/join', { invite_code: 'ABCDEFGH' }],
      ['POST', '/api/households/leave'],
      ['PATCH', '/api/households/me', { name: 'Changed' }],
      ['POST', '/api/lists', { name: 'New list' }],
      ['PATCH', `/api/lists/${U(51)}`, { name: 'Renamed' }],
      ['DELETE', `/api/lists/${U(51)}`],
      ['POST', `/api/lists/${U(51)}/archive`],
      ['POST', `/api/lists/${U(51)}/clear`],
      ['POST', `/api/lists/${U(51)}/items`, { name: 'Milk' }],
      ['PATCH', `/api/lists/${U(51)}/items/${U(101)}`, { is_checked: true }],
      ['DELETE', `/api/lists/${U(51)}/items/${U(101)}`],
      ['POST', '/api/stock', { name: 'Salt' }],
      ['PATCH', `/api/stock/${U(200)}`, { quantity: 99 }],
      ['DELETE', `/api/stock/${U(200)}`],
      ['POST', '/api/stores', { name: 'Aldi' }],
      ['DELETE', `/api/stores/${U(41)}`],
      ['POST', '/api/templates', { name: 'T' }],
      ['PATCH', `/api/templates/${U(61)}`, { name: 'T' }],
      ['DELETE', `/api/templates/${U(61)}`],
      ['POST', `/api/templates/${U(61)}/create-list`, {}],
      ['POST', '/api/categories', { name: 'C', emoji: 'x' }],
      ['POST', '/api/items/history', { name: 'H' }],
      ['PUT', '/api/anything', { a: 1 }],
      ['PUT', `/api/lists/${U(51)}`, {}],
      ['POST', '/api/unknown/route', {}],
      ['DELETE', '/api/'],
      ['PATCH', '/api/nope/x/y/z'],
    ];
    for (const [method, path, body] of cases) {
      const res = await client().request(method, path, body === undefined ? {} : { json: body });
      expect(res.status).toBe(200);
      expectHeaders(res, jsonHeaders());
      expect(res.json).toEqual(OK_DEMO);
      expect(res.setCookies).toEqual([]);
    }
  }, { modes: ['demo'] });

  parityTest('the request body is never read: invalid JSON is fine, and there is no body size cap', async () => {
    const c = client();
    const bad = await c.post('/api/stores', undefined, { body: '{definitely not json' });
    expect(bad.status).toBe(200);
    expect(bad.json).toEqual(OK_DEMO);
    const huge = await c.post('/api/stock', undefined, { body: JSON.stringify({ name: 'x'.repeat(parity.maxBodyBytes * 2) }) });
    expect(huge.status).toBe(200);
    expect(huge.json).toEqual(OK_DEMO);
  }, { modes: ['demo'] });

  parityTest('uploads are accepted and discarded', async () => {
    const f = new FormData();
    f.append('image', new File([new Uint8Array([1, 2, 3])], 'r.png', { type: 'image/png' }));
    const receipt = await client().post('/api/receipts', undefined, { body: f });
    expect(receipt.status).toBe(200);
    expect(receipt.json).toEqual(OK_DEMO);
    const avatar = await client().post('/api/auth/avatar', undefined, { body: new FormData() });
    expect(avatar.status).toBe(200);
    expect(avatar.json).toEqual(OK_DEMO);
  }, { modes: ['demo'] });

  parityTest('nothing is persisted: reads after writes show the original fixtures', async () => {
    const c = client();
    expect((await c.post('/api/stores', { name: 'Aldi' })).json).toEqual(OK_DEMO);
    expect((await c.post('/api/stock', { name: 'Salt' })).json).toEqual(OK_DEMO);
    expect((await c.post('/api/lists', { name: 'New' })).json).toEqual(OK_DEMO);
    expect((await c.delete(`/api/lists/${U(51)}`)).json).toEqual(OK_DEMO);
    expect((await c.patch('/api/households/me', { name: 'Renamed' })).json).toEqual(OK_DEMO);
    expect(await getJson('/api/stores', c)).toEqual(STORE_ROWS);
    expect(await getJson('/api/stock', c)).toEqual(STOCK);
    expect(await getJson('/api/lists', c)).toEqual(LISTS);
    expect(await getJson('/api/households/me', c)).toEqual(HOUSEHOLD);
  }, { modes: ['demo'] });

  parityTest('login does not create a session: the fixtures are served either way', async () => {
    const c = client();
    const res = await c.post('/api/auth/login', { email: 'demo@stockd.local', password: 'anything' });
    expect(res.status).toBe(200);
    expect(res.json).toEqual(OK_DEMO);
    expect(res.setCookies).toEqual([]);
    expect(c.sessionId).toBeUndefined();
  }, { modes: ['demo'] });
});

// ---- reordering (the one thing kept in memory) ---------------------------

parityDescribe('demo reordering', () => {
  parityTest('PUT /api/lists/order reorders the lists in memory: named ids first, the rest after them in their order', async () => {
    const c = client();
    try {
      const res = await c.put('/api/lists/order', { ids: [U(53), U(51)] });
      expect(res.status).toBe(200);
      expectHeaders(res, jsonHeaders());
      expect(res.json).toEqual(OK_DEMO);
      expect(ids(await getJson('/api/lists', c))).toEqual([U(53), U(51), U(52)]);
      // The order is process-wide, not per client.
      expect(ids(await getJson('/api/lists'))).toEqual([U(53), U(51), U(52)]);
      // Unknown ids are skipped; a single id moves it to the front.
      await c.put('/api/lists/order', { ids: ['nope', U(52)] });
      expect(ids(await getJson('/api/lists', c))).toEqual([U(52), U(53), U(51)]);
      // The list objects themselves are unchanged.
      expect(await getJson('/api/lists', c)).toEqual([LISTS[1], LISTS[2], LISTS[0]]);
    } finally {
      await restoreOrder(c);
    }
    expect(await getJson('/api/lists', c)).toEqual(LISTS);
  }, { modes: ['demo'] });

  parityTest('an order that names no known list, or no id at all, changes nothing', async () => {
    const c = client();
    for (const body of [{ ids: [] }, { ids: ['x', 'y'] }, { ids: [1, 2, 3] }, { ids: [null] }]) {
      const res = await c.put('/api/lists/order', body);
      expect(res.status).toBe(200);
      expect(res.json).toEqual(OK_DEMO);
    }
    expect(await getJson('/api/lists', c)).toEqual(LISTS);
  }, { modes: ['demo'] });

  parityTest('PUT /api/lists/<any>/items/order reorders the items of every group that contains the ids', async () => {
    const c = client();
    try {
      const res = await c.put('/api/lists/any/items/order', { ids: [U(102), U(101), U(108)] });
      expect(res.status).toBe(200);
      expect(res.json).toEqual(OK_DEMO);
      const groups = await getJson(`/api/lists/${U(52)}/items`, c);
      expect(groups.map((g: any) => ids(g.items))).toEqual([
        [U(102), U(101), U(103)],
        [U(104), U(105), U(106)],
        [U(108), U(107)],
      ]);
      // The categories keep their order, items keep their data.
      expect(groups.map((g: any) => g.category.id)).toEqual([U(1), U(2), U(4)]);
      expect(groups[0].items[0]).toEqual(LIST_ITEMS[0].items[1]);
    } finally {
      await restoreOrder(c);
    }
    expect(await getJson(`/api/lists/${U(51)}/items`, c)).toEqual(LIST_ITEMS);
  }, { modes: ['demo'] });

  parityTest('the item order is shared by every list', async () => {
    const c = client();
    try {
      await c.put(`/api/lists/${U(53)}/items/order`, { ids: [U(103)] });
      for (const listId of [U(51), U(52), U(53)]) {
        const groups = await getJson(`/api/lists/${listId}/items`, c);
        expect(ids(groups[0].items)).toEqual([U(103), U(101), U(102)]);
      }
    } finally {
      await restoreOrder(c);
    }
  }, { modes: ['demo'] });

  parityTest('PUT /api/stores/:id/category-order sets the order of that store', async () => {
    const c = client();
    const path = `/api/stores/${U(41)}/category-order`;
    try {
      const res = await c.put(path, { ids: [U(3), 'nope', U(1), U(3), 5] });
      expect(res.status).toBe(200);
      expect(res.json).toEqual(OK_DEMO);
      expect(await getJson('/api/stores', c)).toEqual([{ ...STORES[0], category_order: [U(3), U(1)] }, ...STORE_ROWS.slice(1)]);
      await c.put(path, { ids: [] });
      expect((await getJson('/api/stores', c))[0].category_order).toBeNull();
      await c.put('/api/stores/unknown/category-order', { ids: [U(1)] });
      expect((await getJson('/api/stores', c)).map((s: any) => s.category_order)).toEqual([null, null, null, null]);
    } finally {
      await c.put(path, { ids: STORE_ROWS[0].category_order });
    }
    expect(await getJson('/api/stores', c)).toEqual(STORE_ROWS);
  }, { modes: ['demo'] });

  parityTest('ids that are missing or not an array are 400 "Invalid body" (invalid JSON too)', async () => {
    const c = client();
    for (const path of ['/api/lists/order', '/api/lists/any/items/order', '/api/stores/any/category-order']) {
      for (const body of [{}, { ids: 'abc' }, { ids: null }, { ids: { 0: 'a' } }, { ids: 5 }, []]) {
        const res = await c.put(path, body);
        expect(res.status).toBe(400);
        expectHeaders(res, jsonHeaders());
        expect(res.json).toEqual({ error: 'Invalid body' });
      }
      const bad = await c.put(path, undefined, { body: '{nope' });
      expect(bad.status).toBe(400);
      expect(bad.json).toEqual({ error: 'Invalid body' });
    }
    expect(await getJson('/api/lists', c)).toEqual(LISTS);
  }, { modes: ['demo'] });

  parityTest('other PUTs are plain accepted writes, and GET order paths are not reorders', async () => {
    const c = client();
    const res = await c.put('/api/lists/order/extra', { ids: [U(53)] });
    expect(res.status).toBe(200);
    expect(res.json).toEqual(OK_DEMO);
    expect(await getJson('/api/lists', c)).toEqual(LISTS);
    const get = await c.get('/api/lists/order');
    expect(get.json).toEqual([]);
  }, { modes: ['demo'] });
});

// ---- websocket, database --------------------------------------------------

parityDescribe('demo WebSocket and database', () => {
  parityTest('the WebSocket upgrade is refused with 503 "WebSocket disabled in demo mode", session or not', async () => {
    const raw = await wsUpgradeRaw(client());
    expect(raw.status).toBe(503);
    expect(raw.body).toBe('WebSocket disabled in demo mode');
    expectRawHeaders(raw.headers, { 'content-type': CT.text });
    const plain = await client().get('/api/ws');
    expect(plain.status).toBe(503);
    expect(plain.text).toBe('WebSocket disabled in demo mode');
    const post = await client().post('/api/ws', {});
    expect(post.status).toBe(503);
  }, { modes: ['demo'] });

  parityTest('the database is never touched: no migrations ran, so it has no tables', async () => {
    const rows = (await db()`SELECT COUNT(*) AS c FROM information_schema.tables WHERE table_schema = ${parity.db.database}`) as { c: unknown }[];
    expect(Number(rows[0].c)).toBe(0);
  }, { modes: ['demo'] });

  parityTest('the health check still works', async () => {
    const res = await client().get('/health');
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ status: 'ok', db: 'connected', uptime: expect.any(Number) });
  }, { modes: ['demo'] });
});

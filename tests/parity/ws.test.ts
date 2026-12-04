// WebSocket endpoint /api/ws: upgrade refusals, per-IP connection cap, client
// messages, every server message after each kind of write, household
// isolation, re-validation of open sockets and (Redis mode) the cross-pod
// pub/sub bridge. Contract:
// tests/parity/contract/stock-stores-templates-receipts-ws-demo.md
// (section "WebSocket").

import { afterEach, expect } from 'bun:test';
import { RedisClient } from 'bun';
import {
  CT,
  DB_MODES,
  ParityClient,
  createList,
  db,
  expectRawHeaders,
  matching,
  newHouseholdUser,
  newMember,
  newUser,
  openWs,
  parity,
  parityDescribe,
  parityTest,
  rawHttp,
  uuidV4,
  wsUpgradeRaw,
  type HouseholdUser,
  type WsConnection,
} from './support';

// ---- helpers --------------------------------------------------------------

const open: WsConnection[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((w) => w.close().catch(() => undefined)));
});

async function connect(client: ParityClient, opts: { tls?: boolean } = {}): Promise<WsConnection> {
  const ws = await openWs(client, opts);
  open.push(ws);
  return ws;
}

/** Wait (no sleeping beyond the poll interval) until `fn` returns a truthy value. */
async function waitFor<T>(what: string, fn: () => Promise<T | false | null | undefined>, timeoutMs = 3000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`waitFor timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

interface Scenario {
  a: HouseholdUser;
  m: HouseholdUser;
  o: HouseholdUser;
  wsA: WsConnection;
  wsM: WsConnection;
  wsO: WsConnection;
}

/** Household with an admin and a member, both connected, plus a connected outsider in another household. */
async function scenario(): Promise<Scenario> {
  const a = await newHouseholdUser();
  const m = await newMember(a.household);
  const o = await newHouseholdUser();
  const wsA = await connect(a.client);
  const wsM = await connect(m.client);
  const wsO = await connect(o.client);
  return { a, m, o, wsA, wsM, wsO };
}

/** Run a write, then expect exactly these messages on both household sockets, in order. */
async function expectBroadcast(s: Scenario, write: () => Promise<{ status: number }>, status: number, ...expected: unknown[]) {
  const res = await write();
  expect(res.status).toBe(status);
  for (const e of expected) {
    expect(await s.wsA.next()).toStrictEqual(e);
    expect(await s.wsM.next()).toStrictEqual(e);
  }
}

/** Afterwards: nothing else arrived anywhere (extra messages, the outsider). */
async function expectQuiet(s: Scenario) {
  expect(await s.wsA.drain(250)).toEqual([]);
  expect(await s.wsM.drain(50)).toEqual([]);
  expect(await s.wsO.drain(50)).toEqual([]);
}

const redisUrl = () => process.env.REDIS_URL ?? 'redis://127.0.0.1:36379/0';

/** Close code of a socket that failed re-validation (fixed after the Go port). */
const CLOSE_UNAUTHORIZED = 4001;

/** The socket is closed by the server within `timeoutMs`; resolves with the close code. */
async function closedWithin(ws: WsConnection, timeoutMs = 2000): Promise<number> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`socket still open after ${timeoutMs} ms`)), timeoutMs);
  });
  try {
    return await Promise.race([ws.closed, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Several re-validation rounds (WS_REVALIDATE_MS, 500 ms in the suite). */
const severalRounds = () => new Promise((r) => setTimeout(r, parity.wsRevalidateMs * 4));

// ---- upgrade --------------------------------------------------------------

parityDescribe('WS upgrade', () => {
  parityTest('a member of a household upgrades: 101 with exactly the handshake headers', async () => {
    const { client } = await newHouseholdUser();
    const raw = await wsUpgradeRaw(client);
    expect(raw.status).toBe(101);
    // No router, so no security headers on the handshake.
    expectRawHeaders(raw.headers, {
      upgrade: 'websocket',
      'sec-websocket-accept': matching(/^[A-Za-z0-9+/]{27}=$/),
    });
  });

  parityTest('no session cookie is 401 "Unauthorized" as text/plain without security headers', async () => {
    const raw = await wsUpgradeRaw(new ParityClient());
    expect(raw.status).toBe(401);
    expect(raw.body).toBe('Unauthorized');
    expectRawHeaders(raw.headers, { 'content-type': CT.text });
  });

  parityTest('an unknown or malformed session id is 401', async () => {
    const client = new ParityClient();
    client.cookies.set('session', crypto.randomUUID());
    expect((await wsUpgradeRaw(client)).status).toBe(401);
    client.cookies.set('session', 'garbage');
    const raw = await wsUpgradeRaw(client);
    expect(raw.status).toBe(401);
    expect(raw.body).toBe('Unauthorized');
  });

  parityTest('a logged-in user without a household is 401 too', async () => {
    const { client } = await newUser();
    const raw = await wsUpgradeRaw(client);
    expect(raw.status).toBe(401);
    expect(raw.body).toBe('Unauthorized');
    expectRawHeaders(raw.headers, { 'content-type': CT.text });
  });

  parityTest('QUIRK: the route ignores the method; a plain GET with a valid session fails with 500 "WebSocket upgrade failed"', async () => {
    const { client } = await newHouseholdUser();
    const get = await client.get('/api/ws');
    expect(get.status).toBe(500);
    expect(get.text).toBe('WebSocket upgrade failed');
    expectRawHeaders(Object.fromEntries(get.headers.entries()), { 'content-type': CT.text });

    const post = await client.post('/api/ws', { a: 1 });
    expect(post.status).toBe(500);
    expect(post.text).toBe('WebSocket upgrade failed');

    const anon = await new ParityClient().delete('/api/ws');
    expect(anon.status).toBe(401);
    expect(anon.text).toBe('Unauthorized');
    expectRawHeaders(Object.fromEntries(anon.headers.entries()), { 'content-type': CT.text });
  });

  parityTest('/api/ws is behind the DDoS guard: requests count towards RATE_LIMIT_RPS and a blocked IP gets 429 instead of an upgrade', async () => {
    const flooder = new ParityClient();
    const statuses: number[] = [];
    for (let sent = 0; sent < parity.rateLimitRps; sent += 10) {
      const n = Math.min(10, parity.rateLimitRps - sent);
      statuses.push(...(await Promise.all(Array.from({ length: n }, () => flooder.get('/api/ws')))).map((r) => r.status));
    }
    expect(statuses).toEqual(Array(parity.rateLimitRps).fill(401));

    // Request RATE_LIMIT_RPS+1 from that IP is a valid upgrade handshake with a
    // valid session: the guard answers before the upgrade.
    const member = await newHouseholdUser();
    const blocked = new ParityClient({ ip: flooder.ip });
    blocked.cookies.set('session', member.client.cookies.get('session')!);
    const raw = await wsUpgradeRaw(blocked);
    expect(raw.status).toBe(429);
    expect(raw.body).toBe('Too Many Requests');
    expectRawHeaders(raw.headers, { 'content-type': CT.text, 'retry-after': String(parity.rateLimitBlockSecs) });

    // The block covers the rest of the API too, and other IPs are unaffected.
    expect((await flooder.get('/api/stock')).status).toBe(429);
    expect((await wsUpgradeRaw(member.client)).status).toBe(101);
  });

  parityTest('the same endpoint works over TLS and shares state with the plain listener', async () => {
    const { client } = await newHouseholdUser();
    const ws = await connect(client, { tls: true });
    ws.ws.send(JSON.stringify({ type: 'PING' }));
    expect(await ws.next()).toStrictEqual({ type: 'PONG' });
    expect((await client.post('/api/stores', { name: 'Aldi' })).status).toBe(201);
    expect(await ws.next()).toStrictEqual({ type: 'STORES_UPDATED', payload: {} });
  });
}, { modes: DB_MODES });

// ---- per-IP connection cap ------------------------------------------------

parityDescribe('WS per-IP connection cap', () => {
  parityTest('the 6th connection of one IP is 429 "Too many connections", even before authentication; other IPs are unaffected', async () => {
    const { client } = await newHouseholdUser();
    for (let i = 0; i < 5; i++) await connect(client);

    // The counter is raised right after the upgrade; poll until it shows.
    const refused = await waitFor('6th connection refused', async () => {
      const raw = await wsUpgradeRaw(client);
      return raw.status === 429 ? raw : false;
    });
    expect(refused.body).toBe('Too many connections');
    expectRawHeaders(refused.headers, { 'content-type': CT.text });

    // Checked before the session: an anonymous request from the same IP is 429, not 401.
    const anonymous = await wsUpgradeRaw(new ParityClient({ ip: client.ip }));
    expect(anonymous.status).toBe(429);
    expect(anonymous.body).toBe('Too many connections');

    // A client on another IP is not affected.
    const other = await newHouseholdUser();
    expect((await wsUpgradeRaw(other.client)).status).toBe(101);
  });

  parityTest('closing a connection frees a slot', async () => {
    const { client } = await newHouseholdUser();
    const sockets: WsConnection[] = [];
    for (let i = 0; i < 5; i++) sockets.push(await connect(client));
    await waitFor('cap reached', async () => (await wsUpgradeRaw(client)).status === 429);
    await sockets[0].close();
    const ok = await waitFor('slot freed', async () => {
      const raw = await wsUpgradeRaw(client);
      return raw.status === 101 ? raw : false;
    });
    expect(ok.status).toBe(101);
  });

  parityTest('the cap counts all listeners: plain and TLS connections of one IP share it', async () => {
    const { client } = await newHouseholdUser();
    for (let i = 0; i < 3; i++) await connect(client);
    for (let i = 0; i < 2; i++) await connect(client, { tls: true });
    const refused = await waitFor('6th refused', async () => {
      const raw = await wsUpgradeRaw(client);
      return raw.status === 429 ? raw : false;
    });
    expect(refused.body).toBe('Too many connections');
  });

  parityTest('a refused upgrade (401) does not use up a slot', async () => {
    const { client } = await newUser();
    for (let i = 0; i < 8; i++) expect((await wsUpgradeRaw(client)).status).toBe(401);
    // Once the user has a household the upgrade works: eight refusals used up no slot.
    expect((await client.post('/api/households', { name: 'Home' })).status).toBe(201);
    expect((await wsUpgradeRaw(client)).status).toBe(101);
  });
}, { modes: DB_MODES });

parityDescribe('WS per-IP counter in Redis', () => {
  parityTest('wsip:<ip> counts the open connections, has a 1 hour TTL and stays at 0 after they close', async () => {
    const redis = new RedisClient(redisUrl());
    try {
      const { client } = await newHouseholdUser();
      const key = `wsip:${client.ip}`;
      expect(await redis.get(key)).toBeNull();
      const w1 = await connect(client);
      const w2 = await connect(client);
      await waitFor('counter is 2', async () => (await redis.get(key)) === '2');
      const ttl = await redis.ttl(key);
      expect(ttl).toBeGreaterThan(3500);
      expect(ttl).toBeLessThanOrEqual(3600);
      await w1.close();
      await waitFor('counter is 1', async () => (await redis.get(key)) === '1');
      await w2.close();
      await waitFor('counter is 0', async () => (await redis.get(key)) === '0');
    } finally {
      redis.close();
    }
  });

  parityTest('a counter at the cap in Redis refuses the upgrade; below it allows it', async () => {
    const redis = new RedisClient(redisUrl());
    try {
      const { client } = await newHouseholdUser();
      const key = `wsip:${client.ip}`;
      await redis.set(key, '5');
      const refused = await wsUpgradeRaw(client);
      expect(refused.status).toBe(429);
      expect(refused.body).toBe('Too many connections');
      await redis.set(key, '4');
      expect((await wsUpgradeRaw(client)).status).toBe(101);
    } finally {
      redis.close();
    }
  });
}, { modes: ['redis'] });

// ---- client messages ------------------------------------------------------

parityDescribe('WS client messages', () => {
  parityTest('the server sends nothing on its own after connecting (no keepalive, no hello)', async () => {
    const { client } = await newHouseholdUser();
    const ws = await connect(client);
    expect(await ws.drain(600)).toEqual([]);
  });

  parityTest('{"type":"PING"} is answered with exactly {"type":"PONG"} on that socket only', async () => {
    const a = await newHouseholdUser();
    const m = await newMember(a.household);
    const wsA = await connect(a.client);
    const wsM = await connect(m.client);
    wsA.ws.send(JSON.stringify({ type: 'PING' }));
    expect(await wsA.next()).toStrictEqual({ type: 'PONG' });
    wsA.ws.send(JSON.stringify({ type: 'PING', extra: 1 }));
    wsA.ws.send('{"type":"PING"}');
    expect(await wsA.next()).toStrictEqual({ type: 'PONG' });
    expect(await wsA.next()).toStrictEqual({ type: 'PONG' });
    expect(await wsM.drain(250)).toEqual([]);
  });

  parityTest('a binary frame holding the PING JSON is answered too', async () => {
    const { client } = await newHouseholdUser();
    const ws = await connect(client);
    ws.ws.send(new TextEncoder().encode('{"type":"PING"}'));
    expect(await ws.next()).toStrictEqual({ type: 'PONG' });
  });

  parityTest('anything else is ignored silently and the connection stays open', async () => {
    const { client } = await newHouseholdUser();
    const ws = await connect(client);
    const junk = ['not json', '', '{}', 'null', '[]', '5', '"PING"', '{"type":"ping"}', '{"type":"PONG"}', '{"type":"STOCK_UPDATED","payload":{}}', '{"type":'];
    for (const j of junk) ws.ws.send(j);
    expect(await ws.drain(400)).toEqual([]);
    // Still alive and in sync: the next PING gets the first (and only) PONG.
    ws.ws.send('{"type":"PING"}');
    expect(await ws.next()).toStrictEqual({ type: 'PONG' });
    expect(await ws.drain(150)).toEqual([]);
  });

  parityTest('Bun default: a message of exactly 16 MiB is accepted (and ignored), one byte more closes the socket with 1009', async () => {
    const { client } = await newHouseholdUser();
    const ws = await connect(client);
    ws.ws.send('x'.repeat(16 * 1024 * 1024));
    ws.ws.send('{"type":"PING"}');
    expect(await ws.next(8000)).toStrictEqual({ type: 'PONG' });
    ws.ws.send('x'.repeat(16 * 1024 * 1024 + 1));
    expect(await ws.closed).toBe(1009);
  }, { timeout: 20000 });

  parityTest('Bun default: no per-message compression is negotiated even when the client offers it', async () => {
    const { client } = await newHouseholdUser();
    const key = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64');
    const raw = await rawHttp(
      [
        'GET /api/ws HTTP/1.1',
        'Host: 127.0.0.1',
        'Upgrade: websocket',
        'Connection: Upgrade',
        'Sec-WebSocket-Version: 13',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Extensions: permessage-deflate; client_max_window_bits',
        `X-Forwarded-For: ${client.ip}`,
        `Cookie: ${client.cookieHeader()}`,
      ].join('\r\n') + '\r\n\r\n',
    );
    expect(raw.status).toBe(101);
    expect(Object.keys(raw.headers)).not.toContain('sec-websocket-extensions');
  });

  parityTest('client messages are never broadcast to the household', async () => {
    const a = await newHouseholdUser();
    const m = await newMember(a.household);
    const wsA = await connect(a.client);
    const wsM = await connect(m.client);
    wsA.ws.send(JSON.stringify({ type: 'STOCK_UPDATED', payload: {} }));
    wsA.ws.send(JSON.stringify({ type: 'CHAT', payload: 'hi' }));
    expect(await wsM.drain(300)).toEqual([]);
  });
}, { modes: DB_MODES });

// ---- server messages after writes ----------------------------------------

parityDescribe('WS broadcasts: stock', () => {
  parityTest('add, update and delete send STOCK_UPDATED {} to both members, never to another household', async () => {
    const s = await scenario();
    const created = { id: '' };
    await expectBroadcast(s, async () => {
      const r = await s.a.client.post('/api/stock', { name: 'Milk', quantity: 2 });
      created.id = r.json?.id;
      return r;
    }, 201, { type: 'STOCK_UPDATED', payload: {} });
    await expectBroadcast(s, () => s.m.client.patch(`/api/stock/${created.id}`, { quantity: 5 }), 200, { type: 'STOCK_UPDATED', payload: {} });
    await expectBroadcast(s, () => s.a.client.delete(`/api/stock/${created.id}`), 200, { type: 'STOCK_UPDATED', payload: {} });
    // QUIRK: deleting something that does not exist is announced as well.
    await expectBroadcast(s, () => s.a.client.delete('/api/stock/00000000-0000-4000-8000-000000000000'), 200, { type: 'STOCK_UPDATED', payload: {} });
    await expectQuiet(s);
  });

  parityTest('failed stock writes send nothing', async () => {
    const s = await scenario();
    expect((await s.a.client.post('/api/stock', { name: '' })).status).toBe(400);
    expect((await s.a.client.patch('/api/stock/00000000-0000-4000-8000-000000000000', { quantity: 1 })).status).toBe(404);
    const row = await s.a.client.post('/api/stock', { name: 'Milk' });
    expect(await s.wsA.next()).toStrictEqual({ type: 'STOCK_UPDATED', payload: {} });
    expect(await s.wsM.next()).toStrictEqual({ type: 'STOCK_UPDATED', payload: {} });
    expect((await s.a.client.patch(`/api/stock/${row.json.id}`, { quantity: 'abc' })).status).toBe(400);
    expect((await s.a.client.patch(`/api/stock/${row.json.id}`, {})).status).toBe(400);
    await expectQuiet(s);
  });

  parityTest('auto-replenish announces the new list item (ITEM_ADDED, without listId) before STOCK_UPDATED', async () => {
    const s = await scenario();
    const list = await createList(s.a.client, { name: 'Weekly' });
    await s.wsA.next();
    await s.wsM.next();
    expect((await s.a.client.patch('/api/households/me', { replenish_list_id: list.id })).status).toBe(200);
    await s.wsA.next();
    await s.wsM.next();
    const row = await s.a.client.post('/api/stock', { name: 'Milk', quantity: 5, unit: 'l' });
    await s.wsA.next();
    await s.wsM.next();
    await s.a.client.patch(`/api/stock/${row.json.id}`, { min_quantity: 2, target_quantity: 6, auto_replenish: true });
    await s.wsA.next();
    await s.wsM.next();

    const added = { type: 'ITEM_ADDED', payload: { id: uuidV4(), list_id: list.id, name: 'Milk', quantity: 5, unit: 'l', is_checked: false } };
    await expectBroadcast(s, () => s.m.client.patch(`/api/stock/${row.json.id}`, { quantity: 1 }), 200, added, { type: 'STOCK_UPDATED', payload: {} });
    // Second time: already on the list, so only STOCK_UPDATED.
    await expectBroadcast(s, () => s.m.client.patch(`/api/stock/${row.json.id}`, { quantity: 0 }), 200, { type: 'STOCK_UPDATED', payload: {} });
    await expectQuiet(s);
  });

  parityTest('a replenished item without a unit announces unit null', async () => {
    const s = await scenario();
    const list = await createList(s.a.client, { name: 'Weekly' });
    await s.a.client.patch('/api/households/me', { replenish_list_id: list.id });
    const row = await s.a.client.post('/api/stock', { name: 'Salt', quantity: 5 });
    await s.a.client.patch(`/api/stock/${row.json.id}`, { min_quantity: 2, auto_replenish: true });
    await s.wsA.drain(300);
    await s.wsM.drain(50);
    await s.a.client.patch(`/api/stock/${row.json.id}`, { quantity: 1 });
    expect(await s.wsM.next()).toStrictEqual({
      type: 'ITEM_ADDED',
      payload: { id: uuidV4(), list_id: list.id, name: 'Salt', quantity: 1, unit: null, is_checked: false },
    });
    expect(await s.wsM.next()).toStrictEqual({ type: 'STOCK_UPDATED', payload: {} });
  });
}, { modes: DB_MODES });

parityDescribe('WS broadcasts: stores and templates', () => {
  parityTest('stores: create and delete send STORES_UPDATED {}; a duplicate name sends nothing', async () => {
    const s = await scenario();
    let id = '';
    await expectBroadcast(s, async () => {
      const r = await s.a.client.post('/api/stores', { name: 'Aldi' });
      id = r.json?.id;
      return r;
    }, 201, { type: 'STORES_UPDATED', payload: {} });
    expect((await s.m.client.post('/api/stores', { name: 'aldi' })).status).toBe(200);
    expect((await s.m.client.post('/api/stores', { name: '' })).status).toBe(400);
    await expectBroadcast(s, () => s.m.client.delete(`/api/stores/${id}`), 200, { type: 'STORES_UPDATED', payload: {} });
    // QUIRK: deleting an unknown store is announced.
    await expectBroadcast(s, () => s.a.client.delete('/api/stores/00000000-0000-4000-8000-000000000000'), 200, { type: 'STORES_UPDATED', payload: {} });
    await expectQuiet(s);
  });

  parityTest('templates: create, update, delete send TEMPLATES_UPDATED {}; create-list sends LIST_UPDATED { id }', async () => {
    const s = await scenario();
    let id = '';
    const updated = { type: 'TEMPLATES_UPDATED', payload: {} };
    await expectBroadcast(s, async () => {
      const r = await s.a.client.post('/api/templates', { name: 'T', items: [{ name: 'x' }] });
      id = r.json?.id;
      return r;
    }, 201, updated);
    await expectBroadcast(s, () => s.m.client.patch(`/api/templates/${id}`, { name: 'T2' }), 200, updated);
    // Even an update that changes nothing is announced.
    await expectBroadcast(s, () => s.m.client.patch(`/api/templates/${id}`, {}), 200, updated);

    let listId = '';
    await expectBroadcast(s, async () => {
      const r = await s.a.client.post(`/api/templates/${id}/create-list`, {});
      listId = r.json?.id;
      return r;
    }, 201, { type: 'LIST_UPDATED', payload: { id: uuidV4() } });
    expect((await s.a.client.get('/api/lists')).json.map((l: any) => l.id)).toContain(listId);

    await expectBroadcast(s, () => s.a.client.delete(`/api/templates/${id}`), 200, updated);
    // Unknown template: announced as well.
    await expectBroadcast(s, () => s.a.client.delete('/api/templates/00000000-0000-4000-8000-000000000000'), 200, updated);
    // A 404 on update or create-list sends nothing.
    expect((await s.a.client.patch('/api/templates/00000000-0000-4000-8000-000000000000', { name: 'x' })).status).toBe(404);
    expect((await s.a.client.post('/api/templates/00000000-0000-4000-8000-000000000000/create-list', {})).status).toBe(404);
    await expectQuiet(s);
  });
}, { modes: DB_MODES });

parityDescribe('WS broadcasts: lists and items', () => {
  parityTest('lists: create, update, reorder, archive, clear and delete', async () => {
    const s = await scenario();
    let list = { id: '' };
    await expectBroadcast(s, async () => {
      const r = await s.a.client.post('/api/lists', { name: 'Weekly' });
      list = r.json;
      return r;
    }, 201, { type: 'LIST_UPDATED', payload: { id: uuidV4(), name: 'Weekly' } });

    // The update payload echoes the validated body fields next to the id.
    await expectBroadcast(
      s,
      () => s.m.client.patch(`/api/lists/${list.id}`, { name: 'Renamed', emoji: '🍎', is_archived: false, ignored: 1 }),
      200,
      { type: 'LIST_UPDATED', payload: { id: list.id, name: 'Renamed', emoji: '🍎', is_archived: false } },
    );
    await expectBroadcast(
      s,
      () => s.m.client.patch(`/api/lists/${list.id}`, { store: null, store_ids: [] }),
      200,
      { type: 'LIST_UPDATED', payload: { id: list.id, store: null, store_ids: [] } },
    );
    await expectBroadcast(s, () => s.a.client.put('/api/lists/order', { ids: [list.id] }), 200, { type: 'LIST_UPDATED', payload: { reordered: true } });

    // Clear sends two messages: the list, then its items.
    await expectBroadcast(
      s,
      () => s.a.client.post(`/api/lists/${list.id}/clear`),
      200,
      { type: 'LIST_UPDATED', payload: { id: list.id, cleared: true } },
      { type: 'ITEM_UPDATED', payload: { listId: list.id } },
    );
    await expectBroadcast(s, () => s.a.client.post(`/api/lists/${list.id}/archive`), 200, { type: 'LIST_UPDATED', payload: { id: list.id, archived: true } });
    await expectBroadcast(s, () => s.m.client.delete(`/api/lists/${list.id}`), 200, { type: 'LIST_DELETED', payload: { id: list.id } });
    await expectQuiet(s);
  });

  parityTest('items: add, edit, toggle (by the acting user), reorder, delete', async () => {
    const s = await scenario();
    const list = await createList(s.a.client, { name: 'Weekly' });
    await s.wsA.next();
    await s.wsM.next();

    let item = { id: '' };
    // The announced item has the same shape as the response; without a unit the key is absent.
    await expectBroadcast(s, async () => {
      const r = await s.a.client.post(`/api/lists/${list.id}/items`, { name: 'Milk', quantity: 2 });
      item = r.json;
      return r;
    }, 201, {
      type: 'ITEM_ADDED',
      payload: { id: uuidV4(), list_id: list.id, name: 'Milk', quantity: 2, is_checked: false, listId: list.id },
    });
    await expectBroadcast(s, () => s.m.client.post(`/api/lists/${list.id}/items`, { name: 'Eggs', unit: 'Stk' }), 201, {
      type: 'ITEM_ADDED',
      payload: { id: uuidV4(), list_id: list.id, name: 'Eggs', quantity: 1, unit: 'Stk', is_checked: false, listId: list.id },
    });

    await expectBroadcast(s, () => s.m.client.patch(`/api/lists/${list.id}/items/${item.id}`, { quantity: 3, note: 'ripe' }), 200, {
      type: 'ITEM_UPDATED',
      payload: { itemId: item.id, listId: list.id },
    });

    // checked_by is the username of whoever toggled, here the member.
    await expectBroadcast(s, () => s.m.client.patch(`/api/lists/${list.id}/items/${item.id}`, { is_checked: true }), 200, {
      type: 'ITEM_TOGGLED',
      payload: { itemId: item.id, listId: list.id, is_checked: true, checked_by: s.m.username },
    });
    // Toggling together with other fields sends only the toggle.
    await expectBroadcast(s, () => s.a.client.patch(`/api/lists/${list.id}/items/${item.id}`, { is_checked: false, quantity: 4 }), 200, {
      type: 'ITEM_TOGGLED',
      payload: { itemId: item.id, listId: list.id, is_checked: false, checked_by: s.a.username },
    });

    await expectBroadcast(s, () => s.a.client.put(`/api/lists/${list.id}/items/order`, { ids: [item.id] }), 200, {
      type: 'ITEM_UPDATED',
      payload: { listId: list.id },
    });
    await expectBroadcast(s, () => s.a.client.delete(`/api/lists/${list.id}/items/${item.id}`), 200, {
      type: 'ITEM_DELETED',
      payload: { itemId: item.id, listId: list.id },
    });
    await expectQuiet(s);
  });

  parityTest('unchecking an item can replenish stock first: ITEM_ADDED, then ITEM_TOGGLED', async () => {
    const s = await scenario();
    const list = await createList(s.a.client, { name: 'Weekly' });
    const other = await createList(s.a.client, { name: 'Other' });
    await s.a.client.patch('/api/households/me', { replenish_list_id: other.id });
    const row = await s.a.client.post('/api/stock', { name: 'Milk', quantity: 5, unit: 'l' });
    await s.a.client.patch(`/api/stock/${row.json.id}`, { min_quantity: 2, target_quantity: 6, auto_replenish: true });
    const item = await s.a.client.post(`/api/lists/${list.id}/items`, { name: 'Milk', quantity: 4, unit: 'l' });
    await s.a.client.patch(`/api/lists/${list.id}/items/${item.json.id}`, { is_checked: true });
    await s.wsA.drain(400);
    await s.wsM.drain(50);
    // Stock is 5 + 4 = 9; unchecking subtracts 4 again (5), still above the minimum: nothing replenished.
    await expectBroadcast(s, () => s.a.client.patch(`/api/lists/${list.id}/items/${item.json.id}`, { is_checked: false }), 200, {
      type: 'ITEM_TOGGLED',
      payload: { itemId: item.json.id, listId: list.id, is_checked: false, checked_by: s.a.username },
    });
    // Check again (stock 9), lower the stock by hand to the minimum: replenish announces itself first.
    await s.a.client.patch(`/api/lists/${list.id}/items/${item.json.id}`, { is_checked: true });
    await s.wsA.drain(300);
    await s.wsM.drain(50);
    await s.a.client.patch(`/api/stock/${row.json.id}`, { quantity: 3.5 });
    await s.wsA.drain(300);
    await s.wsM.drain(50);
    // Stock 3.5, unchecking subtracts 4 -> 0 (floor), 0 <= minimum: item added to the replenish list.
    await expectBroadcast(
      s,
      () => s.a.client.patch(`/api/lists/${list.id}/items/${item.json.id}`, { is_checked: false }),
      200,
      { type: 'ITEM_ADDED', payload: { id: uuidV4(), list_id: other.id, name: 'Milk', quantity: 6, unit: 'l', is_checked: false } },
      { type: 'ITEM_TOGGLED', payload: { itemId: item.json.id, listId: list.id, is_checked: false, checked_by: s.a.username } },
    );
    await expectQuiet(s);
  });

  parityTest('deleting a catalog entry sends ITEM_DELETED { listId } per affected list, then STOCK_UPDATED if stock was removed', async () => {
    const s = await scenario();
    const l1 = await createList(s.a.client, { name: 'One' });
    const l2 = await createList(s.a.client, { name: 'Two' });
    await s.a.client.post(`/api/lists/${l1.id}/items`, { name: 'Milk' });
    await s.a.client.post(`/api/lists/${l2.id}/items`, { name: 'Milk' });
    await s.a.client.post('/api/stock', { name: 'Milk' });
    await s.wsA.drain(400);
    await s.wsM.drain(50);
    const history = await s.a.client.get('/api/households/me/history?q=Milk');
    const res = await s.a.client.delete(`/api/items/history/${history.json[0].id}`);
    expect(res.status).toBe(200);
    for (const ws of [s.wsA, s.wsM]) {
      const got = await Promise.all([ws.next(), ws.next(), ws.next()]);
      const listIds = got.slice(0, 2).map((m) => {
        expect(m.type).toBe('ITEM_DELETED');
        expect(Object.keys(m.payload)).toEqual(['listId']);
        return m.payload.listId;
      });
      expect([...listIds].sort()).toEqual([l1.id, l2.id].sort());
      expect(got[2]).toStrictEqual({ type: 'STOCK_UPDATED', payload: {} });
    }
    await expectQuiet(s);
  });

  parityTest('writes that are rejected or only read send nothing', async () => {
    const s = await scenario();
    const list = await createList(s.a.client, { name: 'Weekly' });
    await s.wsA.next();
    await s.wsM.next();
    expect((await s.a.client.post(`/api/lists/${list.id}/items`, { name: '' })).status).toBe(400);
    expect((await s.a.client.patch(`/api/lists/${list.id}`, {})).status).toBe(400);
    expect((await s.a.client.get('/api/lists')).status).toBe(200);
    expect((await s.a.client.get(`/api/lists/${list.id}/items`)).status).toBe(200);
    expect((await s.o.client.patch(`/api/lists/${list.id}`, { name: 'Hijack' })).status).toBe(404);
    expect((await s.o.client.delete(`/api/lists/${list.id}`)).status).toBe(404);
    await expectQuiet(s);
  });

  parityTest('item history writes (create, update) and receipts without ticks send nothing', async () => {
    const s = await scenario();
    const created = await s.a.client.post('/api/items/history', { name: 'Flour' });
    expect(created.status).toBe(201);
    expect((await s.a.client.patch(`/api/items/history/${created.json.id}`, { name: 'Flour 2' })).status).toBe(200);
    await expectQuiet(s);
  });
}, { modes: DB_MODES });

parityDescribe('WS broadcasts: receipts, categories, households', () => {
  parityTest('a receipt that ticks items sends one ITEM_TOGGLED per matched line, nothing for the upload itself', async () => {
    const s = await scenario();
    const list = await createList(s.a.client, { name: 'Weekly' });
    const tomaten = await s.a.client.post(`/api/lists/${list.id}/items`, { name: 'Tomaten' });
    const milch = await s.a.client.post(`/api/lists/${list.id}/items`, { name: 'Milch' });
    await s.wsA.drain(400);
    await s.wsM.drain(50);

    const f = new FormData();
    f.append('image', new File([new Uint8Array([1, 2, 3])], 'r.png', { type: 'image/png' }));
    f.append('list_id', list.id);
    f.append('items', JSON.stringify([{ name: 'Milch', quantity: 1, price: 1 }, { name: 'Tomaten', quantity: 1, price: 2 }, { name: 'Gurke' }]));
    // Both lines score 100: the order follows the receipt lines.
    await expectBroadcast(
      s,
      () => s.m.client.post('/api/receipts', undefined, { body: f }),
      201,
      { type: 'ITEM_TOGGLED', payload: { itemId: milch.json.id, listId: list.id, is_checked: true, checked_by: s.m.username } },
      { type: 'ITEM_TOGGLED', payload: { itemId: tomaten.json.id, listId: list.id, is_checked: true, checked_by: s.m.username } },
    );
    await expectQuiet(s);

    const plain = new FormData();
    plain.append('image', new File([new Uint8Array([1])], 'r.png', { type: 'image/png' }));
    expect((await s.a.client.post('/api/receipts', undefined, { body: plain })).status).toBe(201);
    await expectQuiet(s);
  });

  parityTest('categories: create, setup and update send CATEGORIES_UPDATED {}', async () => {
    const s = await scenario();
    const updated = { type: 'CATEGORIES_UPDATED', payload: {} };
    let id = '';
    await expectBroadcast(s, async () => {
      const r = await s.a.client.post('/api/categories', { name: 'Own', emoji: '🏠' });
      id = r.json?.id;
      return r;
    }, 201, updated);
    await expectBroadcast(s, () => s.m.client.patch(`/api/categories/${id}`, { name: 'Own 2' }), 200, updated);
    const defaults = await s.a.client.get('/api/categories/defaults');
    await expectBroadcast(s, () => s.a.client.post('/api/categories/setup', { categories: [{ id: defaults.json[0].id, name: 'Setup' }] }), 201, updated);
    // Setup with nothing selected is announced as well.
    await expectBroadcast(s, () => s.a.client.post('/api/categories/setup', { categories: [] }), 201, updated);
    expect((await s.a.client.patch(`/api/categories/${id}`, {})).status).toBe(400);
    await expectQuiet(s);
  });

  parityTest('households: join, settings, role change, kick and leave send HOUSEHOLD_UPDATED {}; invite changes send nothing', async () => {
    const s = await scenario();
    const updated = { type: 'HOUSEHOLD_UPDATED', payload: {} };

    // Creating a household and handing out invites is silent.
    expect((await s.a.client.post('/api/households/invite/rotate')).status).toBe(200);
    expect((await s.a.client.post('/api/households/invite/link')).status).toBe(201);
    await expectQuiet(s);

    const rotated = await s.a.client.get('/api/households/me');
    const joiner = await newUser();
    await expectBroadcast(s, () => joiner.client.post('/api/households/join', { invite_code: rotated.json.invite_code }), 200, updated);

    await expectBroadcast(s, () => s.a.client.patch('/api/households/me', { name: 'Renamed' }), 200, updated);
    await expectBroadcast(s, () => s.a.client.patch(`/api/households/members/${joiner.id}`, { role: 'admin' }), 200, updated);
    await expectBroadcast(s, () => s.a.client.patch(`/api/households/members/${joiner.id}`, { role: 'member' }), 200, updated);
    await expectBroadcast(s, () => s.a.client.delete(`/api/households/members/${joiner.id}`), 200, updated);
    await expectBroadcast(s, () => s.m.client.post('/api/households/leave'), 200, updated);
    expect((await s.m.client.patch('/api/households/me', { name: 'x' })).status).toBe(403);
    await expectQuiet(s);
  });

}, { modes: DB_MODES });

// ---- re-validation (fixed after the Go port) -------------------------------

parityDescribe('WS re-validation', () => {
  parityTest('a member who leaves the household has the socket closed with 4001; the rest of the household keeps receiving', async () => {
    const s = await scenario();
    expect((await s.m.client.post('/api/households/leave')).status).toBe(200);
    expect(await s.wsA.next()).toStrictEqual({ type: 'HOUSEHOLD_UPDATED', payload: {} });
    expect(await s.wsM.next()).toStrictEqual({ type: 'HOUSEHOLD_UPDATED', payload: {} });
    expect(await closedWithin(s.wsM)).toBe(CLOSE_UNAUTHORIZED);

    // The leaver no longer receives the old household's messages.
    expect((await s.a.client.post('/api/stores', { name: 'Aldi' })).status).toBe(201);
    expect(await s.wsA.next()).toStrictEqual({ type: 'STORES_UPDATED', payload: {} });
    expect(await s.wsM.drain(50)).toEqual([]);
    await expectQuiet(s);
  });

  parityTest('a kicked member has every socket closed with 4001', async () => {
    const a = await newHouseholdUser();
    const m = await newMember(a.household);
    const wsA = await connect(a.client);
    const m1 = await connect(m.client);
    const m2 = await connect(m.client, { tls: true });
    expect((await a.client.delete(`/api/households/members/${m.id}`)).status).toBe(200);
    expect(await closedWithin(m1)).toBe(CLOSE_UNAUTHORIZED);
    expect(await closedWithin(m2)).toBe(CLOSE_UNAUTHORIZED);
    expect(await wsA.next()).toStrictEqual({ type: 'HOUSEHOLD_UPDATED', payload: {} });
    wsA.ws.send(JSON.stringify({ type: 'PING' }));
    expect(await wsA.next()).toStrictEqual({ type: 'PONG' });
  });

  parityTest('logging out closes the session\'s sockets with 4001 within about 2 s; other sessions of the household stay open', async () => {
    const a = await newHouseholdUser();
    const m = await newMember(a.household);
    const wsA = await connect(a.client);
    const wsM = await connect(m.client);
    expect((await m.client.post('/api/auth/logout')).status).toBe(200);
    expect(await closedWithin(wsM)).toBe(CLOSE_UNAUTHORIZED);
    expect((await a.client.post('/api/stores', { name: 'Aldi' })).status).toBe(201);
    expect(await wsA.next()).toStrictEqual({ type: 'STORES_UPDATED', payload: {} });
    expect(await wsM.drain(50)).toEqual([]);
  });

  parityTest('a session deleted directly in the database (e.g. by another pod) is noticed, cached or not', async () => {
    const { client } = await newHouseholdUser();
    const ws = await connect(client);
    // The session still answers HTTP from the Redis cache (Redis mode), but the
    // re-validation reads MySQL.
    expect((await client.get('/api/auth/me')).status).toBe(200);
    await db()`DELETE FROM sessions WHERE id = ${client.cookies.get('session')!}`;
    expect(await closedWithin(ws)).toBe(CLOSE_UNAUTHORIZED);
  });

  parityTest('a valid socket stays open across several re-validation rounds', async () => {
    const a = await newHouseholdUser();
    const m = await newMember(a.household);
    const wsA = await connect(a.client);
    const wsM = await connect(m.client);
    await severalRounds();
    expect(wsA.ws.readyState).toBe(WebSocket.OPEN);
    expect(wsM.ws.readyState).toBe(WebSocket.OPEN);
    expect((await a.client.post('/api/stores', { name: 'Aldi' })).status).toBe(201);
    expect(await wsA.next()).toStrictEqual({ type: 'STORES_UPDATED', payload: {} });
    expect(await wsM.next()).toStrictEqual({ type: 'STORES_UPDATED', payload: {} });
    await severalRounds();
    wsM.ws.send(JSON.stringify({ type: 'PING' }));
    expect(await wsM.next()).toStrictEqual({ type: 'PONG' });
  });
}, { modes: DB_MODES });

parityDescribe('WS delivery', () => {
  parityTest('every connection of a household gets the message, also several of one user; closed ones do not break delivery', async () => {
    const a = await newHouseholdUser();
    const m = await newMember(a.household);
    const a1 = await connect(a.client);
    const a2 = await connect(a.client);
    const m1 = await connect(m.client);
    const m2 = await connect(m.client);
    expect((await a.client.post('/api/stores', { name: 'Aldi' })).status).toBe(201);
    for (const ws of [a1, a2, m1, m2]) expect(await ws.next()).toStrictEqual({ type: 'STORES_UPDATED', payload: {} });
    await m1.close();
    await a2.close();
    expect((await a.client.post('/api/stores', { name: 'Lidl' })).status).toBe(201);
    for (const ws of [a1, m2]) expect(await ws.next()).toStrictEqual({ type: 'STORES_UPDATED', payload: {} });
    expect(await a1.drain(200)).toEqual([]);
    expect(await m2.drain(50)).toEqual([]);
  });

  parityTest('households are isolated in both directions', async () => {
    const x = await newHouseholdUser();
    const y = await newHouseholdUser();
    const wsX = await connect(x.client);
    const wsY = await connect(y.client);
    expect((await x.client.post('/api/stores', { name: 'X store' })).status).toBe(201);
    expect(await wsX.next()).toStrictEqual({ type: 'STORES_UPDATED', payload: {} });
    expect((await y.client.post('/api/stock', { name: 'Y stock' })).status).toBe(201);
    expect(await wsY.next()).toStrictEqual({ type: 'STOCK_UPDATED', payload: {} });
    expect(await wsX.drain(250)).toEqual([]);
    expect(await wsY.drain(50)).toEqual([]);
  });

  parityTest('a message is sent only after the write is visible to the next request', async () => {
    const { client } = await newHouseholdUser();
    const ws = await connect(client);
    const created = await client.post('/api/stores', { name: 'Aldi' });
    expect(await ws.next()).toStrictEqual({ type: 'STORES_UPDATED', payload: {} });
    expect((await client.get('/api/stores')).json.map((s: any) => s.id)).toEqual([created.json.id]);
  });
}, { modes: DB_MODES });

// ---- Redis bridge ---------------------------------------------------------

/** A raw Redis connection in subscriber mode that collects messages per channel. */
async function rawSubscriber(householdId: string) {
  const main = new RedisClient(redisUrl());
  const sub = await main.duplicate();
  const got: string[] = [];
  await sub.subscribe(`hh:${householdId}`, (message: string) => {
    got.push(message);
  });
  const numsub = async (): Promise<number> => {
    const reply = (await main.send('PUBSUB', ['NUMSUB', `hh:${householdId}`])) as unknown[];
    return Number(reply[1]);
  };
  const numpat = async (): Promise<number> => Number(await main.send('PUBSUB', ['NUMPAT']));
  return {
    main,
    got,
    numsub,
    numpat,
    /**
     * Is the server listening for this household's channel? Either through its
     * own SUBSCRIBE of hh:<id> (NUMSUB counts the test's subscriber too) or
     * through a pattern subscription such as hh:* (NUMPAT). The contract is
     * delivery, not the mechanism.
     */
    async serverSubscribed(): Promise<'channel' | 'pattern' | false> {
      if ((await numsub()) >= 2) return 'channel';
      if ((await numpat()) >= 1) return 'pattern';
      return false;
    },
    publish: (payload: unknown) => main.publish(`hh:${householdId}`, typeof payload === 'string' ? payload : JSON.stringify(payload)),
    close() {
      sub.close();
      main.close();
    },
  };
}

parityDescribe('WS Redis bridge', () => {
  parityTest('every broadcast is published once to hh:<household id> as { podId, type, payload }', async () => {
    const s = await scenario();
    const raw = await rawSubscriber(s.a.household.id);
    try {
      expect((await s.a.client.post('/api/stores', { name: 'Aldi' })).status).toBe(201);
      const list = await s.a.client.post('/api/lists', { name: 'Weekly' });
      expect(list.status).toBe(201);
      await waitFor('two envelopes', async () => raw.got.length >= 2);
      const [first, second] = raw.got.map((m) => JSON.parse(m));
      expect(first).toStrictEqual({ podId: uuidV4(), type: 'STORES_UPDATED', payload: {} });
      expect(second).toStrictEqual({ podId: first.podId, type: 'LIST_UPDATED', payload: { id: list.json.id, name: 'Weekly' } });
      // The envelope has exactly these three fields, in this order.
      expect(Object.keys(JSON.parse(raw.got[0]))).toEqual(['podId', 'type', 'payload']);

      // A pod does not deliver its own publish a second time: one local copy each.
      expect(await s.wsA.next()).toStrictEqual({ type: 'STORES_UPDATED', payload: {} });
      expect(await s.wsA.next()).toStrictEqual({ type: 'LIST_UPDATED', payload: { id: list.json.id, name: 'Weekly' } });
      expect(await s.wsA.drain(300)).toEqual([]);
      expect(await s.wsM.drain(50)).toHaveLength(2);
      // Other households' channels carry nothing of this.
      expect(await s.wsO.drain(50)).toEqual([]);
    } finally {
      raw.close();
    }
  });

  parityTest('the published payload is the one sent on the socket, for lists, items and stock too', async () => {
    const s = await scenario();
    const raw = await rawSubscriber(s.a.household.id);
    try {
      const list = await createList(s.a.client, { name: 'Weekly' });
      const item = await s.a.client.post(`/api/lists/${list.id}/items`, { name: 'Milk', quantity: 2 });
      await s.a.client.patch(`/api/lists/${list.id}/items/${item.json.id}`, { is_checked: true });
      await s.a.client.post('/api/stock', { name: 'Tea' });
      await waitFor('four envelopes', async () => raw.got.length >= 4);
      const seenByA = await Promise.all([s.wsA.next(), s.wsA.next(), s.wsA.next(), s.wsA.next()]);
      const published = raw.got.map((m) => JSON.parse(m));
      expect(published.map(({ type, payload }) => ({ type, payload }))).toStrictEqual(seenByA);
      expect(new Set(published.map((p) => p.podId)).size).toBe(1);
      expect(published[2]).toStrictEqual({
        podId: published[0].podId,
        type: 'ITEM_TOGGLED',
        payload: { itemId: item.json.id, listId: list.id, is_checked: true, checked_by: s.a.username },
      });
    } finally {
      raw.close();
    }
  });

  parityTest('a message from another pod is fanned out to the local sockets of that household as { type, payload } only', async () => {
    const s = await scenario();
    const raw = await rawSubscriber(s.a.household.id);
    try {
      // The server subscribes after the first local connection; wait for it.
      await waitFor('server subscribed', () => raw.serverSubscribed());
      await raw.publish({ podId: 'another-pod', type: 'STOCK_UPDATED', payload: {} });
      expect(await s.wsA.next()).toStrictEqual({ type: 'STOCK_UPDATED', payload: {} });
      expect(await s.wsM.next()).toStrictEqual({ type: 'STOCK_UPDATED', payload: {} });

      await raw.publish({ podId: 'another-pod', type: 'LIST_UPDATED', payload: { id: 'x', nested: { a: [1, 2] } }, extra: true });
      expect(await s.wsA.next()).toStrictEqual({ type: 'LIST_UPDATED', payload: { id: 'x', nested: { a: [1, 2] } } });
      expect(await s.wsM.next()).toStrictEqual({ type: 'LIST_UPDATED', payload: { id: 'x', nested: { a: [1, 2] } } });

      // Not delivered to the other household, and not re-published (no echo storm).
      expect(await s.wsO.drain(250)).toEqual([]);
      expect(raw.got.map((m) => JSON.parse(m).podId)).toEqual(['another-pod', 'another-pod']);
    } finally {
      raw.close();
    }
  });

  parityTest('an envelope with the pod\'s own id is ignored; malformed ones are dropped; a missing podId is not "own"', async () => {
    const s = await scenario();
    const raw = await rawSubscriber(s.a.household.id);
    try {
      expect((await s.a.client.post('/api/stores', { name: 'Aldi' })).status).toBe(201);
      await waitFor('own envelope', async () => raw.got.length >= 1);
      const ownPod = JSON.parse(raw.got[0]).podId as string;
      expect(await s.wsA.next()).toStrictEqual({ type: 'STORES_UPDATED', payload: {} });
      expect(await s.wsM.next()).toStrictEqual({ type: 'STORES_UPDATED', payload: {} });

      await raw.publish({ podId: ownPod, type: 'OWN_ECHO', payload: {} });
      await raw.publish('this is not json');
      await raw.publish('');
      await raw.publish('null');
      await raw.publish({ podId: 'another-pod', type: 'AFTER_JUNK', payload: 1 });
      // The first thing to arrive is the foreign message: everything before it was dropped.
      expect(await s.wsA.next()).toStrictEqual({ type: 'AFTER_JUNK', payload: 1 });
      expect(await s.wsM.next()).toStrictEqual({ type: 'AFTER_JUNK', payload: 1 });

      await raw.publish({ type: 'NO_POD', payload: { a: 1 } });
      expect(await s.wsA.next()).toStrictEqual({ type: 'NO_POD', payload: { a: 1 } });
      // Missing payload: the key is simply absent.
      await raw.publish({ podId: 'another-pod', type: 'NO_PAYLOAD' });
      expect(await s.wsA.next()).toStrictEqual({ type: 'NO_PAYLOAD' });
      await s.wsM.drain(100);
      expect(await s.wsA.drain(150)).toEqual([]);
    } finally {
      raw.close();
    }
  });

  parityTest('the server listens to the household channel while a local socket exists (SUBSCRIBE hh:<id> or a hh:* pattern); delivery survives one of two sockets closing', async () => {
    const a = await newHouseholdUser();
    const m = await newMember(a.household);
    const raw = await rawSubscriber(a.household.id);
    try {
      expect(await raw.numsub()).toBe(1); // only the test's own subscriber
      const w1 = await connect(a.client);
      const mechanism = await waitFor('subscribed', () => raw.serverSubscribed());
      const wm = await connect(m.client);
      // A write by the household proves both sockets are served; by the time
      // its envelope has been published the second connect has been processed.
      expect((await a.client.post('/api/stores', { name: 'One' })).status).toBe(201);
      await waitFor('envelope', async () => raw.got.length >= 1);
      expect(await w1.next()).toStrictEqual({ type: 'STORES_UPDATED', payload: {} });
      expect(await wm.next()).toStrictEqual({ type: 'STORES_UPDATED', payload: {} });
      // One subscription per household, not per socket.
      if (mechanism === 'channel') expect(await raw.numsub()).toBe(2);

      await w1.close();
      // The household is still served through the remaining socket.
      expect((await a.client.post('/api/stores', { name: 'Two' })).status).toBe(201);
      expect(await wm.next()).toStrictEqual({ type: 'STORES_UPDATED', payload: {} });
      await raw.publish({ podId: 'another-pod', type: 'AFTER_CLOSE', payload: {} });
      expect(await wm.next()).toStrictEqual({ type: 'AFTER_CLOSE', payload: {} });
      if (mechanism === 'channel') expect(await raw.numsub()).toBe(2);
    } finally {
      raw.close();
    }

    // A household with a single socket and per-channel subscriptions: the
    // subscription follows the socket's life. (A pattern subscription lives for
    // the whole process, so nothing is asserted for it.)
    const solo = await newHouseholdUser();
    const rawSolo = await rawSubscriber(solo.household.id);
    try {
      expect(await rawSolo.numsub()).toBe(1);
      const w = await connect(solo.client);
      const mechanism = await waitFor('subscribed', () => rawSolo.serverSubscribed());
      if (mechanism === 'channel') {
        await w.close();
        await waitFor('unsubscribed', async () => (await rawSolo.numsub()) === 1);
        await connect(solo.client);
        await waitFor('subscribed again', async () => (await rawSolo.numsub()) === 2);
      } else {
        await w.close();
        const again = await connect(solo.client);
        await rawSolo.publish({ podId: 'another-pod', type: 'AGAIN', payload: {} });
        expect(await again.next()).toStrictEqual({ type: 'AGAIN', payload: {} });
      }
    } finally {
      rawSolo.close();
    }
  });

  parityTest('the household channel is unsubscribed once its last local socket closes, after any number of sockets and close paths (Q-W2 fixed)', async () => {
    const a = await newHouseholdUser();
    const m = await newMember(a.household);
    // NUMSUB from a plain connection: the test itself does not subscribe.
    const main = new RedisClient(redisUrl());
    const numsub = async (): Promise<number> =>
      Number(((await main.send('PUBSUB', ['NUMSUB', `hh:${a.household.id}`])) as unknown[])[1]);
    const numpat = async (): Promise<number> => Number(await main.send('PUBSUB', ['NUMPAT']));
    try {
      expect(await numsub()).toBe(0);
      const sockets = [await connect(a.client), await connect(a.client), await connect(m.client), await connect(m.client, { tls: true })];
      const mechanism = await waitFor('subscribed', async () =>
        (await numsub()) >= 1 ? 'channel' : (await numpat()) >= 1 ? 'pattern' : false);
      if (mechanism !== 'channel') return; // a process-wide pattern has no per-household lifecycle
      expect(await numsub()).toBe(1); // one subscription per household, not per socket

      // Close paths: client close, re-validation close (logout), client close.
      await sockets[0].close();
      expect((await m.client.post('/api/auth/logout')).status).toBe(200);
      expect(await closedWithin(sockets[2])).toBe(CLOSE_UNAUTHORIZED);
      expect(await closedWithin(sockets[3])).toBe(CLOSE_UNAUTHORIZED);
      expect(await numsub()).toBe(1); // a's second socket is still open
      await sockets[1].close();
      await waitFor('unsubscribed', async () => (await numsub()) === 0);

      // A later socket subscribes again, and its close unsubscribes again.
      const again = await connect(a.client);
      await waitFor('subscribed again', async () => (await numsub()) === 1);
      await again.close();
      await waitFor('unsubscribed again', async () => (await numsub()) === 0);
    } finally {
      main.close();
    }
  });

  parityTest('a write publishes even when this process has no socket for the household', async () => {
    const { client, household } = await newHouseholdUser();
    const raw = await rawSubscriber(household.id);
    try {
      expect((await client.post('/api/stores', { name: 'Aldi' })).status).toBe(201);
      // Distinct sentinel: anything published twice for the store write would show up before it.
      const list = await client.post('/api/lists', { name: 'Sentinel' });
      expect(list.status).toBe(201);
      await waitFor('two envelopes', async () => raw.got.length >= 2);
      const published = raw.got.map((m) => JSON.parse(m));
      expect(published[0]).toStrictEqual({ podId: uuidV4(), type: 'STORES_UPDATED', payload: {} });
      expect(published[1]).toStrictEqual({ podId: published[0].podId, type: 'LIST_UPDATED', payload: { id: list.json.id, name: 'Sentinel' } });
      expect(raw.got).toHaveLength(2);
    } finally {
      raw.close();
    }
  });

  parityTest('nothing is published for a household while a write fails', async () => {
    const s = await scenario();
    const raw = await rawSubscriber(s.a.household.id);
    try {
      expect((await s.a.client.post('/api/stores', { name: '' })).status).toBe(400);
      expect((await s.a.client.delete('/api/stock/abc')).status).toBe(404);
      expect((await s.a.client.get('/api/stores')).status).toBe(200);
      // Envelopes arrive in publish order, so if a failed write had published
      // anything it would precede the sentinel (a different type).
      const sentinel = await s.a.client.post('/api/lists', { name: 'Sentinel' });
      expect(sentinel.status).toBe(201);
      await waitFor('sentinel', async () => raw.got.length >= 1);
      expect(JSON.parse(raw.got[0])).toMatchObject({ type: 'LIST_UPDATED', payload: { id: sentinel.json.id } });
      expect(raw.got).toHaveLength(1);
    } finally {
      raw.close();
    }
  });
}, { modes: ['redis'] });

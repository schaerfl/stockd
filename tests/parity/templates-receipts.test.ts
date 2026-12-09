// Template and receipt routes. Contract:
// tests/parity/contract/stock-stores-templates-receipts-ws-demo.md
// (sections "Templates" and "Receipts").

import { expect } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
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
  parity,
  parityDescribe,
  parityTest,
  uuidV4,
} from './support';

const MISSING_ID = '00000000-0000-4000-8000-000000000000';

// ---- helpers --------------------------------------------------------------

async function mkCategory(client: ParityClient, name: string, emoji = '🧪') {
  const res = await client.post('/api/categories', { name, emoji });
  expect(res.status).toBe(201);
  return res.json as { id: string; name: string; emoji: string; sort_order: number };
}

async function mkTemplate(client: ParityClient, body: Record<string, unknown>) {
  const res = await client.post('/api/templates', body);
  expect(res.status).toBe(201);
  return res.json as { id: string; name: string; emoji: string };
}

async function templates(client: ParityClient) {
  const res = await client.get('/api/templates');
  expect(res.status).toBe(200);
  return res.json as any[];
}

async function templateRow(client: ParityClient, id: string) {
  return (await templates(client)).find((t) => t.id === id);
}

async function groups(client: ParityClient, listId: string) {
  const res = await client.get(`/api/lists/${listId}/items`);
  expect(res.status).toBe(200);
  return res.json as any[];
}

async function listItems(client: ParityClient, listId: string) {
  return (await groups(client, listId)).flatMap((g) => g.items) as any[];
}

async function addListItem(client: ParityClient, listId: string, body: Record<string, unknown>) {
  const res = await client.post(`/api/lists/${listId}/items`, body);
  expect(res.status).toBe(201);
  return res.json as { id: string };
}

async function count(query: Promise<unknown[]>): Promise<number> {
  const rows = (await query) as { c: unknown }[];
  return Number(rows[0].c);
}

// ---- templates ------------------------------------------------------------

parityDescribe('GET /api/templates', () => {
  parityTest('requires a session', async () => {
    const res = await new ParityClient().get('/api/templates');
    expect(res.status).toBe(401);
    expect(res.json).toEqual({ error: 'Unauthorized' });
  });

  parityTest('a user without a household gets an empty array', async () => {
    const { client } = await newUser();
    const res = await client.get('/api/templates');
    expect(res.status).toBe(200);
    expect(res.json).toEqual([]);
    expectHeaders(res, jsonHeaders());
  });

  parityTest('an empty household gets an empty array', async () => {
    const { client } = await newHouseholdUser();
    expect(await templates(client)).toEqual([]);
  });

  parityTest('returns the template shape with items ordered by their position and category data', async () => {
    const { client } = await newHouseholdUser();
    const cat = await mkCategory(client, 'Dairy', '🥛');
    const tpl = await mkTemplate(client, {
      name: 'Brunch',
      emoji: '🥐',
      items: [
        { name: 'Milk', quantity: 2.5, unit: 'l', category_id: cat.id },
        { name: 'Eggs' },
        { name: 'Salt', quantity: 1, unit: null },
      ],
    });
    const res = await client.get('/api/templates');
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual([
      {
        id: tpl.id,
        name: 'Brunch',
        emoji: '🥐',
        item_count: 3,
        items: [
          { id: uuidV4(), name: 'Milk', quantity: 2.5, unit: 'l', category_id: cat.id, category_name: 'Dairy', category_emoji: '🥛' },
          { id: uuidV4(), name: 'Eggs', quantity: 1, unit: null, category_id: null, category_name: null, category_emoji: null },
          { id: uuidV4(), name: 'Salt', quantity: 1, unit: null, category_id: null, category_name: null, category_emoji: null },
        ],
        created_at: isoTimestamp(),
      },
    ]);
  });

  parityTest('a template without items has item_count 0 and an empty items array', async () => {
    const { client } = await newHouseholdUser();
    const tpl = await mkTemplate(client, { name: 'Empty' });
    expect(await templateRow(client, tpl.id)).toEqual({
      id: tpl.id,
      name: 'Empty',
      emoji: '📋',
      item_count: 0,
      items: [],
      created_at: isoTimestamp(),
    });
  });

  parityTest('newest template first (by created_at), only the own household', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const t1 = await mkTemplate(a.client, { name: 'Oldest' });
    const t2 = await mkTemplate(a.client, { name: 'Middle' });
    const t3 = await mkTemplate(a.client, { name: 'Newest' });
    await mkTemplate(b.client, { name: 'Theirs' });
    // created_at has second resolution; the API cannot spread rows over time.
    // Backdating the test's own rows is the only way to make the order observable.
    await db()`UPDATE templates SET created_at = '2026-01-01 10:00:00' WHERE id = ${t1.id}`;
    await db()`UPDATE templates SET created_at = '2026-01-02 10:00:00' WHERE id = ${t2.id}`;
    await db()`UPDATE templates SET created_at = '2026-01-03 10:00:00' WHERE id = ${t3.id}`;
    expect((await templates(a.client)).map((t) => t.name)).toEqual(['Newest', 'Middle', 'Oldest']);
    expect((await templates(a.client))[0].created_at).toBe('2026-01-03T10:00:00.000Z');
  });

  parityTest('members share the templates', async () => {
    const a = await newHouseholdUser();
    const m = await newMember(a.household);
    const tpl = await mkTemplate(m.client, { name: 'Shared' });
    expect((await templates(a.client)).map((t) => t.id)).toEqual([tpl.id]);
  });
}, { modes: DB_MODES });

parityDescribe('POST /api/templates', () => {
  parityTest('requires a session', async () => {
    const res = await new ParityClient().post('/api/templates', { name: 'x' });
    expect(res.status).toBe(401);
    expect(res.json).toEqual({ error: 'Unauthorized' });
  });

  parityTest('without a household it is a 400', async () => {
    const { client } = await newUser();
    const res = await client.post('/api/templates', { name: 'x' });
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ error: 'Join a household first' });
    expectHeaders(res, jsonHeaders());
  });

  parityTest('creates a template: 201 { id, name, emoji } with the default emoji 📋', async () => {
    const { client } = await newHouseholdUser();
    const res = await client.post('/api/templates', { name: '  Weekly  ' });
    expect(res.status).toBe(201);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ id: uuidV4(), name: 'Weekly', emoji: '📋' });
    const emoji = await client.post('/api/templates', { name: 'Party', emoji: '🎉' });
    expect(emoji.json).toEqual({ id: uuidV4(), name: 'Party', emoji: '🎉' });
    const empty = await client.post('/api/templates', { name: 'Blank emoji', emoji: '' });
    expect(empty.json).toEqual({ id: uuidV4(), name: 'Blank emoji', emoji: '📋' });
  });

  parityTest('all strings are sanitised: tags stripped, trimmed', async () => {
    const { client } = await newHouseholdUser();
    const res = await client.post('/api/templates', {
      name: ' <b>Tags</b> ',
      emoji: '<i>🎉</i>',
      items: [{ name: ' <u>Milk</u> ', unit: ' <b>l</b> ' }],
    });
    expect(res.status).toBe(201);
    expect(res.json).toEqual({ id: uuidV4(), name: 'Tags', emoji: '🎉' });
    const row = await templateRow(client, res.json.id);
    expect(row.items.map((i: any) => [i.name, i.unit])).toEqual([['Milk', 'l']]);
  });

  parityTest('a name that is missing, not a string or empty after sanitising is "Name is required"', async () => {
    const { client } = await newHouseholdUser();
    for (const body of [{}, { name: '' }, { name: '   ' }, { name: '<b></b>' }, { name: 3 }, { name: null }, [], 'text', 5]) {
      const res = await client.post('/api/templates', body);
      expect(res.status).toBe(400);
      expect(res.json).toEqual({ error: 'Name is required' });
      expectHeaders(res, jsonHeaders());
    }
    expect(await templates(client)).toEqual([]);
  });

  parityTest('invalid or empty JSON is 400 "Invalid JSON", a JSON null body the validation error (fixed after the Go port, 2026-12)', async () => {
    const { client } = await newHouseholdUser();
    for (const body of ['{nope', '', '{"name":"T"']) {
      const bad = await client.post('/api/templates', undefined, { body });
      expect(bad.status).toBe(400);
      expect(bad.json).toEqual({ error: 'Invalid JSON' });
      expectHeaders(bad, jsonHeaders());
    }
    const nul = await client.post('/api/templates', null);
    expect(nul.status).toBe(400);
    expect(nul.json).toEqual({ error: 'Validation failed', details: {} });
    expectHeaders(nul, jsonHeaders());
    expect(await templates(client)).toEqual([]);
  });

  parityTest('items: defaults, entries without a usable name are skipped but keep their position', async () => {
    const { client } = await newHouseholdUser();
    const tpl = await mkTemplate(client, {
      name: 'Mixed',
      items: [
        { name: 'First' },
        { quantity: 4 },
        { name: 7 },
        'just a string',
        { name: '   ' },
        { name: 'Second', quantity: 0, unit: '' },
        { name: 'Third', quantity: null },
      ],
    });
    const row = await templateRow(client, tpl.id);
    expect(row.item_count).toBe(3);
    // quantity ?? 1: null becomes 1, 0 stays 0 (no clamp); unit "" stays "".
    expect(row.items.map((i: any) => [i.name, i.quantity, i.unit])).toEqual([
      ['First', 1, null],
      ['Second', 0, ''],
      ['Third', 1, null],
    ]);
    // The position is the index in the request (gaps stay): visible once a list is created.
    const created = await client.post(`/api/templates/${tpl.id}/create-list`, {});
    const items = await listItems(client, created.json.id);
    expect(items.map((i) => [i.name, i.sort_order])).toEqual([
      ['First', 0],
      ['Second', 5],
      ['Third', 6],
    ]);
  });

  parityTest('items that are not an array are ignored', async () => {
    const { client } = await newHouseholdUser();
    for (const items of ['x', { name: 'a' }, 5, null]) {
      const tpl = await mkTemplate(client, { name: 'N', items });
      expect((await templateRow(client, tpl.id)).items).toEqual([]);
    }
  });

  parityTest('QUIRK: a null entry in items crashes the handler (500) and nothing is stored', async () => {
    const { client } = await newHouseholdUser();
    const res = await client.post('/api/templates', { name: 'Broken', items: [{ name: 'ok' }, null] });
    expect(res.status).toBe(500);
    expect(res.json).toEqual({ error: 'Internal server error' });
    expect(await templates(client)).toEqual([]);
  });

  parityTest('a category id of another household, or an unknown one, is dropped; an own or global category is kept', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const own = await mkCategory(a.client, 'Own', '🏠');
    const foreign = await mkCategory(b.client, 'Foreign', '🛰');
    const defaults = await a.client.get('/api/categories/defaults');
    expect(defaults.status).toBe(200);
    const global = defaults.json[0] as { id: string; name: string; emoji: string };
    const tpl = await mkTemplate(a.client, {
      name: 'Cats',
      items: [
        { name: 'own', category_id: own.id },
        { name: 'foreign', category_id: foreign.id },
        { name: 'missing', category_id: MISSING_ID },
        { name: 'global', category_id: global.id },
        { name: 'null', category_id: null },
      ],
    });
    const row = await templateRow(a.client, tpl.id);
    expect(row.items.map((i: any) => [i.name, i.category_id, i.category_name])).toEqual([
      ['own', own.id, 'Own'],
      ['foreign', null, null],
      ['missing', null, null],
      ['global', global.id, global.name],
      ['null', null, null],
    ]);
  });
}, { modes: DB_MODES });

parityDescribe('PATCH /api/templates/:id', () => {
  parityTest('requires a session', async () => {
    const res = await new ParityClient().patch(`/api/templates/${MISSING_ID}`, { name: 'x' });
    expect(res.status).toBe(401);
    expect(res.json).toEqual({ error: 'Unauthorized' });
  });

  parityTest('without a household it is a 403 Forbidden', async () => {
    const { client } = await newUser();
    const res = await client.patch(`/api/templates/${MISSING_ID}`, { name: 'x' });
    expect(res.status).toBe(403);
    expect(res.json).toEqual({ error: 'Forbidden' });
  });

  parityTest('unknown id and another household\'s template are 404 "Not found" and stay untouched', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const theirs = await mkTemplate(b.client, { name: 'Theirs' });
    for (const id of [MISSING_ID, theirs.id]) {
      const res = await a.client.patch(`/api/templates/${id}`, { name: 'Hijacked' });
      expect(res.status).toBe(404);
      expect(res.json).toEqual({ error: 'Not found' });
      expectHeaders(res, jsonHeaders());
    }
    expect((await templateRow(b.client, theirs.id)).name).toBe('Theirs');
  });

  parityTest('a non-uuid id is a 404 from the router', async () => {
    const { client } = await newHouseholdUser();
    const res = await client.patch('/api/templates/abc', { name: 'x' });
    expect(res.status).toBe(404);
    expect(res.json).toEqual({ error: 'Not found' });
  });

  parityTest('renames and changes the emoji, returns { ok: true }', async () => {
    const { client } = await newHouseholdUser();
    const tpl = await mkTemplate(client, { name: 'Old', emoji: '🥐', items: [{ name: 'Milk' }] });
    const res = await client.patch(`/api/templates/${tpl.id}`, { name: '  New <b>name</b> ', emoji: '🍝' });
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ ok: true });
    const row = await templateRow(client, tpl.id);
    expect(row).toMatchObject({ name: 'New name', emoji: '🍝', item_count: 1 });
  });

  parityTest('a blank or non-string name is ignored; the emoji may be set to "" or null', async () => {
    const { client } = await newHouseholdUser();
    const tpl = await mkTemplate(client, { name: 'Keep', emoji: '🥐' });
    for (const name of ['', '   ', '<b></b>', 5, null]) {
      const res = await client.patch(`/api/templates/${tpl.id}`, { name });
      expect(res.status).toBe(200);
    }
    expect((await templateRow(client, tpl.id)).name).toBe('Keep');
    await client.patch(`/api/templates/${tpl.id}`, { emoji: '' });
    expect((await templateRow(client, tpl.id)).emoji).toBe('');
    await client.patch(`/api/templates/${tpl.id}`, { emoji: null });
    expect((await templateRow(client, tpl.id)).emoji).toBeNull();
  });

  parityTest('an update with nothing to change is still 200 { ok: true }', async () => {
    const { client } = await newHouseholdUser();
    const tpl = await mkTemplate(client, { name: 'Same', items: [{ name: 'Milk' }] });
    for (const body of [{}, { other: 1 }, []]) {
      const res = await client.patch(`/api/templates/${tpl.id}`, body);
      expect(res.status).toBe(200);
      expect(res.json).toEqual({ ok: true });
    }
    expect(await templateRow(client, tpl.id)).toMatchObject({ name: 'Same', item_count: 1 });
  });

  parityTest('invalid or empty JSON is 400 "Invalid JSON", a JSON null body the validation error, both after the existence check (fixed after the Go port, 2026-12)', async () => {
    const { client } = await newHouseholdUser();
    const tpl = await mkTemplate(client, { name: 'Same', items: [{ name: 'Milk' }] });
    for (const body of ['{oops', '']) {
      const bad = await client.patch(`/api/templates/${tpl.id}`, undefined, { body });
      expect(bad.status).toBe(400);
      expect(bad.json).toEqual({ error: 'Invalid JSON' });
    }
    const nul = await client.patch(`/api/templates/${tpl.id}`, null);
    expect(nul.status).toBe(400);
    expect(nul.json).toEqual({ error: 'Validation failed', details: {} });
    for (const body of ['{oops', 'null']) {
      const missing = await client.patch(`/api/templates/${MISSING_ID}`, undefined, { body });
      expect(missing.status).toBe(404);
    }
    expect(await templateRow(client, tpl.id)).toMatchObject({ name: 'Same', item_count: 1 });
  });

  parityTest('an items array replaces all items (new ids), an empty array removes them, no items key keeps them', async () => {
    const { client } = await newHouseholdUser();
    const cat = await mkCategory(client, 'Own');
    const foreignOwner = await newHouseholdUser();
    const foreign = await mkCategory(foreignOwner.client, 'Foreign');
    const tpl = await mkTemplate(client, { name: 'T', items: [{ name: 'Old 1' }, { name: 'Old 2' }] });
    const oldIds = (await templateRow(client, tpl.id)).items.map((i: any) => i.id);

    await client.patch(`/api/templates/${tpl.id}`, { name: 'T2' });
    expect((await templateRow(client, tpl.id)).items.map((i: any) => i.id)).toEqual(oldIds);

    const res = await client.patch(`/api/templates/${tpl.id}`, {
      items: [{ name: 'A', quantity: 3, unit: 'kg', category_id: cat.id }, { name: '' }, { name: 'B', category_id: foreign.id }],
    });
    expect(res.status).toBe(200);
    const row = await templateRow(client, tpl.id);
    expect(row.name).toBe('T2');
    expect(row.items).toEqual([
      { id: uuidV4(), name: 'A', quantity: 3, unit: 'kg', category_id: cat.id, category_name: 'Own', category_emoji: '🧪' },
      { id: uuidV4(), name: 'B', quantity: 1, unit: null, category_id: null, category_name: null, category_emoji: null },
    ]);
    expect(row.items.map((i: any) => i.id).some((id: string) => oldIds.includes(id))).toBe(false);
    expect(await count(db()`SELECT COUNT(*) AS c FROM template_items WHERE template_id = ${tpl.id}`)).toBe(2);

    await client.patch(`/api/templates/${tpl.id}`, { items: [] });
    expect((await templateRow(client, tpl.id)).items).toEqual([]);
    // A non-array items value does not touch the items.
    await client.patch(`/api/templates/${tpl.id}`, { items: [{ name: 'Z' }] });
    await client.patch(`/api/templates/${tpl.id}`, { items: 'nope' });
    expect((await templateRow(client, tpl.id)).items.map((i: any) => i.name)).toEqual(['Z']);
  });
}, { modes: DB_MODES });

parityDescribe('DELETE /api/templates/:id', () => {
  parityTest('requires a session', async () => {
    const res = await new ParityClient().delete(`/api/templates/${MISSING_ID}`);
    expect(res.status).toBe(401);
    expect(res.json).toEqual({ error: 'Unauthorized' });
  });

  parityTest('without a household it is a 403 Forbidden', async () => {
    const { client } = await newUser();
    const res = await client.delete(`/api/templates/${MISSING_ID}`);
    expect(res.status).toBe(403);
    expect(res.json).toEqual({ error: 'Forbidden' });
  });

  parityTest('deletes the template and its items, returns { ok: true }', async () => {
    const { client } = await newHouseholdUser();
    const keep = await mkTemplate(client, { name: 'Keep', items: [{ name: 'k' }] });
    const gone = await mkTemplate(client, { name: 'Gone', items: [{ name: 'a' }, { name: 'b' }] });
    const res = await client.delete(`/api/templates/${gone.id}`);
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ ok: true });
    expect((await templates(client)).map((t) => t.id)).toEqual([keep.id]);
    expect(await count(db()`SELECT COUNT(*) AS c FROM template_items WHERE template_id = ${gone.id}`)).toBe(0);
  });

  parityTest('QUIRK: an unknown id is still 200; another household\'s template is not deleted', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const theirs = await mkTemplate(b.client, { name: 'Theirs' });
    for (const id of [MISSING_ID, theirs.id]) {
      const res = await a.client.delete(`/api/templates/${id}`);
      expect(res.status).toBe(200);
      expect(res.json).toEqual({ ok: true });
    }
    expect((await templates(b.client)).map((t) => t.id)).toEqual([theirs.id]);
  });

  parityTest('a non-uuid id is a 404 from the router', async () => {
    const { client } = await newHouseholdUser();
    const res = await client.delete('/api/templates/abc');
    expect(res.status).toBe(404);
    expect(res.json).toEqual({ error: 'Not found' });
  });
}, { modes: DB_MODES });

parityDescribe('POST /api/templates/:id/create-list', () => {
  parityTest('requires a session', async () => {
    const res = await new ParityClient().post(`/api/templates/${MISSING_ID}/create-list`, {});
    expect(res.status).toBe(401);
    expect(res.json).toEqual({ error: 'Unauthorized' });
  });

  parityTest('without a household it is a 400', async () => {
    const { client } = await newUser();
    const res = await client.post(`/api/templates/${MISSING_ID}/create-list`, {});
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ error: 'Join a household first' });
  });

  parityTest('unknown id and another household\'s template are 404 "Template not found"', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const theirs = await mkTemplate(b.client, { name: 'Theirs', items: [{ name: 'x' }] });
    for (const id of [MISSING_ID, theirs.id]) {
      const res = await a.client.post(`/api/templates/${id}/create-list`, {});
      expect(res.status).toBe(404);
      expect(res.json).toEqual({ error: 'Template not found' });
      expectHeaders(res, jsonHeaders());
    }
    expect((await a.client.get('/api/lists')).json).toEqual([]);
  });

  parityTest('creates a list with the template name and emoji and copies the items', async () => {
    const { client, username } = await newHouseholdUser();
    const cat = await mkCategory(client, 'Dairy', '🥛');
    const tpl = await mkTemplate(client, {
      name: 'Brunch',
      emoji: '🥐',
      items: [{ name: 'Milk', quantity: 2.5, unit: 'l', category_id: cat.id }, { name: 'Eggs' }],
    });
    const res = await client.post(`/api/templates/${tpl.id}/create-list`, {});
    expect(res.status).toBe(201);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ id: uuidV4(), name: 'Brunch', emoji: '🥐', items_added: 2 });

    const lists = await client.get('/api/lists');
    expect(lists.json).toEqual([
      {
        id: res.json.id,
        name: 'Brunch',
        emoji: '🥐',
        store: null,
        stores: [],
        total_items: 2,
        checked_items: 0,
        created_at: isoTimestamp(),
        updated_at: isoTimestamp(),
        members: [{ id: expect.any(String), username }],
      },
    ]);

    expect(await groups(client, res.json.id)).toEqual([
      {
        category: { id: 'uncategorized', name: 'Other', emoji: '🛒' },
        items: [
          {
            id: uuidV4(), name: 'Eggs', quantity: 1, unit: null, note: null, store_id: null, store_name: null,
            price: 0, is_checked: false, checked_at: null, checked_by: null, added_by: username, sort_order: 1,
            created_at: isoTimestamp(),
          },
        ],
      },
      {
        category: { id: cat.id, name: 'Dairy', emoji: '🥛' },
        items: [
          {
            id: uuidV4(), name: 'Milk', quantity: 2.5, unit: 'l', note: null, store_id: null, store_name: null,
            price: 0, is_checked: false, checked_at: null, checked_by: null, added_by: username, sort_order: 0,
            created_at: isoTimestamp(),
          },
        ],
      },
    ]);
    // The template itself is untouched and can be used again.
    expect(await templateRow(client, tpl.id)).toMatchObject({ item_count: 2 });
    const again = await client.post(`/api/templates/${tpl.id}/create-list`, {});
    expect(again.status).toBe(201);
    expect(again.json.id).not.toBe(res.json.id);
  });

  parityTest('a template without items creates an empty list (items_added 0)', async () => {
    const { client } = await newHouseholdUser();
    const tpl = await mkTemplate(client, { name: 'Empty' });
    const res = await client.post(`/api/templates/${tpl.id}/create-list`, {});
    expect(res.status).toBe(201);
    expect(res.json).toEqual({ id: uuidV4(), name: 'Empty', emoji: '📋', items_added: 0 });
    expect(await groups(client, res.json.id)).toEqual([]);
  });

  parityTest('a name and emoji in the body override the template (the body is not sanitised, a blank name falls back)', async () => {
    const { client } = await newHouseholdUser();
    const tpl = await mkTemplate(client, { name: 'Base', emoji: '🥐' });
    const custom = await client.post(`/api/templates/${tpl.id}/create-list`, { name: '  <b>Mine</b>  ', emoji: '🎉' });
    expect(custom.status).toBe(201);
    // QUIRK: the name is only trimmed, tags stay.
    expect(custom.json).toEqual({ id: uuidV4(), name: '<b>Mine</b>', emoji: '🎉', items_added: 0 });
    const blank = await client.post(`/api/templates/${tpl.id}/create-list`, { name: '   ', emoji: '' });
    expect(blank.json).toEqual({ id: uuidV4(), name: 'Base', emoji: '🥐', items_added: 0 });
  });

  parityTest('no body, a blank body or a JSON null body use the template defaults; invalid JSON is 400 (fixed after the Go port, 2026-12)', async () => {
    const { client } = await newHouseholdUser();
    const tpl = await mkTemplate(client, { name: 'Base', emoji: '🥐' });
    for (const opts of [{}, { body: '' }, { body: '  \n' }, { body: 'null' }]) {
      const res = await client.post(`/api/templates/${tpl.id}/create-list`, undefined, opts);
      expect(res.status).toBe(201);
      expect(res.json).toEqual({ id: uuidV4(), name: 'Base', emoji: '🥐', items_added: 0 });
    }
    for (const body of ['{oops', '{"name":"X"', 'nope']) {
      const res = await client.post(`/api/templates/${tpl.id}/create-list`, undefined, { body });
      expect(res.status).toBe(400);
      expect(res.json).toEqual({ error: 'Invalid JSON' });
    }
    expect((await client.get('/api/lists')).json).toHaveLength(4);
  });

  parityTest('QUIRK: a non-string name in the body is a 500', async () => {
    const { client } = await newHouseholdUser();
    const tpl = await mkTemplate(client, { name: 'Base' });
    const res = await client.post(`/api/templates/${tpl.id}/create-list`, { name: 5 });
    expect(res.status).toBe(500);
    expect(res.json).toEqual({ error: 'Internal server error' });
    expect((await client.get('/api/lists')).json).toEqual([]);
  });

  parityTest('the new list is placed above all existing lists', async () => {
    const { client } = await newHouseholdUser();
    const existing = await createList(client, { name: 'Existing' });
    const tpl = await mkTemplate(client, { name: 'FromTemplate' });
    const res = await client.post(`/api/templates/${tpl.id}/create-list`, {});
    expect((await client.get('/api/lists')).json.map((l: any) => l.id)).toEqual([res.json.id, existing.id]);
  });
}, { modes: DB_MODES });

// ---- receipts -------------------------------------------------------------

type Part = string | Blob;

function form(parts: Record<string, Part>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(parts)) f.append(k, v);
  return f;
}

function image(bytes: number | Uint8Array = 4, type = 'image/png', name = 'receipt.png'): File {
  const data = typeof bytes === 'number' ? new Uint8Array(bytes).fill(7) : bytes;
  return new File([data], name, { type });
}

async function upload(client: ParityClient, parts: Record<string, Part>) {
  return client.post('/api/receipts', undefined, { body: form(parts) });
}

const receiptDir = () => `${parity.uploadDir}/receipts`;
const receiptFiles = () => (existsSync(receiptDir()) ? readdirSync(receiptDir()) : []);

async function receiptRow(id: string) {
  const rows = (await db()`SELECT * FROM receipts WHERE id = ${id}`) as any[];
  const row = rows[0];
  if (row && typeof row.items === 'string') row.items = JSON.parse(row.items);
  return row;
}

parityDescribe('POST /api/receipts', () => {
  parityTest('requires a session', async () => {
    const res = await upload(new ParityClient(), { image: image() });
    expect(res.status).toBe(401);
    expect(res.json).toEqual({ error: 'Unauthorized' });
  });

  parityTest('a user without a household gets 400 "No household" before the body is read', async () => {
    const { client } = await newUser();
    const res = await upload(client, { image: image() });
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ error: 'No household' });
    expectHeaders(res, jsonHeaders());
    const json = await client.post('/api/receipts', { a: 1 });
    expect(json.status).toBe(400);
    expect(json.json).toEqual({ error: 'No household' });
  });

  parityTest('stores a photo: 201 { id, total: null, items: [], matches: null } and a row plus a file', async () => {
    const { client, id: userId, household } = await newHouseholdUser();
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5]);
    const res = await upload(client, { image: image(bytes) });
    expect(res.status).toBe(201);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ id: uuidV4(), total: null, items: [], matches: null });

    const id = res.json.id as string;
    const file = `${receiptDir()}/${id}.png`;
    expect(existsSync(file)).toBe(true);
    expect(new Uint8Array(readFileSync(file))).toEqual(bytes);
    expect(await receiptRow(id)).toEqual({
      id,
      household_id: household.id,
      list_id: null,
      uploaded_by: userId,
      image_ext: 'png',
      total: null,
      items: null,
      created_at: expect.any(Date),
    });
  });

  parityTest('the file extension follows the image type: png, webp, everything else jpg', async () => {
    const { client } = await newHouseholdUser();
    // [declared type, file name, stored extension]. Type and file name agree
    // (see the stack-artifact test below for what happens when they do not).
    const cases: [string, string, string][] = [
      ['image/png', 'r.png', 'png'],
      ['image/webp', 'r.webp', 'webp'],
      ['image/jpeg', 'r.jpg', 'jpg'],
      ['image/jpeg', 'r.jpeg', 'jpg'],
      ['image/gif', 'r.gif', 'jpg'],
      ['image/heic', 'r.heic', 'jpg'],
      ['image/svg+xml', 'r.svg', 'jpg'],
    ];
    for (const [type, name, ext] of cases) {
      const res = await upload(client, { image: image(8, type, name) });
      expect(res.status).toBe(201);
      expect(existsSync(`${receiptDir()}/${res.json.id}.${ext}`)).toBe(true);
      expect((await receiptRow(res.json.id)).image_ext).toBe(ext);
    }
  });

  parityTest('QUIRK (Bun stack): the file type comes from the file name extension, the part Content-Type is ignored', async () => {
    const { client } = await newHouseholdUser();
    const multipart = (filename: string, contentType: string | null) => {
      const head =
        `--parityb\r\nContent-Disposition: form-data; name="image"; filename="${filename}"\r\n` +
        (contentType === null ? '' : `Content-Type: ${contentType}\r\n`) +
        '\r\n';
      return new Blob([head, new Uint8Array([1, 2, 3]), '\r\n--parityb--\r\n']);
    };
    const send = (filename: string, contentType: string | null) =>
      client.post('/api/receipts', undefined, {
        body: multipart(filename, contentType),
        headers: { 'content-type': 'multipart/form-data; boundary=parityb' },
      });

    // Accepted although the part says it is not an image: the name says .png.
    const wrongType = await send('scan.png', 'text/plain');
    expect(wrongType.status).toBe(201);
    expect((await receiptRow(wrongType.json.id)).image_ext).toBe('png');
    const noType = await send('scan.png', null);
    expect(noType.status).toBe(201);
    expect((await receiptRow(noType.json.id)).image_ext).toBe('png');
    const octet = await send('SCAN.PNG', 'application/octet-stream');
    expect(octet.status).toBe(201);
    // The extension of the stored file follows the derived type, not the claimed one.
    const svg = await send('scan.svg', 'image/png');
    expect(svg.status).toBe(201);
    expect((await receiptRow(svg.json.id)).image_ext).toBe('jpg');
    // Rejected although the part says image/png: the name is not an image name.
    for (const filename of ['scan.txt', 'scan.pdf', 'scan']) {
      const res = await send(filename, 'image/png');
      expect(res.status).toBe(400);
      expect(res.json).toEqual({ error: 'Must be an image' });
    }
  });

  // Bun 1.4.5's extension table, image/* entries only: all 97 extensions that
  // map to image/*, generated by probing Bun 1.4.5 (Bun.file(`scan.<ext>`).type)
  // with every extension of mime-db plus /etc/mime.types (1,782 distinct
  // extensions), and confirmed against this endpoint for every one of them.
  // Every other extension is "application/octet-stream" or a non-image type.
  // The stored extension is png when the type contains "png" (image/png,
  // image/apng), webp when it contains "webp", otherwise jpg.
  const IMAGE_EXTENSIONS: Record<string, string> = {
    exr: 'image/aces',
    apng: 'image/apng',
    avci: 'image/avci',
    avcs: 'image/avcs',
    avif: 'image/avif',
    cgm: 'image/cgm',
    drle: 'image/dicom-rle',
    emf: 'image/emf',
    fits: 'image/fits',
    g3: 'image/g3fax',
    gif: 'image/gif',
    heic: 'image/heic',
    heics: 'image/heic-sequence',
    heif: 'image/heif',
    heifs: 'image/heif-sequence',
    hej2: 'image/hej2k',
    hsj2: 'image/hsj2',
    ief: 'image/ief',
    jls: 'image/jls',
    jp2: 'image/jp2', jpg2: 'image/jp2',
    jpe: 'image/jpeg', jpeg: 'image/jpeg', jpg: 'image/jpeg',
    jph: 'image/jph',
    jhc: 'image/jphc',
    jpf: 'image/jpx', jpx: 'image/jpx',
    jxr: 'image/jxr',
    jxra: 'image/jxra',
    jxrs: 'image/jxrs',
    jxs: 'image/jxs',
    jxsc: 'image/jxsc',
    jxsi: 'image/jxsi',
    jxss: 'image/jxss',
    ktx: 'image/ktx',
    ktx2: 'image/ktx2',
    png: 'image/png',
    btif: 'image/prs.btif',
    pti: 'image/prs.pti',
    sgi: 'image/sgi',
    svg: 'image/svg+xml', svgz: 'image/svg+xml',
    t38: 'image/t38',
    tif: 'image/tiff', tiff: 'image/tiff',
    tfx: 'image/tiff-fx',
    psd: 'image/vnd.adobe.photoshop',
    azv: 'image/vnd.airzip.accelerator.azv',
    uvg: 'image/vnd.dece.graphic', uvi: 'image/vnd.dece.graphic', uvvg: 'image/vnd.dece.graphic', uvvi: 'image/vnd.dece.graphic',
    djv: 'image/vnd.djvu', djvu: 'image/vnd.djvu',
    dwg: 'image/vnd.dwg',
    dxf: 'image/vnd.dxf',
    fbs: 'image/vnd.fastbidsheet',
    fpx: 'image/vnd.fpx',
    fst: 'image/vnd.fst',
    mmr: 'image/vnd.fujixerox.edmics-mmr',
    rlc: 'image/vnd.fujixerox.edmics-rlc',
    dds: 'image/vnd.ms-dds',
    mdi: 'image/vnd.ms-modi',
    wdp: 'image/vnd.ms-photo',
    npx: 'image/vnd.net-fpx',
    b16: 'image/vnd.pco.b16',
    tap: 'image/vnd.tencent.tap',
    vtf: 'image/vnd.valve.source.texture',
    wbmp: 'image/vnd.wap.wbmp',
    xif: 'image/vnd.xiff',
    webp: 'image/webp',
    wmf: 'image/wmf',
    '3ds': 'image/x-3ds',
    ras: 'image/x-cmu-raster',
    cmx: 'image/x-cmx',
    fh: 'image/x-freehand', fh4: 'image/x-freehand', fh5: 'image/x-freehand', fh7: 'image/x-freehand', fhc: 'image/x-freehand',
    ico: 'image/x-icon',
    jng: 'image/x-jng',
    sid: 'image/x-mrsid-image',
    bmp: 'image/x-ms-bmp',
    pcx: 'image/x-pcx',
    pct: 'image/x-pict', pic: 'image/x-pict',
    pnm: 'image/x-portable-anymap',
    pbm: 'image/x-portable-bitmap',
    pgm: 'image/x-portable-graymap',
    ppm: 'image/x-portable-pixmap',
    rgb: 'image/x-rgb',
    tga: 'image/x-tga',
    xbm: 'image/x-xbitmap',
    xpm: 'image/x-xpixmap',
    xwd: 'image/x-xwindowdump',
  };
  const NOT_IMAGE_EXTENSIONS = [
    'jfif', 'jif', 'pjpeg', 'pjp', 'cur', 'jxl', 'raw', 'dng', 'cr2', 'nef', 'icns', 'qoi', 'bpg', 'flif', 'hdr', 'xcf', 'cdr',
    'webm', 'mp4', 'mng', 'pdf', 'ai', 'eps', 'txt', 'html', 'js', 'json', 'zip', 'jpgm', 'jpgv', 'mj2', 'mjp2', 'jpm', 'avifs', 'psb', 'dcm', 'jfi', 'hdp',
  ];

  parityTest('QUIRK (Bun stack): the exact extension table decides what is an image and which extension is stored', async () => {
    // Two users: ~140 uploads would otherwise approach the per-IP request limit.
    const { client } = await newHouseholdUser();
    const second = await newHouseholdUser();
    const send = (filename: string, c: ParityClient = client) => {
      const head = `--parityb\r\nContent-Disposition: form-data; name="image"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`;
      return c.post('/api/receipts', undefined, {
        body: new Blob([head, new Uint8Array([1, 2, 3]), '\r\n--parityb--\r\n']),
        headers: { 'content-type': 'multipart/form-data; boundary=parityb' },
      });
    };
    const stored = (type: string) => (type.includes('png') ? 'png' : type.includes('webp') ? 'webp' : 'jpg');
    const actual: Record<string, string> = {};
    for (const ext of [...Object.keys(IMAGE_EXTENSIONS), ...NOT_IMAGE_EXTENSIONS]) {
      const res = await send(`scan.${ext}`, ext in IMAGE_EXTENSIONS ? client : second.client);
      actual[ext] = res.status === 201 ? (await receiptRow(res.json.id)).image_ext : `${res.status} ${res.json?.error}`;
    }
    const expected: Record<string, string> = {};
    for (const [ext, type] of Object.entries(IMAGE_EXTENSIONS)) expected[ext] = stored(type);
    for (const ext of NOT_IMAGE_EXTENSIONS) expected[ext] = '400 Must be an image';
    expect(actual).toEqual(expected);

    // Case-insensitive; only the last extension counts; no extension, a trailing dot or a dot-file name (".png") is not an image.
    for (const [name, status] of [['SCAN.PNG', 201], ['scan.Heic', 201], ['scan.txt.png', 201], ['scan.tar.jpg', 201], ['scan.png.txt', 400], ['scan.', 400], ['scan', 400], ['.png', 400]] as const) {
      const res = await send(name, second.client);
      expect([name, res.status]).toEqual([name, status]);
    }
  }, { timeout: 30000 });

  parityTest('only the declared MIME type is checked: any image/* is accepted whatever the bytes are, an empty file too', async () => {
    const { client } = await newHouseholdUser();
    const text = await upload(client, { image: image(new TextEncoder().encode('definitely not a png'), 'image/png', 'a.png') });
    expect(text.status).toBe(201);
    const empty = await upload(client, { image: image(0, 'image/jpeg', 'empty.jpg') });
    expect(empty.status).toBe(201);
    expect(readFileSync(`${receiptDir()}/${empty.json.id}.jpg`).length).toBe(0);
  });

  parityTest('"Must be an image": a missing image part, a text field, or a non-image type', async () => {
    const { client } = await newHouseholdUser();
    const cases: Record<string, Part>[] = [
      {},
      { image: 'not a file' },
      { photo: image() },
      { image: image(4, 'text/plain', 'a.txt') },
      { image: image(4, 'application/pdf', 'a.pdf') },
      { image: image(4, '', 'noType') },
    ];
    const before = receiptFiles().length;
    for (const parts of cases) {
      const res = await upload(client, parts);
      expect(res.status).toBe(400);
      expect(res.json).toEqual({ error: 'Must be an image' });
      expectHeaders(res, jsonHeaders());
    }
    expect(receiptFiles().length).toBe(before);
  });

  parityTest('QUIRK: a body that is not multipart/form-data crashes the handler with a 500', async () => {
    const { client } = await newHouseholdUser();
    const json = await client.post('/api/receipts', { image: 'x' });
    expect(json.status).toBe(500);
    expect(json.json).toEqual({ error: 'Internal server error' });
    const broken = await client.post('/api/receipts', undefined, {
      body: 'garbage',
      headers: { 'content-type': 'multipart/form-data; boundary=nope' },
    });
    expect(broken.status).toBe(500);
    expect(broken.json).toEqual({ error: 'Internal server error' });
  });

  parityTest('a urlencoded form is parsed (no image part: 400 "Must be an image"); other content types crash like any non-form body', async () => {
    const { client } = await newHouseholdUser();
    const urlencoded = await client.post('/api/receipts', undefined, {
      body: 'image=x',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    expect(urlencoded.status).toBe(400);
    expect(urlencoded.json).toEqual({ error: 'Must be an image' });
    expectHeaders(urlencoded, jsonHeaders());
    const plain = await client.post('/api/receipts', undefined, { body: 'image=x', headers: { 'content-type': 'text/plain' } });
    expect(plain.status).toBe(500);
    expect(plain.json).toEqual({ error: 'Internal server error' });
  });

  parityTest('size limit: exactly 8 MiB is stored, one byte more is 413 "Image too large (max 8MB)"', async () => {
    const { client } = await newHouseholdUser();
    const ok = await upload(client, { image: image(8 * 1024 * 1024, 'image/jpeg', 'big.jpg') });
    expect(ok.status).toBe(201);
    expect(readFileSync(`${receiptDir()}/${ok.json.id}.jpg`).length).toBe(8 * 1024 * 1024);

    const before = receiptFiles().length;
    const tooBig = await upload(client, { image: image(8 * 1024 * 1024 + 1, 'image/jpeg', 'big.jpg') });
    expect(tooBig.status).toBe(413);
    expect(tooBig.json).toEqual({ error: 'Image too large (max 8MB)' });
    expectHeaders(tooBig, jsonHeaders());
    expect(receiptFiles().length).toBe(before);
  });

  parityTest('uploads are exempt from the JSON body cap (MAX_BODY_BYTES)', async () => {
    const { client } = await newHouseholdUser();
    const res = await upload(client, { image: image(parity.maxBodyBytes * 2) });
    expect(res.status).toBe(201);
  });

  parityTest('total: parsed as a number, blank means null, junk and negatives become 0; the table rounds to 2 places', async () => {
    const { client } = await newHouseholdUser();
    const cases: [string | null, number | null][] = [
      ['12.5', 12.5],
      ['0', 0],
      ['', null],
      [null, null],
      ['abc', 0],
      ['-5', 0],
      [' ', 0],
      ['12.345', 12.345],
    ];
    for (const [total, expected] of cases) {
      const res = await upload(client, total === null ? { image: image() } : { image: image(), total });
      expect(res.status).toBe(201);
      expect(res.json.total).toBe(expected);
      const row = await receiptRow(res.json.id);
      expect(row.total === null ? null : Number(row.total)).toBe(expected === null ? null : Math.round(expected * 100) / 100);
    }
  });

  parityTest('total is clamped to the receipts.total DECIMAL(10,2) maximum 99999999.99, Infinity included (Q-R7)', async () => {
    const { client } = await newHouseholdUser();
    for (const total of ['100000000', '99999999999', '1e999']) {
      const res = await upload(client, { image: image(), total });
      expect(res.status).toBe(201);
      expect(res.json.total).toBe(99999999.99);
      const row = await receiptRow(res.json.id);
      expect(Number(row.total)).toBe(99999999.99);
    }
  });

  parityTest('items: sanitised to { name, quantity, unit, price }, bad entries dropped, at most 200', async () => {
    const { client } = await newHouseholdUser();
    const items = [
      { name: '  Milk  ', quantity: 2, unit: ' l ', price: 1.99 },
      { name: 'Bread' },
      { name: '', quantity: 1 },
      { name: 5 },
      { quantity: 3 },
      null,
      'text',
      7,
      [],
      { name: 'x'.repeat(250), quantity: -2, price: -1, unit: 'y'.repeat(30) },
      { name: 'Text numbers', quantity: '3', price: '2.5', unit: '   ' },
      { name: 'Junk', quantity: 'abc', price: 'abc', unit: 4 },
    ];
    const res = await upload(client, { image: image(), items: JSON.stringify(items) });
    expect(res.status).toBe(201);
    expectHeaders(res, jsonHeaders());
    const expected = [
      { name: 'Milk', quantity: 2, unit: 'l', price: 1.99 },
      { name: 'Bread', quantity: 0, unit: null, price: 0 },
      { name: 'x'.repeat(200), quantity: 0, unit: 'y'.repeat(20), price: 0 },
      { name: 'Text numbers', quantity: 3, unit: null, price: 2.5 },
      { name: 'Junk', quantity: 0, unit: null, price: 0 },
    ];
    expect(res.json).toEqual({ id: uuidV4(), total: null, items: expected, matches: null });
    expect((await receiptRow(res.json.id)).items).toEqual(expected);

    const many = Array.from({ length: 205 }, (_, i) => ({ name: `Item ${i}`, quantity: 1, price: 1 }));
    const capped = await upload(client, { image: image(), items: JSON.stringify(many) });
    expect(capped.json.items).toHaveLength(200);
    expect(capped.json.items[199].name).toBe('Item 199');
  });

  parityTest('items that are not a JSON array are stored as null and answered as []; an empty array is stored as []', async () => {
    const { client } = await newHouseholdUser();
    for (const items of ['{"a":1}', '"text"', '5', 'null']) {
      const res = await upload(client, { image: image(), items });
      expect(res.status).toBe(201);
      expect(res.json.items).toEqual([]);
      expect((await receiptRow(res.json.id)).items).toBeNull();
    }
    const empty = await upload(client, { image: image(), items: '[]' });
    expect(empty.json.items).toEqual([]);
    expect((await receiptRow(empty.json.id)).items).toEqual([]);
    const blank = await upload(client, { image: image(), items: '' });
    expect(blank.status).toBe(201);
    expect((await receiptRow(blank.json.id)).items).toBeNull();
  });

  parityTest('invalid items JSON is 400 "Invalid items payload" and nothing is stored', async () => {
    const { client, household } = await newHouseholdUser();
    const before = receiptFiles().length;
    const res = await upload(client, { image: image(), items: '{broken' });
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ error: 'Invalid items payload' });
    expectHeaders(res, jsonHeaders());
    expect(receiptFiles().length).toBe(before);
    expect(await count(db()`SELECT COUNT(*) AS c FROM receipts WHERE household_id = ${household.id}`)).toBe(0);
  });

  parityTest('list_id: another household\'s list or an unknown one is 404 "List not found"; nothing is stored', async () => {
    const a = await newHouseholdUser();
    const b = await newHouseholdUser();
    const theirs = await createList(b.client, { name: 'Theirs' });
    const before = receiptFiles().length;
    for (const list_id of [theirs.id, MISSING_ID, 'not-a-uuid']) {
      const res = await upload(a.client, { image: image(), list_id, items: '[{"name":"Milk"}]' });
      expect(res.status).toBe(404);
      expect(res.json).toEqual({ error: 'List not found' });
      expectHeaders(res, jsonHeaders());
    }
    expect(receiptFiles().length).toBe(before);
    expect(await count(db()`SELECT COUNT(*) AS c FROM receipts WHERE household_id = ${a.household.id}`)).toBe(0);
  });

  parityTest('the list is checked before the items payload', async () => {
    const { client } = await newHouseholdUser();
    const res = await upload(client, { image: image(), list_id: MISSING_ID, items: '{broken' });
    expect(res.status).toBe(404);
    expect(res.json).toEqual({ error: 'List not found' });
  });

  parityTest('QUIRK: an empty list_id passes the check but violates the foreign key: 500 and an orphaned file', async () => {
    const { client, household } = await newHouseholdUser();
    const before = new Set(receiptFiles());
    const res = await upload(client, { image: image(), list_id: '' });
    expect(res.status).toBe(500);
    expect(res.json).toEqual({ error: 'Internal server error' });
    const added = receiptFiles().filter((f) => !before.has(f));
    expect(added).toHaveLength(1);
    expect(await count(db()`SELECT COUNT(*) AS c FROM receipts WHERE household_id = ${household.id}`)).toBe(0);
  });

  parityTest('a receipt attached to a list without items keeps matches null and ticks nothing', async () => {
    const { client, household } = await newHouseholdUser();
    const list = await createList(client, { name: 'Weekly' });
    await addListItem(client, list.id, { name: 'Milk' });
    for (const parts of [{}, { items: '[]' }, { items: '[{"name":""}]' }, { items: '{"x":1}' }]) {
      const res = await upload(client, { image: image(), list_id: list.id, ...parts });
      expect(res.status).toBe(201);
      expect(res.json.matches).toBeNull();
    }
    expect((await listItems(client, list.id)).map((i) => i.is_checked)).toEqual([false]);
    const rows = (await db()`SELECT list_id FROM receipts WHERE household_id = ${household.id}`) as any[];
    expect(rows.map((r) => r.list_id)).toEqual([list.id, list.id, list.id, list.id]);
  });
}, { modes: DB_MODES });

// ---- receipt matching -----------------------------------------------------

async function matchSetup(names: string[]) {
  const u = await newHouseholdUser();
  const list = await createList(u.client, { name: 'Weekly' });
  const ids: Record<string, string> = {};
  for (const [i, name] of names.entries()) {
    const item = await addListItem(u.client, list.id, { name, quantity: 2, unit: 'Stk', price: 1.2 + i });
    ids[`${name}#${i}`] = item.id;
  }
  const idOf = (name: string) => Object.entries(ids).find(([k]) => k.startsWith(`${name}#`))![1];
  return { ...u, list, idOf };
}

function lines(...names: (string | { name: string; quantity?: number; price?: number })[]) {
  return JSON.stringify(names.map((n) => (typeof n === 'string' ? { name: n, quantity: 1, price: 1 } : n)));
}

parityDescribe('POST /api/receipts matching', () => {
  parityTest('exact, normalised, stem and prefix matches tick the items and are reported in score order', async () => {
    const { client, list, idOf } = await matchSetup(['Tomaten', 'Vollmilch', 'Äpfel', 'Joghurt', 'Butter', 'Brot']);
    const res = await upload(client, {
      image: image(),
      list_id: list.id,
      items: lines(
        'Tomate', // stem match (90)
        'VOLLMILCH 3,5% 1L', // pack-size tokens are dropped, exact (100)
        'Aepfel', // umlaut digraph, exact (100)
        'Joghurt Natur 500g', // prefix match (75)
        'Butterkeks', // single-token prefix = stem match (90)
        'Bio Joghurt', // contains only (60): below the threshold
        'Gurke', // nothing on the list
      ),
    });
    expect(res.status).toBe(201);
    expectHeaders(res, jsonHeaders());
    // matched is sorted by score (descending), ties keep the line order; each item is claimed once.
    expect(res.json.matches).toEqual({
      matched: [
        { line: 'VOLLMILCH 3,5% 1L', item_id: idOf('Vollmilch'), item_name: 'Vollmilch' },
        { line: 'Aepfel', item_id: idOf('Äpfel'), item_name: 'Äpfel' },
        { line: 'Tomate', item_id: idOf('Tomaten'), item_name: 'Tomaten' },
        { line: 'Butterkeks', item_id: idOf('Butter'), item_name: 'Butter' },
        { line: 'Joghurt Natur 500g', item_id: idOf('Joghurt'), item_name: 'Joghurt' },
      ],
      unmatched: ['Bio Joghurt', 'Gurke'],
    });

    const items = await listItems(client, list.id);
    const state = Object.fromEntries(items.map((i) => [i.name, i.is_checked]));
    expect(state).toEqual({ Tomaten: true, Vollmilch: true, 'Äpfel': true, Joghurt: true, Butter: true, Brot: false });
  });

  parityTest('a line that only contains the item name (score 60) is below the threshold and ticks nothing', async () => {
    const { client, list } = await matchSetup(['Joghurt']);
    const res = await upload(client, { image: image(), list_id: list.id, items: lines('Bio Joghurt') });
    expect(res.json.matches).toEqual({ matched: [], unmatched: ['Bio Joghurt'] });
    expect((await listItems(client, list.id))[0].is_checked).toBe(false);
    // The same item is matched by a line that starts with its name (score 75).
    const prefix = await upload(client, { image: image(), list_id: list.id, items: lines('Joghurt Natur') });
    expect(prefix.json.matches.matched.map((m: any) => m.line)).toEqual(['Joghurt Natur']);
  });

  parityTest('a ticked item is checked by the uploader, gets the unit price, and its stock and history are updated', async () => {
    const { client, list, username, idOf } = await matchSetup(['Tomaten', 'Eggs']);
    const res = await upload(client, {
      image: image(),
      list_id: list.id,
      items: JSON.stringify([
        { name: 'Tomaten', quantity: 3, price: 10 }, // line total 10 for 3 = 3.33 each
        { name: 'Eggs', quantity: 2, price: 0 }, // price 0: the item keeps its own price
      ]),
    });
    expect(res.status).toBe(201);
    expect(res.json.matches.matched.map((m: any) => m.item_name)).toEqual(['Tomaten', 'Eggs']);

    const items = await listItems(client, list.id);
    const tomaten = items.find((i) => i.name === 'Tomaten');
    const eggs = items.find((i) => i.name === 'Eggs');
    expect(tomaten).toMatchObject({ id: idOf('Tomaten'), is_checked: true, checked_by: username, price: 3.33, quantity: 2 });
    expect(tomaten.checked_at).toEqual(isoTimestamp());
    // The second item (index 1) was created with price 1.2 + 1 = 2.2.
    expect(eggs).toMatchObject({ is_checked: true, checked_by: username, price: 2.2 });

    // Stock grows by the item's own quantity (not the receipt line's).
    const stock = (await client.get('/api/stock')).json;
    expect(stock.map((s: any) => [s.name, s.quantity, s.unit])).toEqual([['Eggs', 2, 'Stk'], ['Tomaten', 2, 'Stk']]);

    // The scanned unit price is written to the item history.
    const history = await client.get('/api/households/me/history?q=Tomaten');
    expect(history.json).toEqual([
      expect.objectContaining({ name: 'Tomaten', quantity: 2, unit: 'Stk', bought_count: 2 }),
    ]);
    const rows = (await db()`SELECT price FROM item_history WHERE name = 'Tomaten' AND household_id = ${(await client.get('/api/households/me')).json.id}`) as any[];
    expect(Number(rows[0].price)).toBe(3.33);
  });

  parityTest('line quantity 0 uses the line price as the unit price', async () => {
    const { client, list } = await matchSetup(['Tomaten']);
    await upload(client, { image: image(), list_id: list.id, items: JSON.stringify([{ name: 'Tomaten', quantity: 0, price: 4.5 }]) });
    expect((await listItems(client, list.id))[0]).toMatchObject({ is_checked: true, price: 4.5 });
  });

  parityTest('already checked items and items of other lists are never matched', async () => {
    const { client, list } = await matchSetup(['Tomaten']);
    const other = await createList(client, { name: 'Other' });
    await addListItem(client, other.id, { name: 'Gurke' });
    const first = await addListItem(client, list.id, { name: 'Milch' });
    await client.patch(`/api/lists/${list.id}/items/${first.id}`, { is_checked: true });
    const res = await upload(client, { image: image(), list_id: list.id, items: lines('Milch', 'Gurke', 'Tomaten') });
    expect(res.json.matches.matched.map((m: any) => m.line)).toEqual(['Tomaten']);
    expect(res.json.matches.unmatched).toEqual(['Milch', 'Gurke']);
    expect((await listItems(client, other.id))[0].is_checked).toBe(false);
  });

  parityTest('an item is claimed once: the second line for it stays unmatched', async () => {
    const { client, list } = await matchSetup(['Tomaten']);
    const res = await upload(client, { image: image(), list_id: list.id, items: lines('Tomaten', 'tomaten') });
    expect(res.json.matches).toEqual({
      matched: [{ line: 'Tomaten', item_id: expect.any(String), item_name: 'Tomaten' }],
      unmatched: ['tomaten'],
    });
  });

  parityTest('a line that two different items score equally for is ambiguous and left unmatched', async () => {
    const { client, list } = await matchSetup(['Eier', 'eier', 'Milch']);
    const res = await upload(client, { image: image(), list_id: list.id, items: lines('Eier', 'Milch') });
    expect(res.json.matches).toEqual({
      matched: [{ line: 'Milch', item_id: expect.any(String), item_name: 'Milch' }],
      unmatched: ['Eier'],
    });
    const state = (await listItems(client, list.id)).map((i) => [i.name, i.is_checked]);
    expect(state).toEqual(expect.arrayContaining([['Eier', false], ['eier', false], ['Milch', true]]));
  });

  parityTest('the better of two candidates wins when the scores differ', async () => {
    const { client, list, idOf } = await matchSetup(['Milchreis', 'Milch']);
    const res = await upload(client, { image: image(), list_id: list.id, items: lines('Milch') });
    expect(res.json.matches.matched).toEqual([{ line: 'Milch', item_id: idOf('Milch'), item_name: 'Milch' }]);
  });

  parityTest('nothing matches: everything is unmatched in line order and the list is unchanged', async () => {
    const { client, list } = await matchSetup(['Tomaten']);
    const res = await upload(client, { image: image(), list_id: list.id, items: lines('Gurke', 'Zwiebel') });
    expect(res.json.matches).toEqual({ matched: [], unmatched: ['Gurke', 'Zwiebel'] });
    expect((await listItems(client, list.id))[0].is_checked).toBe(false);
    expect((await client.get('/api/stock')).json).toEqual([]);
  });

  parityTest('the uploader\'s household members see the ticks', async () => {
    const a = await matchSetup(['Tomaten']);
    const m = await newMember(a.household);
    await upload(a.client, { image: image(), list_id: a.list.id, items: lines('Tomaten') });
    expect((await listItems(m.client, a.list.id))[0].is_checked).toBe(true);
  });

  // [list item, receipt line, expected score band]; one list and one item per row.
  const boundaryCases: [string, string, 'match' | 'none', string][] = [
    // stem equality needs the shorter token to be at least 4 characters
    ['Brot', 'Brote', 'match', '4-char stem is a prefix match (90)'],
    ['Eier', 'Eiern', 'match', '4-char stem, plural'],
    ['Tee', 'Tees', 'none', '3-char stem is too short'],
    ['Rum', 'Rumpel', 'none', '3-char token never stems'],
    // multi-token prefix (75) needs the shorter name to be at least 5 characters
    ['Apfel', 'Apfel Gala', 'match', '5-char prefix of a longer name (75)'],
    ['Brot', 'Brot Dunkel', 'none', '4-char prefix is below the 5-char limit'],
    ['Apfel', 'Bio Apfel', 'none', '5-char contains only (60) is below the threshold'],
    ['Brot', 'Dunkles Brot', 'none', '4-char contains (0)'],
    // token order and token count
    ['Rote Zwiebel', 'Rote Zwiebeln', 'match', 'every token stems (90)'],
    ['Rote Zwiebel', 'Zwiebeln Rote', 'none', 'token order matters'],
    // normalisation: sharp s, umlauts, digraphs
    ['Strauß', 'Strauss', 'match', 'ß is ss'],
    ['Strauss', 'Strauß', 'match', 'ss is ß'],
    ['Müller', 'Mueller', 'match', 'ü equals ue'],
    ['Mueller', 'Müller', 'match', 'ue equals ü'],
    ['Äpfel', 'Aepfel', 'match', 'ä equals ae'],
    ['Schön', 'Schoen', 'match', 'ö equals oe'],
    ['Dull', 'Duell', 'match', 'digraph collapse applies everywhere, not only for umlauts'],
    ['Café', 'Cafe', 'none', 'other accents are replaced by a space, "caf" is only 3 characters'],
    // pack-size and unit tokens are removed from the line (and the item)
    ['Eier', 'Eier 6er', 'match', '"6er" is a quantity token'],
    ['Eier', 'Eier 6 Stk', 'match', 'a bare number and "stk" are dropped'],
    ['Wasser', 'Wasser 6x', 'match', '"6x" is a quantity token'],
    ['Tomaten', 'Tomaten kg', 'match', 'a bare unit word is dropped'],
    ['Tomaten', 'Tomaten 500 g', 'match', 'number and unit separately'],
    ['Milch', 'Milch 1,5%', 'match', '"1,5%" splits into number tokens'],
    ['Milch', 'Milch 1.5L', 'match', '"1.5L" splits into "1" and "5l"'],
    // a name made only of pack-size tokens normalises to nothing and never matches
    ['Tomaten', 'Stk', 'none', 'a line that is just a unit'],
    ['Tomaten', '500g', 'none', 'a line that is just a pack size'],
    ['Pack', 'Pack', 'none', 'an item that is just a unit word never matches'],
    ['Tomaten', '', 'none', 'an empty line name is dropped before matching'],
  ];

  parityTest('boundaries and token rules of the matcher', async () => {
    const { client } = await newHouseholdUser();
    for (const [item, line, expected, why] of boundaryCases) {
      const list = await createList(client, { name: 'Case' });
      const added = await addListItem(client, list.id, { name: item });
      const res = await upload(client, { image: image(), list_id: list.id, items: JSON.stringify([{ name: line, quantity: 1, price: 1 }]) });
      expect(res.status).toBe(201);
      const empty = line === '';
      // An empty line name is dropped by the items sanitiser, so there are no lines and no matching at all.
      const got = empty ? null : res.json.matches;
      const label = `${item} <- ${line}: ${why}`;
      if (empty) {
        expect([label, got]).toEqual([label, null]);
      } else if (expected === 'match') {
        expect([label, got]).toEqual([label, { matched: [{ line, item_id: added.id, item_name: item }], unmatched: [] }]);
      } else {
        expect([label, got]).toEqual([label, { matched: [], unmatched: [line] }]);
      }
      expect([label, (await listItems(client, list.id))[0].is_checked]).toEqual([label, expected === 'match']);
    }
  }, { timeout: 30000 });

  parityTest('the score decides the order: a line with a stray "x" (prefix, 75) comes after an exact line, "6x" does not', async () => {
    const { client, list, idOf } = await matchSetup(['Wasser', 'Eier']);
    const stray = await upload(client, { image: image(), list_id: list.id, items: lines('Wasser 6 x', 'Eier') });
    // "x" is not a unit token: "wasser x" only starts with "wasser" (75); "eier" is exact (100).
    expect(stray.json.matches.matched).toEqual([
      { line: 'Eier', item_id: idOf('Eier'), item_name: 'Eier' },
      { line: 'Wasser 6 x', item_id: idOf('Wasser'), item_name: 'Wasser' },
    ]);
    const other = await matchSetup(['Wasser', 'Eier']);
    const clean = await upload(other.client, { image: image(), list_id: other.list.id, items: lines('Wasser 6x', 'Eier') });
    // "6x" is dropped: both exact (100), ties keep the line order.
    expect(clean.json.matches.matched.map((m: any) => m.line)).toEqual(['Wasser 6x', 'Eier']);
  });

  parityTest('a 4-character stem (90) ranks above a 5-character prefix (75) even when it comes later on the receipt', async () => {
    const { client, list, idOf } = await matchSetup(['Apfel', 'Brot']);
    const res = await upload(client, { image: image(), list_id: list.id, items: lines('Apfel Gala', 'Brote') });
    expect(res.json.matches.matched).toEqual([
      { line: 'Brote', item_id: idOf('Brot'), item_name: 'Brot' },
      { line: 'Apfel Gala', item_id: idOf('Apfel'), item_name: 'Apfel' },
    ]);
  });
}, { modes: DB_MODES });

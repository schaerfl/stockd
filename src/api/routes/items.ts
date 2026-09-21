import pool, { withTransaction } from '../db/connection';
import { parseBody, addItemSchema, updateItemSchema, reorderSchema, createCategorySchema, updateCategorySchema, setupCategoriesSchema, createHistoryItemSchema, updateHistoryItemSchema } from '../middleware/validate';
import { sanitiseStrings } from '../middleware/sanitise';
import type { SessionUser } from '../middleware/auth';
import type { RowDataPacket, ResultSetHeader } from 'mysql2';
import { broadcast } from './ws';
import { upsertStock, subtractStock, replenishIfLow } from './stock';
import { redisCachedJson, redisInvalidateQueryCache } from '../lib/redis';
import { quickwitSearchNames, quickwitIndexItems } from '../lib/quickwit';
import { isOwnedCategory, isOwnedStore } from '../lib/ownership';
import { fuzzyScore } from '../../shared/fuzzy';

const exec = (sql: string, params: any[] = []) => pool.execute(sql, params);
const query = (sql: string, params: any[] = []) => pool.execute<RowDataPacket[]>(sql, params);

// Fire-and-forget: the response must never wait on (or fail because of) the
// optional search index. Only values already in scope are indexed — no extra
// queries just to fill the document.
function indexInQuickwit(householdId: string, name: string, description = ''): void {
  const trimmed = name.trim();
  void quickwitIndexItems([{
    doc_id: `${householdId}:${trimmed.toLowerCase()}`,
    household_id: householdId,
    name: trimmed,
    description,
    category_name: '',
  }]);
}

export async function handleGetItems(req: Request, user: SessionUser, listId: string): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  const [lists] = await query('SELECT id FROM lists WHERE id = ? AND household_id = ?', [listId, user.household_id]);
  if (lists.length === 0) return Response.json({ error: 'Not found' }, { status: 404 });

  const [items] = await query(
    `SELECT i.*, c.name as category_name, c.emoji as category_emoji, c.sort_order as category_sort,
            u_add.username as added_by_name, u_check.username as checked_by_name,
            s.name as store_name
     FROM items i
     LEFT JOIN categories c ON c.id = i.category_id
     LEFT JOIN users u_add ON u_add.id = i.added_by
     LEFT JOIN users u_check ON u_check.id = i.checked_by
     LEFT JOIN stores s ON s.id = i.store_id
     WHERE i.list_id = ?
     ORDER BY c.sort_order, i.sort_order, i.created_at`,
    [listId]
  );

  const grouped: Record<string, { category: { id: string; name: string; emoji: string }; items: any[] }> = {};

  for (const item of items) {
    const catKey = item.category_id ?? 'uncategorized';
    if (!grouped[catKey]) {
      grouped[catKey] = {
        category: { id: item.category_id ?? 'uncategorized', name: item.category_name ?? 'Other', emoji: item.category_emoji ?? '🛒' },
        items: [],
      };
    }
    grouped[catKey].items.push({
      id: item.id, name: item.name, quantity: Number(item.quantity), unit: item.unit,
      note: item.note, store_id: item.store_id, store_name: item.store_name, price: Number(item.price),
      is_checked: item.is_checked === 1, checked_at: item.checked_at,
      checked_by: item.checked_by_name, added_by: item.added_by_name, sort_order: item.sort_order, created_at: item.created_at,
    });
  }

  return Response.json(Object.values(grouped));
}

export async function handleAddItem(req: Request, user: SessionUser, listId: string): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  const [lists] = await query('SELECT id FROM lists WHERE id = ? AND household_id = ?', [listId, user.household_id]);
  if (lists.length === 0) return Response.json({ error: 'Not found' }, { status: 404 });

  const parsed = await parseBody(req, addItemSchema);
  if ('error' in parsed) return parsed.error;

  const data = sanitiseStrings(parsed.data) as typeof parsed.data;

  // Category/store ids must belong to this household (or be a global default
  // category); null still clears the field.
  if (typeof data.category_id === 'string' && !(await isOwnedCategory(user.household_id, data.category_id))) {
    return Response.json({ error: 'Invalid category' }, { status: 400 });
  }
  if (typeof data.store_id === 'string' && !(await isOwnedStore(user.household_id, data.store_id))) {
    return Response.json({ error: 'Invalid store' }, { status: 400 });
  }

  const id = crypto.randomUUID();

  // Append below everything already on the list, so a manually reordered
  // group keeps its order and the new item lands at the bottom of it.
  const [[{ max_sort }]] = await query(
    'SELECT COALESCE(MAX(sort_order), -1) AS max_sort FROM items WHERE list_id = ?',
    [listId]
  );

  await exec(
    'INSERT INTO items (id, list_id, category_id, added_by, name, quantity, unit, note, store_id, price, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [id, listId, data.category_id ?? null, user.id, data.name, data.quantity, data.unit ?? null, data.note ?? null, data.store_id ?? null, data.price, Number(max_sort) + 1]
  );

  // Record in item_history so it shows up in Items tab even if removed later
  await exec(
    `INSERT INTO item_history (id, household_id, user_id, name, category_id, quantity, unit, store_id, price)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE name = VALUES(name)`,
    [crypto.randomUUID(), user.household_id, user.id, data.name.trim(), data.category_id ?? null, data.quantity, data.unit ?? null, data.store_id ?? null, data.price]
  );

  const item = { id, list_id: listId, name: data.name, quantity: data.quantity, unit: data.unit, is_checked: false };
  indexInQuickwit(user.household_id, data.name);
  broadcast(user.household_id, { type: 'ITEM_ADDED', payload: { ...item, listId } });
  await redisInvalidateQueryCache(user.household_id);
  return Response.json(item, { status: 201 });
}

export async function handleUpdateItem(req: Request, user: SessionUser, listId: string, itemId: string): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  const [items] = await query(
    'SELECT i.* FROM items i JOIN lists l ON l.id = i.list_id WHERE i.id = ? AND i.list_id = ? AND l.household_id = ?',
    [itemId, listId, user.household_id]
  );
  if (items.length === 0) return Response.json({ error: 'Not found' }, { status: 404 });

  const parsed = await parseBody(req, updateItemSchema);
  if ('error' in parsed) return parsed.error;

  const data = sanitiseStrings(parsed.data) as typeof parsed.data;

  // Category/store ids must belong to this household (or be a global default
  // category); null still clears the field.
  if (typeof data.category_id === 'string' && !(await isOwnedCategory(user.household_id, data.category_id))) {
    return Response.json({ error: 'Invalid category' }, { status: 400 });
  }
  if (typeof data.store_id === 'string' && !(await isOwnedStore(user.household_id, data.store_id))) {
    return Response.json({ error: 'Invalid store' }, { status: 400 });
  }

  const updates: string[] = [];
  const values: any[] = [];

  if (data.name !== undefined) { updates.push('name = ?'); values.push(data.name); }
  if (data.quantity !== undefined) { updates.push('quantity = ?'); values.push(data.quantity); }
  if (data.unit !== undefined) { updates.push('unit = ?'); values.push(data.unit); }
  if (data.category_id !== undefined) { updates.push('category_id = ?'); values.push(data.category_id); }
  if (data.note !== undefined) { updates.push('note = ?'); values.push(data.note); }
  if (data.store_id !== undefined) { updates.push('store_id = ?'); values.push(data.store_id); }
  if (data.price !== undefined) { updates.push('price = ?'); values.push(data.price); }
  if (data.sort_order !== undefined) { updates.push('sort_order = ?'); values.push(data.sort_order); }

  if (data.is_checked === false) {
    updates.push('is_checked = ?'); values.push(0);
    updates.push('checked_by = ?'); values.push(null);
    updates.push('checked_at = ?'); values.push(null);

    const item = items[0];
    // Subtract from household stock
    await subtractStock(user.household_id!, item.name, Number(item.quantity));
  }

  if (updates.length === 0 && data.is_checked !== true) return Response.json({ error: 'No fields to update' }, { status: 400 });

  if (updates.length > 0) {
    values.push(itemId);
    await exec(`UPDATE items SET ${updates.join(', ')} WHERE id = ?`, values);
  }

  if (data.is_checked === true) {
    // Same code path as the receipt auto-tick (checkOffItem): item row,
    // history upsert, stock increment, broadcast.
    await checkOffItem(user, listId, items[0], data.price);
  } else if (data.is_checked === false) {
    // After the row is actually unchecked, never before: replenishIfLow skips
    // an item that already sits unchecked on the target list, and this item is
    // that item whenever the household replenishes into the list it shops from.
    try {
      await replenishIfLow(user.household_id!, items[0].name, user.id);
    } catch {}

    broadcast(user.household_id, {
      type: 'ITEM_TOGGLED', payload: { itemId, listId, is_checked: false, checked_by: user.username },
    });
  }
  else if (updates.length > 0) {
    // Quantity, unit, name… — without this other devices keep the stale row.
    broadcast(user.household_id, { type: 'ITEM_UPDATED', payload: { itemId, listId } });
  }

  await redisInvalidateQueryCache(user.household_id);
  return Response.json({ ok: true });
}

/**
 * Check an item off its list — the single code path shared by the manual
 * toggle (handleUpdateItem) and the receipt auto-tick: the item row is marked
 * checked, the price is written back to the item and to item_history, the
 * household stock is incremented and the change is broadcast. Cache
 * invalidation is left to the caller so bulk callers invalidate once.
 *
 * `price` overrides the item's stored price (receipt write-back); pass
 * undefined to keep the existing price.
 */
export async function checkOffItem(user: SessionUser, listId: string, item: RowDataPacket, price?: number): Promise<void> {
  const effectivePrice = price ?? (Number(item.price) || 0);

  await exec(
    'UPDATE items SET is_checked = 1, checked_by = ?, checked_at = ?, price = ? WHERE id = ?',
    [user.id, new Date().toISOString().slice(0, 19).replace('T', ' '), effectivePrice, item.id]
  );

  await exec(
    `INSERT INTO item_history (id, household_id, user_id, name, category_id, quantity, unit, store_id, price)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), name = VALUES(name), quantity = VALUES(quantity), unit = VALUES(unit),
       store_id = VALUES(store_id), price = VALUES(price), bought_count = bought_count + 1, last_bought_at = NOW()`,
    [crypto.randomUUID(), user.household_id, user.id, item.name.trim(), item.category_id, item.quantity, item.unit, item.store_id ?? null, effectivePrice]
  );

  // Add to household stock
  await upsertStock(user.household_id!, item.name, Number(item.quantity), item.unit, item.category_id);

  indexInQuickwit(user.household_id!, item.name);

  broadcast(user.household_id!, {
    type: 'ITEM_TOGGLED', payload: { itemId: item.id, listId, is_checked: true, checked_by: user.username },
  });
}

/**
 * PUT /api/lists/:id/items/order — persist a drag-and-drop reorder. The ids
 * are one category group in display order; items are sorted by category
 * first, so per-group positions are enough. Foreign ids are ignored.
 */
export async function handleReorderItems(req: Request, user: SessionUser, listId: string): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  const [lists] = await query('SELECT id FROM lists WHERE id = ? AND household_id = ?', [listId, user.household_id]);
  if (lists.length === 0) return Response.json({ error: 'Not found' }, { status: 404 });

  const parsed = await parseBody(req, reorderSchema);
  if ('error' in parsed) return parsed.error;

  await withTransaction(async (conn) => {
    for (const [index, itemId] of parsed.data.ids.entries()) {
      await conn.execute('UPDATE items SET sort_order = ? WHERE id = ? AND list_id = ?', [index, itemId, listId]);
    }
  });

  broadcast(user.household_id, { type: 'ITEM_UPDATED', payload: { listId } });
  await redisInvalidateQueryCache(user.household_id);
  return Response.json({ ok: true });
}

export async function handleDeleteItem(req: Request, user: SessionUser, listId: string, itemId: string): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  const [itemRows] = await query(
    'SELECT i.name, i.category_id, i.quantity, i.unit, i.store_id, i.price FROM items i JOIN lists l ON l.id = i.list_id WHERE i.id = ? AND i.list_id = ? AND l.household_id = ?',
    [itemId, listId, user.household_id]
  );

  // Ensure item exists in history before deleting from list
  if (itemRows.length > 0) {
    const item = itemRows[0];
    await exec(
      `INSERT INTO item_history (id, household_id, user_id, name, category_id, quantity, unit, store_id, price)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name = VALUES(name)`,
      [crypto.randomUUID(), user.household_id, user.id, item.name.trim(), item.category_id ?? null, item.quantity ?? 1, item.unit ?? null, item.store_id ?? null, Number(item.price) || 0]
    );
  }

  await exec(
    'DELETE i FROM items i JOIN lists l ON l.id = i.list_id WHERE i.id = ? AND i.list_id = ? AND l.household_id = ?',
    [itemId, listId, user.household_id]
  );

  broadcast(user.household_id, { type: 'ITEM_DELETED', payload: { itemId, listId } });
  await redisInvalidateQueryCache(user.household_id);
  return Response.json({ ok: true });
}

export async function handleGetHistory(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id) return Response.json([]);

  const url = new URL(req.url);
  const q = url.searchParams.get('q') || '';

  return Response.json(
    await (async () => {
      let sql = 'SELECT ih.*, c.name as category_name, c.emoji as category_emoji FROM item_history ih LEFT JOIN categories c ON c.id = ih.category_id WHERE ih.household_id = ?';
      const params: any[] = [user.household_id];

      if (q) { sql += ' AND ih.name LIKE ?'; params.push(`%${q}%`); }
      sql += ' ORDER BY ih.bought_count DESC, ih.last_bought_at DESC LIMIT 20';

      const [rows] = await query(sql, params);

      return rows.map((r) => ({
        id: r.id, name: r.name, category_id: r.category_id, category_name: r.category_name,
        category_emoji: r.category_emoji, quantity: Number(r.quantity), unit: r.unit,
        bought_count: r.bought_count, last_bought_at: r.last_bought_at,
      }));
    })()
  );
}

export async function handleSearchItems(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id) return Response.json([]);

  const url = new URL(req.url);
  const q = url.searchParams.get('q') || '';
  const categoryId = url.searchParams.get('category_id') || '';

  // Search must reflect writes immediately, so it bypasses the Redis query
  // cache on purpose (categories and stores still use it).
  return Response.json(await searchItems(user.household_id!, q, categoryId));
}

async function searchItems(householdId: string, q: string, categoryId: string): Promise<unknown> {
  const query = q.trim();

  // Empty query = full catalog for the client; keep the historical shape,
  // bounds and ordering untouched.
  if (!query) return hydrate(householdId, categoryId, null, 200, 50);

  // Quickwit narrows the candidate set to plausible names; MySQL still
  // hydrates every field and fuzzyScore decides the final order, so both
  // backends produce the same response. A null (Quickwit off/failing) or
  // empty (no candidates) result both mean "hydrate everything".
  const candidateNames = await quickwitSearchNames(householdId, query);
  const nameFilter = candidateNames && candidateNames.length > 0 ? candidateNames : null;
  const entries = await hydrate(householdId, categoryId, nameFilter, 2000, 2000);

  const scored = entries
    .map((entry, index) => ({
      entry,
      index,
      score: Math.max(
        fuzzyScore(query, entry.name),
        entry.description ? fuzzyScore(query, entry.description) * 0.6 : 0
      ),
    }))
    .filter((s) => s.score > 0);
  // Stable ranking: equal scores keep the hydration order.
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, 50).map((s) => s.entry);
}

/**
 * Gather every candidate (list rows + history-only rows) and group them by
 * normalized name. `nameFilter` restricts both queries to the given names
 * (compared case-insensitively); null applies no name restriction. All
 * filtering is name-based only — ranking happens in searchItems via
 * fuzzyScore, never here.
 */
async function hydrate(
  householdId: string,
  categoryId: string,
  nameFilter: string[] | null,
  itemsLimitRaw: number,
  historyLimitRaw: number
): Promise<{
  history_id: string | null; name: string; description: string | null; category_id: string | null; category_name: string | null; category_emoji: string | null;
  quantity: number; unit: string | null; store_id: string | null; price: number;
  lists: { item_id: string; list_id: string; list_name: string; list_emoji: string; is_checked: boolean; quantity: number; unit: string | null }[];
}[]> {
  // mysql2 cannot bind LIMIT as a placeholder, so the bounds are interpolated.
  // Both callers pass literals today; clamping to a positive integer here means
  // that stays safe even if a future caller derives one from a request.
  const itemsLimit = Math.max(1, Math.trunc(itemsLimitRaw) || 1);
  const historyLimit = Math.max(1, Math.trunc(historyLimitRaw) || 1);

  let sql = `SELECT i.id, i.name, i.quantity, i.unit, i.is_checked, i.list_id,
                    l.name as list_name, l.emoji as list_emoji,
                    c.name as category_name, c.emoji as category_emoji, c.id as category_id
             FROM items i
             JOIN lists l ON l.id = i.list_id
             LEFT JOIN categories c ON c.id = i.category_id
             WHERE l.household_id = ? AND l.is_archived = 0`;
  const params: any[] = [householdId];

  if (nameFilter && nameFilter.length > 0) {
    sql += ` AND LOWER(TRIM(i.name)) IN (${nameFilter.map(() => '?').join(',')})`;
    params.push(...nameFilter.map((n) => n.toLowerCase().trim()));
  }
  if (categoryId) { sql += ' AND i.category_id = ?'; params.push(categoryId); }
  sql += ` ORDER BY i.name, i.created_at DESC LIMIT ${itemsLimit}`;

  const [rows] = await query(sql, params);

  // Group by normalized name
  const grouped: Record<string, {
    history_id: string | null; name: string; description: string | null; category_id: string | null; category_name: string | null; category_emoji: string | null;
    quantity: number; unit: string | null; store_id: string | null; price: number;
    lists: { item_id: string; list_id: string; list_name: string; list_emoji: string; is_checked: boolean; quantity: number; unit: string | null }[];
  }> = {};

  for (const r of rows) {
    const key = r.name.toLowerCase().trim();
    if (!grouped[key]) {
      grouped[key] = {
        history_id: null, name: r.name, description: null, category_id: r.category_id, category_name: r.category_name, category_emoji: r.category_emoji,
        quantity: 1, unit: null, store_id: null, price: 0,
        lists: [],
      };
    }
    grouped[key].lists.push({
      item_id: r.id, list_id: r.list_id, list_name: r.list_name, list_emoji: r.list_emoji,
      is_checked: r.is_checked === 1, quantity: Number(r.quantity), unit: r.unit,
    });
  }

  // Fetch history_ids for items that are on lists
  const allKeys = Object.keys(grouped);
  if (allKeys.length > 0) {
    const [histIds] = await query(
      `SELECT id, name, description, quantity, unit, store_id, price FROM item_history WHERE household_id = ? AND LOWER(TRIM(name)) IN (${allKeys.map(() => '?').join(',')})`,
      [householdId, ...allKeys]
    );
    for (const h of histIds) {
      const k = h.name.toLowerCase().trim();
      if (grouped[k]) {
        grouped[k].history_id = h.id;
        grouped[k].description = h.description ?? null;
        grouped[k].quantity = Number(h.quantity) || 1;
        grouped[k].unit = h.unit ?? null;
        grouped[k].store_id = h.store_id ?? null;
        grouped[k].price = Number(h.price) || 0;
      }
    }
  }

  // Also include items from history that are NOT currently on any active list
  const existingKeys = Object.keys(grouped);
  let historySql = `SELECT ih.id as history_id, ih.name, ih.description, ih.category_id, ih.quantity, ih.unit, ih.store_id, ih.price, c.name as category_name, c.emoji as category_emoji
                    FROM item_history ih
                    LEFT JOIN categories c ON c.id = ih.category_id
                    WHERE ih.household_id = ?`;
  const historyParams: any[] = [householdId];

  if (existingKeys.length > 0) {
    historySql += ` AND LOWER(TRIM(ih.name)) NOT IN (${existingKeys.map(() => '?').join(',')})`;
    historyParams.push(...existingKeys);
  }
  if (nameFilter && nameFilter.length > 0) {
    historySql += ` AND LOWER(TRIM(ih.name)) IN (${nameFilter.map(() => '?').join(',')})`;
    historyParams.push(...nameFilter.map((n) => n.toLowerCase().trim()));
  }
  if (categoryId) { historySql += ' AND ih.category_id = ?'; historyParams.push(categoryId); }
  historySql += ` ORDER BY ih.bought_count DESC LIMIT ${historyLimit}`;

  const [historyRows] = await query(historySql, historyParams);

  for (const r of historyRows) {
    const key = r.name.toLowerCase().trim();
    if (!grouped[key]) {
      grouped[key] = {
        history_id: r.history_id, name: r.name, description: r.description ?? null, category_id: r.category_id, category_name: r.category_name, category_emoji: r.category_emoji,
        quantity: Number(r.quantity) || 1, unit: r.unit ?? null, store_id: r.store_id ?? null, price: Number(r.price) || 0,
        lists: [],
      };
    }
  }

  return Object.values(grouped);
}

export async function handleCreateHistoryItem(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  const parsed = await parseBody(req, createHistoryItemSchema);
  if ('error' in parsed) return parsed.error;

  const data = sanitiseStrings(parsed.data) as typeof parsed.data;

  const id = crypto.randomUUID();
  await exec(
    `INSERT INTO item_history (id, household_id, user_id, name, description, category_id, quantity, unit, store_id, price)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE name = VALUES(name), description = VALUES(description), category_id = VALUES(category_id), quantity = VALUES(quantity), unit = VALUES(unit), store_id = VALUES(store_id), price = VALUES(price)`,
    [id, user.household_id, user.id, data.name.trim(), data.description ?? null, data.category_id ?? null, data.quantity, data.unit ?? null, data.store_id ?? null, data.price]
  );

  indexInQuickwit(user.household_id, data.name, data.description ?? '');
  await redisInvalidateQueryCache(user.household_id);
  return Response.json({ id, name: data.name, category_id: data.category_id ?? null }, { status: 201 });
}

export async function handleUpdateHistoryItem(req: Request, user: SessionUser, itemId: string): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  const [rows] = await query('SELECT * FROM item_history WHERE id = ? AND household_id = ?', [itemId, user.household_id]);
  if (rows.length === 0) return Response.json({ error: 'Not found' }, { status: 404 });

  const parsed = await parseBody(req, updateHistoryItemSchema);
  if ('error' in parsed) return parsed.error;

  const data = sanitiseStrings(parsed.data) as typeof parsed.data;
  const updates: string[] = [];
  const values: any[] = [];

  if (data.name !== undefined) { updates.push('name = ?'); values.push(data.name.trim()); }
  if (data.description !== undefined) { updates.push('description = ?'); values.push(data.description); }
  if (data.category_id !== undefined) { updates.push('category_id = ?'); values.push(data.category_id); }
  if (data.quantity !== undefined) { updates.push('quantity = ?'); values.push(data.quantity); }
  if (data.unit !== undefined) { updates.push('unit = ?'); values.push(data.unit); }
  if (data.store_id !== undefined) { updates.push('store_id = ?'); values.push(data.store_id); }
  if (data.price !== undefined) { updates.push('price = ?'); values.push(data.price); }

  if (updates.length === 0) return Response.json({ error: 'No fields to update' }, { status: 400 });

  values.push(itemId);
  await exec(`UPDATE item_history SET ${updates.join(', ')} WHERE id = ?`, values);

  indexInQuickwit(
    user.household_id,
    data.name ?? rows[0].name,
    data.description ?? rows[0].description ?? ''
  );

  await redisInvalidateQueryCache(user.household_id);
  return Response.json({ ok: true });
}

export async function handleDeleteHistoryItem(req: Request, user: SessionUser, itemId: string): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  const [rows] = await query('SELECT name FROM item_history WHERE id = ? AND household_id = ?', [itemId, user.household_id]);
  if (rows.length === 0) return Response.json({ error: 'Not found' }, { status: 404 });
  const name = String(rows[0].name).trim();

  // Deleting an article means the household is done with it, so the catalog
  // entry, the stock row and any rows on active lists all go together — the
  // three tables are only linked by (household_id, name), there is no FK to
  // cascade. Archived lists are a record of what was actually bought and are
  // deliberately left intact.
  const result = await withTransaction(async (conn) => {
    const [listRows] = await conn.execute<RowDataPacket[]>(
      `SELECT DISTINCT i.list_id FROM items i JOIN lists l ON l.id = i.list_id
       WHERE l.household_id = ? AND l.is_archived = 0 AND i.name = ?`,
      [user.household_id, name]
    );
    const [itemsRes] = await conn.execute<ResultSetHeader>(
      `DELETE i FROM items i JOIN lists l ON l.id = i.list_id
       WHERE l.household_id = ? AND l.is_archived = 0 AND i.name = ?`,
      [user.household_id, name]
    );
    const [stockRes] = await conn.execute<ResultSetHeader>(
      'DELETE FROM stock WHERE household_id = ? AND name = ?',
      [user.household_id, name]
    );
    await conn.execute('DELETE FROM item_history WHERE household_id = ? AND name = ?', [user.household_id, name]);
    return {
      listIds: listRows.map((r) => String(r.list_id)),
      fromLists: itemsRes.affectedRows,
      fromStock: stockRes.affectedRows,
    };
  });

  await redisInvalidateQueryCache(user.household_id);

  // One event per affected list so open clients drop the row live, plus a
  // stock event because the Vorrat page is not keyed by list.
  for (const listId of result.listIds) {
    broadcast(user.household_id, { type: 'ITEM_DELETED', payload: { listId } });
  }
  if (result.fromStock > 0) {
    broadcast(user.household_id, { type: 'STOCK_UPDATED', payload: {} });
  }

  return Response.json({ ok: true, removed_from_lists: result.fromLists, removed_from_stock: result.fromStock });
}

export async function handleGetCategories(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id) return Response.json([], { status: 200 });

  return redisCachedJson(`cache:${user.household_id}:categories`, async () => {
    const [rows] = await query(
      'SELECT * FROM categories WHERE household_id = ? ORDER BY sort_order',
      [user.household_id]
    );
    return rows.map((r) => ({ id: r.id, name: r.name, emoji: r.emoji, sort_order: r.sort_order }));
  });
}

export async function handleCreateCategory(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  const parsed = await parseBody(req, createCategorySchema);
  if ('error' in parsed) return parsed.error;
  const { name, emoji } = sanitiseStrings(parsed.data) as { name: string; emoji: string };

  const id = crypto.randomUUID();
  const [existing] = await query(
    'SELECT MAX(sort_order) as max_sort FROM categories WHERE household_id = ?',
    [user.household_id]
  );
  const sortOrder = (existing[0]?.max_sort ?? 99) + 1;

  await exec(
    'INSERT INTO categories (id, name, emoji, household_id, sort_order) VALUES (?, ?, ?, ?, ?)',
    [id, name, emoji, user.household_id, sortOrder]
  );

  await redisInvalidateQueryCache(user.household_id);
  broadcast(user.household_id, { type: 'CATEGORIES_UPDATED', payload: {} });
  return Response.json({ id, name, emoji, sort_order: sortOrder }, { status: 201 });
}

export async function handleGetDefaultCategories(req: Request, user: SessionUser): Promise<Response> {
  const [rows] = await query(
    'SELECT id, name, emoji, sort_order FROM categories WHERE household_id IS NULL ORDER BY sort_order',
    []
  );
  return Response.json(rows.map((r) => ({ id: r.id, name: r.name, emoji: r.emoji, sort_order: r.sort_order })));
}

export async function handleSetupCategories(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  const parsed = await parseBody(req, setupCategoriesSchema);
  if ('error' in parsed) return parsed.error;

  const { categories: cats } = parsed.data;

  // Clone selected global categories into the user's household with translated names
  for (const cat of cats) {
    await exec(
      `INSERT INTO categories (id, household_id, name, emoji, sort_order)
       SELECT UUID(), ?, ?, emoji, sort_order
       FROM categories WHERE household_id IS NULL AND id = ?
       AND NOT EXISTS (SELECT 1 FROM categories c2 WHERE c2.household_id = ? AND c2.name = ?)`,
      [user.household_id, cat.name, cat.id, user.household_id, cat.name]
    );
  }

  await redisInvalidateQueryCache(user.household_id);
  broadcast(user.household_id, { type: 'CATEGORIES_UPDATED', payload: {} });
  return Response.json({ ok: true }, { status: 201 });
}

export async function handleUpdateCategory(req: Request, user: SessionUser, categoryId: string): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  const [rows] = await query('SELECT * FROM categories WHERE id = ? AND household_id = ?', [categoryId, user.household_id]);
  if (rows.length === 0) return Response.json({ error: 'Not found' }, { status: 404 });

  const parsed = await parseBody(req, updateCategorySchema);
  if ('error' in parsed) return parsed.error;

  const data = sanitiseStrings(parsed.data) as typeof parsed.data;
  const updates: string[] = [];
  const values: any[] = [];

  if (data.name !== undefined) { updates.push('name = ?'); values.push(data.name); }
  if (data.emoji !== undefined) { updates.push('emoji = ?'); values.push(data.emoji); }

  if (updates.length === 0) return Response.json({ error: 'No fields to update' }, { status: 400 });

  values.push(categoryId, user.household_id);
  await exec(`UPDATE categories SET ${updates.join(', ')} WHERE id = ? AND household_id = ?`, values);

  await redisInvalidateQueryCache(user.household_id);
  broadcast(user.household_id, { type: 'CATEGORIES_UPDATED', payload: {} });
  return Response.json({ ok: true });
}

import pool from '../db/connection';
import { parseBody, addItemSchema, updateItemSchema } from '../middleware/validate';
import { sanitiseStrings } from '../middleware/sanitise';
import type { SessionUser } from '../middleware/auth';
import type { RowDataPacket } from 'mysql2';
import { broadcast } from './ws';

const exec = (sql: string, params: any[] = []) => pool.execute(sql, params);
const query = (sql: string, params: any[] = []) => pool.execute<RowDataPacket[]>(sql, params);

export async function handleGetItems(req: Request, user: SessionUser, listId: string): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  const [lists] = await query('SELECT id FROM lists WHERE id = ? AND household_id = ?', [listId, user.household_id]);
  if (lists.length === 0) return Response.json({ error: 'Not found' }, { status: 404 });

  const [items] = await query(
    `SELECT i.*, c.name as category_name, c.emoji as category_emoji, c.sort_order as category_sort,
            u_add.username as added_by_name, u_check.username as checked_by_name
     FROM items i
     LEFT JOIN categories c ON c.id = i.category_id
     LEFT JOIN users u_add ON u_add.id = i.added_by
     LEFT JOIN users u_check ON u_check.id = i.checked_by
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
      note: item.note, is_checked: item.is_checked === 1, checked_at: item.checked_at,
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
  const id = crypto.randomUUID();

  await exec(
    'INSERT INTO items (id, list_id, category_id, added_by, name, quantity, unit, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [id, listId, data.category_id ?? null, user.id, data.name, data.quantity, data.unit ?? null, data.note ?? null]
  );

  const item = { id, list_id: listId, name: data.name, quantity: data.quantity, unit: data.unit, is_checked: false };
  broadcast(user.household_id, { type: 'ITEM_ADDED', payload: item });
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
  const updates: string[] = [];
  const values: any[] = [];

  if (data.name !== undefined) { updates.push('name = ?'); values.push(data.name); }
  if (data.quantity !== undefined) { updates.push('quantity = ?'); values.push(data.quantity); }
  if (data.unit !== undefined) { updates.push('unit = ?'); values.push(data.unit); }
  if (data.category_id !== undefined) { updates.push('category_id = ?'); values.push(data.category_id); }
  if (data.note !== undefined) { updates.push('note = ?'); values.push(data.note); }
  if (data.sort_order !== undefined) { updates.push('sort_order = ?'); values.push(data.sort_order); }

  if (data.is_checked !== undefined) {
    updates.push('is_checked = ?'); values.push(data.is_checked ? 1 : 0);
    updates.push('checked_by = ?'); values.push(data.is_checked ? user.id : null);
    updates.push('checked_at = ?'); values.push(data.is_checked ? new Date().toISOString().slice(0, 19).replace('T', ' ') : null);

    if (data.is_checked) {
      const item = items[0];
      const normalizedName = item.name.toLowerCase().trim();
      await exec(
        `INSERT INTO item_history (id, household_id, user_id, name, category_id, quantity, unit)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), quantity = VALUES(quantity), unit = VALUES(unit),
           bought_count = bought_count + 1, last_bought_at = NOW()`,
        [crypto.randomUUID(), user.household_id, user.id, normalizedName, item.category_id, item.quantity, item.unit]
      );
    }
  }

  if (updates.length === 0) return Response.json({ error: 'No fields to update' }, { status: 400 });

  values.push(itemId);
  await exec(`UPDATE items SET ${updates.join(', ')} WHERE id = ?`, values);

  if (data.is_checked !== undefined) {
    broadcast(user.household_id, {
      type: 'ITEM_TOGGLED', payload: { itemId, listId, is_checked: data.is_checked, checked_by: user.username },
    });
  }

  return Response.json({ ok: true });
}

export async function handleDeleteItem(req: Request, user: SessionUser, listId: string, itemId: string): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  await exec(
    'DELETE i FROM items i JOIN lists l ON l.id = i.list_id WHERE i.id = ? AND i.list_id = ? AND l.household_id = ?',
    [itemId, listId, user.household_id]
  );

  broadcast(user.household_id, { type: 'ITEM_DELETED', payload: { itemId, listId } });
  return Response.json({ ok: true });
}

export async function handleGetHistory(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id) return Response.json([]);

  const url = new URL(req.url);
  const q = url.searchParams.get('q') || '';

  let sql = 'SELECT ih.*, c.name as category_name, c.emoji as category_emoji FROM item_history ih LEFT JOIN categories c ON c.id = ih.category_id WHERE ih.household_id = ?';
  const params: any[] = [user.household_id];

  if (q) { sql += ' AND ih.name LIKE ?'; params.push(`%${q}%`); }
  sql += ' ORDER BY ih.bought_count DESC, ih.last_bought_at DESC LIMIT 20';

  const [rows] = await query(sql, params);

  return Response.json(rows.map((r) => ({
    id: r.id, name: r.name, category_id: r.category_id, category_name: r.category_name,
    category_emoji: r.category_emoji, quantity: Number(r.quantity), unit: r.unit,
    bought_count: r.bought_count, last_bought_at: r.last_bought_at,
  })));
}

export async function handleGetCategories(req: Request, user: SessionUser): Promise<Response> {
  const params: any[] = [];
  let sql = 'SELECT * FROM categories WHERE household_id IS NULL';
  if (user.household_id) { sql += ' OR household_id = ?'; params.push(user.household_id); }
  sql += ' ORDER BY sort_order';

  const [rows] = await query(sql, params);
  return Response.json(rows.map((r) => ({ id: r.id, name: r.name, emoji: r.emoji, sort_order: r.sort_order })));
}

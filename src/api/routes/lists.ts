import pool, { withTransaction } from '../db/connection';
import { parseBody, createListSchema, updateListSchema, reorderSchema } from '../middleware/validate';
import { sanitiseStrings } from '../middleware/sanitise';
import type { SessionUser } from '../middleware/auth';
import type { RowDataPacket } from 'mysql2';
import { broadcast } from './ws';

const exec = (sql: string, params: any[] = []) => pool.execute(sql, params);
const query = (sql: string, params: any[] = []) => pool.execute<RowDataPacket[]>(sql, params);

export async function handleGetLists(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id) return Response.json([]);

  const [lists] = await query(
    `SELECT l.*,
       (SELECT COUNT(*) FROM items i WHERE i.list_id = l.id) as total_items,
       (SELECT COUNT(*) FROM items i WHERE i.list_id = l.id AND i.is_checked = 1) as checked_items
     FROM lists l
     WHERE l.household_id = ? AND l.is_archived = 0
     ORDER BY l.sort_order, l.updated_at DESC`,
    [user.household_id]
  );

  const result = await Promise.all(
    lists.map(async (list) => {
      const [members] = await query(
        'SELECT u.id, u.username FROM household_members hm JOIN users u ON u.id = hm.user_id WHERE hm.household_id = ?',
        [user.household_id]
      );
      const [stores] = await query(
        'SELECT s.id, s.name FROM list_stores ls JOIN stores s ON s.id = ls.store_id WHERE ls.list_id = ?',
        [list.id]
      );
      return {
        id: list.id,
        name: list.name,
        emoji: list.emoji,
        store: list.store,
        stores: stores.map((s) => ({ id: s.id, name: s.name })),
        total_items: list.total_items,
        checked_items: list.checked_items,
        created_at: list.created_at,
        updated_at: list.updated_at,
        members: members.map((m) => ({ id: m.id, username: m.username })),
      };
    })
  );

  return Response.json(result);
}

export async function handleGetArchivedLists(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id) return Response.json([]);

  const [lists] = await query(
    `SELECT l.*,
       (SELECT COUNT(*) FROM items i WHERE i.list_id = l.id) as total_items,
       (SELECT COUNT(*) FROM items i WHERE i.list_id = l.id AND i.is_checked = 1) as checked_items
     FROM lists l
     WHERE l.household_id = ? AND l.is_archived = 1
     ORDER BY COALESCE(l.archived_at, l.updated_at) DESC`,
    [user.household_id]
  );

  return Response.json(lists.map((l) => ({
    id: l.id,
    name: l.name,
    emoji: l.emoji,
    total_items: l.total_items,
    checked_items: l.checked_items,
    archived_at: l.archived_at || l.updated_at,
  })));
}

export async function handleCreateList(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id) {
    return Response.json({ error: 'Join a household first' }, { status: 400 });
  }

  const parsed = await parseBody(req, createListSchema);
  if ('error' in parsed) return parsed.error;

  const data = sanitiseStrings(parsed.data) as typeof parsed.data;
  const id = crypto.randomUUID();

  // New lists go above every existing one, whether or not the household has
  // reordered its lists yet.
  const [[{ min_sort }]] = await query(
    'SELECT COALESCE(MIN(sort_order), 0) AS min_sort FROM lists WHERE household_id = ?',
    [user.household_id]
  );

  await exec(
    'INSERT INTO lists (id, household_id, created_by, name, emoji, store, share_mode, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [id, user.household_id, user.id, data.name, data.emoji, data.store ?? null, data.share_mode, Number(min_sort) - 1]
  );

  // Link stores (many-to-many)
  if (data.store_ids?.length) {
    for (const storeId of data.store_ids) {
      await exec('INSERT INTO list_stores (list_id, store_id) VALUES (?, ?)', [id, storeId]);
    }
  }

  if (data.share_mode === 'selected' && data.member_ids?.length) {
    for (const memberId of data.member_ids) {
      await exec('INSERT INTO list_members (list_id, user_id) VALUES (?, ?)', [id, memberId]);
    }
  }

  broadcast(user.household_id, { type: 'LIST_UPDATED', payload: { id, name: data.name } });

  return Response.json({ id, name: data.name, emoji: data.emoji }, { status: 201 });
}

export async function handleUpdateList(req: Request, user: SessionUser, listId: string): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  // Verify list belongs to household
  const [existing] = await query(
    'SELECT * FROM lists WHERE id = ? AND household_id = ?',
    [listId, user.household_id]
  );
  if (existing.length === 0) return Response.json({ error: 'Not found' }, { status: 404 });

  const parsed = await parseBody(req, updateListSchema);
  if ('error' in parsed) return parsed.error;

  const data = sanitiseStrings(parsed.data) as typeof parsed.data;
  const updates: string[] = [];
  const values: any[] = [];

  if (data.name !== undefined) { updates.push('name = ?'); values.push(data.name); }
  if (data.emoji !== undefined) { updates.push('emoji = ?'); values.push(data.emoji); }
  if (data.store !== undefined) { updates.push('store = ?'); values.push(data.store); }
  if (data.is_archived !== undefined) { updates.push('is_archived = ?'); values.push(data.is_archived ? 1 : 0); }

  if (updates.length > 0) {
    values.push(listId, user.household_id);
    await exec(
      `UPDATE lists SET ${updates.join(', ')} WHERE id = ? AND household_id = ?`,
      values
    );
  }

  // Update store associations if provided
  if (data.store_ids !== undefined) {
    await exec('DELETE FROM list_stores WHERE list_id = ?', [listId]);
    for (const storeId of data.store_ids) {
      await exec('INSERT INTO list_stores (list_id, store_id) VALUES (?, ?)', [listId, storeId]);
    }
  }

  if (updates.length === 0 && data.store_ids === undefined) {
    return Response.json({ error: 'No fields to update' }, { status: 400 });
  }

  broadcast(user.household_id, { type: 'LIST_UPDATED', payload: { id: listId, ...data } });

  return Response.json({ ok: true });
}

/**
 * PUT /api/lists/order — persist a drag-and-drop reorder of the active lists.
 * Ids outside the household are ignored rather than rejected, so a list
 * deleted by someone else mid-drag doesn't fail the whole reorder.
 */
export async function handleReorderLists(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  const parsed = await parseBody(req, reorderSchema);
  if ('error' in parsed) return parsed.error;

  const householdId = user.household_id;
  await withTransaction(async (conn) => {
    for (const [index, listId] of parsed.data.ids.entries()) {
      await conn.execute(
        'UPDATE lists SET sort_order = ?, updated_at = updated_at WHERE id = ? AND household_id = ?',
        [index, listId, householdId]
      );
    }
  });

  broadcast(householdId, { type: 'LIST_UPDATED', payload: { reordered: true } });
  return Response.json({ ok: true });
}

export async function handleDeleteList(req: Request, user: SessionUser, listId: string): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  const [rows] = await query(
    'SELECT id FROM lists WHERE id = ? AND household_id = ?',
    [listId, user.household_id]
  );
  if (rows.length === 0) return Response.json({ error: 'Not found' }, { status: 404 });

  await exec('DELETE FROM lists WHERE id = ? AND household_id = ?', [listId, user.household_id]);

  broadcast(user.household_id, { type: 'LIST_DELETED', payload: { id: listId } });
  return Response.json({ ok: true });
}

/**
 * POST /api/lists/:id/archive — archive a list (static mode)
 */
export async function handleArchiveList(req: Request, user: SessionUser, listId: string): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  const [rows] = await query('SELECT id FROM lists WHERE id = ? AND household_id = ?', [listId, user.household_id]);
  if (rows.length === 0) return Response.json({ error: 'Not found' }, { status: 404 });

  await exec(
    'UPDATE lists SET is_archived = 1, archived_at = NOW() WHERE id = ?',
    [listId]
  );

  broadcast(user.household_id, { type: 'LIST_UPDATED', payload: { id: listId, archived: true } });
  return Response.json({ ok: true });
}

/**
 * POST /api/lists/:id/clear — uncheck all items (rotating mode)
 */
export async function handleClearList(req: Request, user: SessionUser, listId: string): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  const [rows] = await query('SELECT id FROM lists WHERE id = ? AND household_id = ?', [listId, user.household_id]);
  if (rows.length === 0) return Response.json({ error: 'Not found' }, { status: 404 });

  await exec(
    'UPDATE items SET is_checked = 0, checked_by = NULL, checked_at = NULL WHERE list_id = ?',
    [listId]
  );

  broadcast(user.household_id, { type: 'LIST_UPDATED', payload: { id: listId, cleared: true } });
  return Response.json({ ok: true });
}

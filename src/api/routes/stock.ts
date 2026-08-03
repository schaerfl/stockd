import pool from '../db/connection';
import { sanitiseStrings } from '../middleware/sanitise';
import type { SessionUser } from '../middleware/auth';
import type { RowDataPacket } from 'mysql2';

const query = (sql: string, params: any[] = []) => pool.execute<RowDataPacket[]>(sql, params);
const exec = (sql: string, params: any[] = []) => pool.execute(sql, params);

/**
 * GET /api/stock — get all stock items for the household
 */
export async function handleGetStock(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id) return Response.json([], { status: 200 });

  const [rows] = await query(
    `SELECT s.*, c.name as category_name, c.emoji as category_emoji, c.sort_order as category_sort
     FROM stock s
     LEFT JOIN categories c ON c.id = s.category_id
     WHERE s.household_id = ?
     ORDER BY c.sort_order, s.name`,
    [user.household_id]
  );

  return Response.json(rows.map((r) => ({
    id: r.id,
    name: r.name,
    quantity: Number(r.quantity),
    // NULL when the household hasn't set a "full" level for this item.
    target_quantity: r.target_quantity === null ? null : Number(r.target_quantity),
    unit: r.unit,
    category_id: r.category_id,
    category_name: r.category_name,
    category_emoji: r.category_emoji,
    updated_at: r.updated_at,
  })));
}

/**
 * PATCH /api/stock/:id — update a stock item's quantity
 */
export async function handleUpdateStock(req: Request, user: SessionUser, stockId: string): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  const [rows] = await query('SELECT * FROM stock WHERE id = ? AND household_id = ?', [stockId, user.household_id]);
  if (rows.length === 0) return Response.json({ error: 'Not found' }, { status: 404 });

  const body = await req.json().catch(() => ({}));
  const updates: string[] = [];
  const values: any[] = [];

  if (body.quantity !== undefined) { updates.push('quantity = ?'); values.push(Math.max(0, Number(body.quantity))); }
  // null clears the target and returns the item to the low/ok indicator.
  if (body.target_quantity !== undefined) {
    updates.push('target_quantity = ?');
    values.push(body.target_quantity === null ? null : Math.max(0, Number(body.target_quantity)));
  }
  if (body.unit !== undefined) { updates.push('unit = ?'); values.push(body.unit); }
  if (body.category_id !== undefined) { updates.push('category_id = ?'); values.push(body.category_id); }

  if (updates.length === 0) return Response.json({ error: 'No fields to update' }, { status: 400 });

  values.push(stockId);
  await exec(`UPDATE stock SET ${updates.join(', ')} WHERE id = ?`, values);

  return Response.json({ ok: true });
}

/**
 * DELETE /api/stock/:id — remove a stock item
 */
export async function handleDeleteStock(req: Request, user: SessionUser, stockId: string): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  await exec('DELETE FROM stock WHERE id = ? AND household_id = ?', [stockId, user.household_id]);
  return Response.json({ ok: true });
}

/**
 * POST /api/stock — manually add a stock item
 */
export async function handleAddStock(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Join a household first' }, { status: 400 });

  const body = sanitiseStrings(await req.json().catch(() => ({}))) as any;
  if (!body.name || typeof body.name !== 'string' || body.name.trim().length === 0) {
    return Response.json({ error: 'Name is required' }, { status: 400 });
  }

  const id = crypto.randomUUID();
  const name = body.name.trim();
  const quantity = Math.max(0, Number(body.quantity) || 1);
  const unit = body.unit || null;
  const categoryId = body.category_id || null;

  // Use upsert: if same name already exists, add to quantity
  await exec(
    `INSERT INTO stock (id, household_id, name, quantity, unit, category_id)
     VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE quantity = quantity + VALUES(quantity), unit = COALESCE(VALUES(unit), unit), category_id = COALESCE(VALUES(category_id), category_id)`,
    [id, user.household_id, name, quantity, unit, categoryId]
  );

  return Response.json({ id, name, quantity }, { status: 201 });
}

/**
 * Upsert stock when an item is checked off a list.
 * Called internally from the items handler.
 * Adds the item's quantity to the existing stock entry (or creates one).
 */
export async function upsertStock(
  householdId: string,
  name: string,
  quantity: number,
  unit: string | null,
  categoryId: string | null
): Promise<void> {
  await exec(
    `INSERT INTO stock (id, household_id, name, quantity, unit, category_id)
     VALUES (UUID(), ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE quantity = quantity + VALUES(quantity), unit = COALESCE(VALUES(unit), unit), category_id = COALESCE(VALUES(category_id), category_id)`,
    [householdId, name.trim(), quantity, unit, categoryId]
  );
}

/**
 * Subtract stock when an item is unchecked on a list.
 * Called internally from the items handler.
 * Reduces quantity but never below 0.
 */
export async function subtractStock(
  householdId: string,
  name: string,
  quantity: number
): Promise<void> {
  await exec(
    `UPDATE stock SET quantity = GREATEST(0, quantity - ?) WHERE household_id = ? AND name = ?`,
    [quantity, householdId, name.trim()]
  );
}

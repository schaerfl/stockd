import pool from '../db/connection';
import type { RowDataPacket } from 'mysql2';

/** The subset of `ids` that are stores of this household. */
export async function ownedStoreIds(householdId: string, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT id FROM stores WHERE household_id = ? AND id IN (?)', [householdId, ids]);
  const owned = new Set(rows.map((r) => r.id as string));
  return ids.filter((id) => owned.has(id));
}

/** True if the category belongs to this household (or is a global default, household_id IS NULL). */
export async function isOwnedCategory(householdId: string, id: string): Promise<boolean> {
  const [rows] = await pool.execute<RowDataPacket[]>(
    'SELECT 1 FROM categories WHERE id = ? AND (household_id = ? OR household_id IS NULL)', [id, householdId]);
  return rows.length > 0;
}

/** True if the store belongs to this household. */
export async function isOwnedStore(householdId: string, id: string): Promise<boolean> {
  const [rows] = await pool.execute<RowDataPacket[]>(
    'SELECT 1 FROM stores WHERE id = ? AND household_id = ?', [id, householdId]);
  return rows.length > 0;
}

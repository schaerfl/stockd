import pool from '../db/connection';
import { parseBody, createStoreSchema } from '../middleware/validate';
import { sanitiseStrings } from '../middleware/sanitise';
import type { SessionUser } from '../middleware/auth';
import type { RowDataPacket } from 'mysql2';
import { broadcast } from './ws';
import { redisCachedJson, redisInvalidateQueryCache } from '../lib/redis';

const exec = (sql: string, params: any[] = []) => pool.execute(sql, params);
const query = (sql: string, params: any[] = []) => pool.execute<RowDataPacket[]>(sql, params);

export async function handleGetStores(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id) return Response.json([]);

  return redisCachedJson(`cache:${user.household_id}:stores`, async () => {
    const [rows] = await query(
      'SELECT id, name, created_at FROM stores WHERE household_id = ? ORDER BY name',
      [user.household_id]
    );
    return rows;
  });
}

export async function handleCreateStore(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id) {
    return Response.json({ error: 'Join a household first' }, { status: 400 });
  }

  const parsed = await parseBody(req, createStoreSchema);
  if ('error' in parsed) return parsed.error;

  const data = sanitiseStrings(parsed.data) as typeof parsed.data;

  // Check for duplicate name
  const [existing] = await query(
    'SELECT id FROM stores WHERE household_id = ? AND name = ?',
    [user.household_id, data.name]
  );
  if (existing.length > 0) {
    return Response.json({ id: existing[0].id, name: data.name });
  }

  const id = crypto.randomUUID();
  await exec(
    'INSERT INTO stores (id, household_id, name) VALUES (?, ?, ?)',
    [id, user.household_id, data.name]
  );

  await redisInvalidateQueryCache(user.household_id);
  broadcast(user.household_id, { type: 'STORES_UPDATED', payload: {} });
  return Response.json({ id, name: data.name }, { status: 201 });
}

export async function handleDeleteStore(req: Request, user: SessionUser, storeId: string): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  await exec(
    'DELETE FROM stores WHERE id = ? AND household_id = ?',
    [storeId, user.household_id]
  );

  await redisInvalidateQueryCache(user.household_id);
  broadcast(user.household_id, { type: 'STORES_UPDATED', payload: {} });
  return Response.json({ ok: true });
}

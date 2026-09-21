import mysql from 'mysql2/promise';
import type { RowDataPacket } from 'mysql2';

const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 3306),
  database: process.env.DB_NAME || 'stockd',
  user: process.env.DB_USER || 'stockd_app',
  password: process.env.DB_PASSWORD || '',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  charset: 'utf8mb4',
  timezone: '+00:00',
});

export default pool;

/** Write (or any) statement; returns the raw [rows, fields] tuple. */
export const exec = (sql: string, params: any[] = []) => pool.execute(sql, params);
/** SELECT helper typed for row packets. */
export const query = (sql: string, params: any[] = []) => pool.execute<RowDataPacket[]>(sql, params);

/**
 * Runs `fn` inside a transaction on a single pooled connection, committing on
 * return and rolling back on throw. Anything writing more than one table must
 * use this: the pool hands out a different connection per `pool.execute`, so
 * sequential writes are independently committed and a failure halfway through
 * leaves the rows that already landed.
 */
export async function withTransaction<T>(fn: (conn: mysql.PoolConnection) => Promise<T>): Promise<T> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

export async function checkConnection(): Promise<boolean> {
  try {
    const conn = await pool.getConnection();
    conn.release();
    return true;
  } catch {
    return false;
  }
}

// Direct MySQL access for the parity suite (Bun.SQL, no npm driver).
//
// Allowed uses (see tests/parity/README.md, "Database access"):
//   - asserting persisted state (any table, read-only);
//   - setup the API cannot do: backdating timestamps (sessions.expires_at,
//     sessions.last_seen_at, password_resets.expires_at, login_log.attempted_at)
//     or flipping flags (users.is_locked).
// Never create or delete rows the API owns, and never touch schema_migrations.

import { SQL } from 'bun';
import { parity } from './env';

let client: SQL | undefined;

/**
 * Shared connection pool to the parity database. Lazily created on first use.
 * Tagged-template queries are parameterised:
 *   const rows = await db()`SELECT id FROM users WHERE email = ${email}`;
 */
export function db(): SQL {
  if (!client) {
    client = new SQL({
      adapter: 'mysql',
      hostname: parity.db.hostname,
      port: parity.db.port,
      database: parity.db.database,
      username: parity.db.username,
      password: parity.db.password,
      max: 4,
    });
  }
  return client;
}

/** First row of a query, or undefined. */
export async function one<T = Record<string, any>>(rows: Promise<unknown[]>): Promise<T | undefined> {
  const r = (await rows) as T[];
  return r[0];
}

/** Close the pool (optional; the test process exits anyway). */
export async function closeDb(): Promise<void> {
  if (client) {
    const c = client;
    client = undefined;
    await c.close();
  }
}

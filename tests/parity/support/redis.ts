// Raw Redis access for tests that inspect the backend's Redis state (session
// cache, DDoS counters, WS per-IP counters). Redis mode only: parity.redisUrl
// is undefined with --no-redis and --demo, and redis() throws there, so guard
// such tests with `{ modes: ['redis'] }`.
//
// Read-only by convention, like the DB helper: assert keys/TTLs, do not
// create or delete the backend's keys unless the area contract says why.

import { parity } from './env';

let client: Bun.RedisClient | undefined;

/** Shared Bun.RedisClient on parity.redisUrl, created on first use. */
export function redis(): Bun.RedisClient {
  if (!parity.redisUrl) {
    throw new Error(`redis(): no Redis in mode '${parity.mode}' (use { modes: ['redis'] })`);
  }
  client ??= new Bun.RedisClient(parity.redisUrl);
  return client;
}

/** Close the client (optional; the test process exits anyway). */
export function closeRedis(): void {
  if (client) {
    client.close();
    client = undefined;
  }
}

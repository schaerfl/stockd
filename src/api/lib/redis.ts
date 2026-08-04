// Redis integration — optional cache/coordination layer alongside MySQL.
//
// Redis NEVER owns data (MySQL stays the source of truth) and is NEVER
// required: without REDIS_URL every helper here is a no-op / returns null and
// callers run exactly the code paths they did before Redis existed. The same
// happens when Redis is unreachable — every call fails soft, logs once per
// process (never per request) and degrades to the pre-Redis behavior.
//
// See plan/REDIS_INTEGRATION.md §5 for the failure-semantics contract.

import { DEMO_MODE } from '../demo';

let client: Bun.RedisClient | null = null;
let initAttempted = false;
let failureLogged = false;

function logFailure(context: string, err: unknown): void {
  if (failureLogged) return;
  failureLogged = true;
  console.warn(
    `[redis] ${context} failed — Redis features degrade to pre-Redis behavior. Further failures this process are not logged.`,
    err
  );
}

/**
 * Lazy singleton client. Returns null when Redis is disabled (no REDIS_URL or
 * DEMO_MODE) or when the client could not be constructed. Connection errors
 * after construction surface as rejected promises on individual commands and
 * are handled by the safe helpers below — Bun auto-reconnects, so a Redis
 * that comes back is picked up again without a restart.
 */
export function getRedis(): Bun.RedisClient | null {
  // Demo mode is database-free by design; it must never touch Redis either.
  if (DEMO_MODE) return null;
  const url = process.env.REDIS_URL;
  if (!url) return null;

  if (!client && !initAttempted) {
    initAttempted = true;
    try {
      client = new Bun.RedisClient(url);
      client.onconnect = () => console.log('[redis] Connected');
      client.onclose = (err) => logFailure('Connection', err);
    } catch (err) {
      logFailure('Client init', err);
      client = null;
    }
  }
  return client;
}

// ---- Safe helpers: every Redis call in the app goes through these ----

export async function redisGet(key: string): Promise<string | null> {
  const redis = getRedis();
  if (!redis) return null;
  try {
    return await redis.get(key);
  } catch (err) {
    logFailure(`GET ${key}`, err);
    return null;
  }
}

export async function redisSetEx(key: string, ttlSecs: number, value: string): Promise<void> {
  const redis = getRedis();
  if (!redis) return;
  try {
    await redis.set(key, value, 'EX', ttlSecs);
  } catch (err) {
    logFailure(`SET ${key}`, err);
  }
}

/**
 * SET key value EX ttlSecs NX — returns true when the key was (re)set,
 * false when it already existed, and null when Redis is off or errored.
 * Callers throttling a write should treat null as "not throttled" (fail-open,
 * i.e. pre-Redis behavior).
 */
export async function redisSetNXEx(key: string, ttlSecs: number, value: string): Promise<boolean | null> {
  const redis = getRedis();
  if (!redis) return null;
  try {
    const result = await redis.set(key, value, 'EX', String(ttlSecs), 'NX');
    return result === 'OK';
  } catch (err) {
    logFailure(`SET NX ${key}`, err);
    return null;
  }
}

export async function redisDel(...keys: string[]): Promise<void> {
  const redis = getRedis();
  if (!redis || keys.length === 0) return;
  try {
    await redis.del(...keys);
  } catch (err) {
    logFailure(`DEL ${keys[0]}…`, err);
  }
}

/**
 * Increment a counter. Returns the new value, or null when Redis is
 * unavailable (caller falls back to in-memory counting).
 */
export async function redisIncr(key: string): Promise<number | null> {
  const redis = getRedis();
  if (!redis) return null;
  try {
    return await redis.incr(key);
  } catch (err) {
    logFailure(`INCR ${key}`, err);
    return null;
  }
}

export async function redisDecr(key: string): Promise<number | null> {
  const redis = getRedis();
  if (!redis) return null;
  try {
    return await redis.decr(key);
  } catch (err) {
    logFailure(`DECR ${key}`, err);
    return null;
  }
}

export async function redisExpire(key: string, ttlSecs: number): Promise<void> {
  const redis = getRedis();
  if (!redis) return;
  try {
    await redis.expire(key, ttlSecs);
  } catch (err) {
    logFailure(`EXPIRE ${key}`, err);
  }
}

export async function redisTtl(key: string): Promise<number | null> {
  const redis = getRedis();
  if (!redis) return null;
  try {
    return await redis.ttl(key);
  } catch (err) {
    logFailure(`TTL ${key}`, err);
    return null;
  }
}

export async function redisPublish(channel: string, message: string): Promise<void> {
  const redis = getRedis();
  if (!redis) return;
  try {
    await redis.publish(channel, message);
  } catch (err) {
    logFailure(`PUBLISH ${channel}`, err);
  }
}

/**
 * Cursor-based SCAN (MATCH pattern, COUNT 100) that deletes every matching
 * key. No-op without Redis.
 */
export async function redisScanDel(matchPattern: string): Promise<void> {
  const redis = getRedis();
  if (!redis) return;
  try {
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', matchPattern, 'COUNT', 100);
      cursor = next;
      if (keys.length > 0) await redis.del(...keys);
    } while (cursor !== '0');
  } catch (err) {
    logFailure(`SCAN/DEL ${matchPattern}`, err);
  }
}

/**
 * Cursor-based SCAN that returns all keys matching the pattern. Returns an
 * empty array without Redis or on failure.
 */
export async function redisScanKeys(matchPattern: string): Promise<string[]> {
  const redis = getRedis();
  if (!redis) return [];
  const all: string[] = [];
  try {
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', matchPattern, 'COUNT', 100);
      cursor = next;
      all.push(...keys);
    } while (cursor !== '0');
  } catch (err) {
    logFailure(`SCAN ${matchPattern}`, err);
  }
  return all;
}

// ---- Phase 5 query cache (plan/REDIS_INTEGRATION.md §5) ----

export const QUERY_CACHE_TTL = 60;

/**
 * Read-through JSON cache for hot GET handlers. On a hit the cached body is
 * served; on a miss `produce` runs, its result is cached for QUERY_CACHE_TTL
 * and returned. Without Redis this is a transparent pass-through — the
 * response is byte-identical to Response.json(produce()).
 */
export async function redisCachedJson(cacheKey: string, produce: () => Promise<unknown>): Promise<Response> {
  const cached = await redisGet(cacheKey);
  if (cached !== null) {
    return new Response(cached, { headers: { 'Content-Type': 'application/json' } });
  }
  const body = JSON.stringify(await produce());
  await redisSetEx(cacheKey, QUERY_CACHE_TTL, body);
  return new Response(body, { headers: { 'Content-Type': 'application/json' } });
}

/** Drop every cached query result of a household. Call at mutation sites. */
export async function redisInvalidateQueryCache(householdId: string): Promise<void> {
  await redisScanDel(`cache:${householdId}:*`);
}

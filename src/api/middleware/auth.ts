import pool from '../db/connection';
import { redisGet, redisSetEx, redisSetNXEx, redisDel, redisScanKeys } from '../lib/redis';
import type { RowDataPacket } from 'mysql2';

export interface SessionUser {
  id: string;
  username: string;
  email: string;
  totp_enabled: boolean;
  household_id: string | null;
  household_role: string | null;
}

function parseCookies(header: string): Record<string, string> {
  const cookies: Record<string, string> = {};
  header.split(';').forEach((pair) => {
    const [key, ...val] = pair.split('=');
    if (key) cookies[key.trim()] = val.join('=').trim();
  });
  return cookies;
}

// Session cache (Redis, optional): sess:<id> holds the SessionUser JSON for
// SESSION_CACHE_TTL seconds; seen:<id> throttles the last_seen_at MySQL write
// to at most one per SEEN_THROTTLE_TTL seconds per session. Without Redis the
// code below runs exactly the pre-Redis path (MySQL read + write per request).
const SESSION_CACHE_TTL = 300;
const SEEN_THROTTLE_TTL = 900;

// Only issue the MySQL UPDATE when the throttle key was (re)set — or always
// when Redis is off/unreachable (fail-open = pre-Redis behavior).
async function touchLastSeen(sessionId: string): Promise<void> {
  const throttled = await redisSetNXEx(`seen:${sessionId}`, SEEN_THROTTLE_TTL, '1');
  if (throttled !== false) {
    await pool.execute('UPDATE sessions SET last_seen_at = NOW() WHERE id = ?', [sessionId]);
  }
}

/** Drop the cached session entry (and its throttle key) for one session. */
export async function invalidateSessionCache(sessionId: string): Promise<void> {
  await redisDel(`sess:${sessionId}`, `seen:${sessionId}`);
}

/** Drop cached session entries for every cached session of a user. */
export async function invalidateUserSessionCache(userId: string): Promise<void> {
  const keys = await redisScanKeys('sess:*');
  for (const key of keys) {
    const raw = await redisGet(key);
    if (!raw) continue;
    try {
      const cached = JSON.parse(raw) as SessionUser;
      if (cached.id === userId) {
        await redisDel(key, `seen:${key.slice('sess:'.length)}`);
      }
    } catch {
      // Unparseable entry — leave it to its TTL.
    }
  }
}

export async function getSessionUser(req: Request): Promise<SessionUser | null> {
  const cookieHeader = req.headers.get('cookie');
  if (!cookieHeader) return null;

  const cookies = parseCookies(cookieHeader);
  const sessionId = cookies['session'];
  if (!sessionId) return null;

  // Read-through cache hit: skip the MySQL lookup entirely. Cached entries
  // live at most SESSION_CACHE_TTL seconds, so role/lock changes propagate
  // within that window even if an invalidation is ever missed.
  const cached = await redisGet(`sess:${sessionId}`);
  if (cached) {
    try {
      const user = JSON.parse(cached) as SessionUser;
      await touchLastSeen(sessionId);
      return user;
    } catch {
      // Corrupt cache entry — fall through to MySQL.
    }
  }

  const inactivityDays = Number(process.env.SESSION_INACTIVITY_DAYS ?? 7);

  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT s.id as session_id, s.is_pending_2fa, u.id, u.username, u.email, u.totp_enabled, u.is_locked,
            hm.household_id, hm.role as household_role
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     LEFT JOIN household_members hm ON hm.user_id = u.id
     WHERE s.id = ?
       AND s.expires_at > NOW()
       AND s.last_seen_at > DATE_SUB(NOW(), INTERVAL ? DAY)
       AND s.is_pending_2fa = 0`,
    [sessionId, inactivityDays]
  );

  if (rows.length === 0) return null;

  const row = rows[0];
  if (row.is_locked) return null;

  // Update last_seen_at (throttled via Redis when available)
  await touchLastSeen(sessionId);

  const user: SessionUser = {
    id: row.id,
    username: row.username,
    email: row.email,
    totp_enabled: row.totp_enabled === 1,
    household_id: row.household_id ?? null,
    household_role: row.household_role ?? null,
  };

  await redisSetEx(`sess:${sessionId}`, SESSION_CACHE_TTL, JSON.stringify(user));

  return user;
}

export function requireAuth(user: SessionUser | null): Response | null {
  if (!user) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }
  return null;
}

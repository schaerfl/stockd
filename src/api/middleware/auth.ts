import pool from '../db/connection';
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

export async function getSessionUser(req: Request): Promise<SessionUser | null> {
  const cookieHeader = req.headers.get('cookie');
  if (!cookieHeader) return null;

  const cookies = parseCookies(cookieHeader);
  const sessionId = cookies['session'];
  if (!sessionId) return null;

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

  // Update last_seen_at
  await pool.execute('UPDATE sessions SET last_seen_at = NOW() WHERE id = ?', [sessionId]);

  return {
    id: row.id,
    username: row.username,
    email: row.email,
    totp_enabled: row.totp_enabled === 1,
    household_id: row.household_id ?? null,
    household_role: row.household_role ?? null,
  };
}

export function requireAuth(user: SessionUser | null): Response | null {
  if (!user) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }
  return null;
}

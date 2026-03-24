import pool from '../db/connection';
import type { RowDataPacket } from 'mysql2';

const LOGIN_MAX_15MIN = Number(process.env.LOGIN_MAX_PER_15MIN ?? 5);
const LOGIN_MAX_HOUR = Number(process.env.LOGIN_MAX_PER_HOUR ?? 10);
const LOGIN_MAX_DAY = Number(process.env.LOGIN_MAX_PER_DAY ?? 20);
const LOGIN_IP_MAX_15MIN = Number(process.env.LOGIN_IP_MAX_PER_15MIN ?? 20);

interface LockoutResult {
  locked: boolean;
  retryAfter?: number;
  reason?: string;
}

export async function checkLoginLockout(userId: string | null, ip: string): Promise<LockoutResult> {
  // Per-IP check first
  const [ipRows] = await pool.execute<RowDataPacket[]>(
    'SELECT COUNT(*) as n FROM login_log WHERE ip_address = ? AND succeeded = 0 AND attempted_at > DATE_SUB(NOW(), INTERVAL 15 MINUTE)',
    [ip]
  );
  if (ipRows[0].n >= LOGIN_IP_MAX_15MIN) {
    return { locked: true, retryAfter: 1800, reason: 'ip_blocked' };
  }

  if (!userId) return { locked: false };

  const [m15, h1, h24] = await Promise.all([
    pool.execute<RowDataPacket[]>(
      'SELECT COUNT(*) as n FROM login_log WHERE user_id = ? AND succeeded = 0 AND attempted_at > DATE_SUB(NOW(), INTERVAL 15 MINUTE)',
      [userId]
    ),
    pool.execute<RowDataPacket[]>(
      'SELECT COUNT(*) as n FROM login_log WHERE user_id = ? AND succeeded = 0 AND attempted_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)',
      [userId]
    ),
    pool.execute<RowDataPacket[]>(
      'SELECT COUNT(*) as n FROM login_log WHERE user_id = ? AND succeeded = 0 AND attempted_at > DATE_SUB(NOW(), INTERVAL 24 HOUR)',
      [userId]
    ),
  ]);

  if ((h24[0] as RowDataPacket[])[0].n >= LOGIN_MAX_DAY) return { locked: true, retryAfter: 86400, reason: 'suspended' };
  if ((h1[0] as RowDataPacket[])[0].n >= LOGIN_MAX_HOUR) return { locked: true, retryAfter: 3600, reason: 'too_many_attempts' };
  if ((m15[0] as RowDataPacket[])[0].n >= LOGIN_MAX_15MIN) return { locked: true, retryAfter: 900, reason: 'too_many_attempts' };

  return { locked: false };
}

export async function logLoginAttempt(
  userId: string | null,
  ip: string,
  succeeded: boolean,
  failureReason: string | null,
  userAgent: string | null
) {
  await pool.execute(
    'INSERT INTO login_log (user_id, ip_address, succeeded, failure_reason, user_agent) VALUES (?, ?, ?, ?, ?)',
    [userId, ip, succeeded ? 1 : 0, failureReason, userAgent?.substring(0, 512) ?? null]
  );
}

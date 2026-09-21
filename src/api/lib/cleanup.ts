import pool from '../db/connection';

const CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

async function cleanup(): Promise<void> {
  // Each purge is independent: one failing must not skip the others.
  try {
    await pool.execute('DELETE FROM sessions WHERE expires_at < NOW()');
  } catch (err) {
    console.error('[cleanup] sessions:', err);
  }
  try {
    await pool.execute('DELETE FROM password_resets WHERE expires_at < NOW()');
  } catch (err) {
    console.error('[cleanup] password_resets:', err);
  }
  try {
    await pool.execute('DELETE FROM login_log WHERE attempted_at < DATE_SUB(NOW(), INTERVAL 30 DAY)');
  } catch (err) {
    console.error('[cleanup] login_log:', err);
  }
}

/** Purges expired sessions and reset tokens and old login-log rows, daily. */
export function startCleanupJob(): void {
  void cleanup();
  setInterval(() => void cleanup(), CLEANUP_INTERVAL_MS);
}

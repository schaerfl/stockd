import { hash, verify } from '@node-rs/argon2';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { mkdirSync } from 'fs';
import pool from '../db/connection';
import { parseBody, registerSchema, loginSchema, deleteAccountSchema, updateProfileSchema, changePasswordSchema, totpVerifySchema, totpChallengeSchema, totpDisableSchema, forgotPasswordSchema, resetPasswordSchema } from '../middleware/validate';
import { sendPasswordResetEmail } from '../lib/email';
import { sanitiseStrings } from '../middleware/sanitise';
import { checkLoginLockout, logLoginAttempt } from '../middleware/rateLimit';
import { getClientIP } from '../middleware/ddos';
import { getSessionUser, invalidateSessionCache, invalidateUserSessionCache, type SessionUser } from '../middleware/auth';
import type { RowDataPacket } from 'mysql2';

const ARGON2_OPTIONS = { memoryCost: 65536, timeCost: 3, parallelism: 1 };
const SESSION_MAX_AGE_DAYS = Number(process.env.SESSION_MAX_AGE_DAYS ?? 30);

function userDTO(user: RowDataPacket) {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    avatar_url: user.avatar_path ? `/api/avatars/${user.id}` : null,
    totp_enabled: user.totp_enabled === 1,
    created_at: user.created_at,
  };
}

// `Secure` makes browsers refuse to store the cookie over plain HTTP, which
// breaks dev when the Vite frontend (http://localhost:5173) proxies to the
// API. Only set Secure in production where the whole stack is HTTPS.
const COOKIE_SECURE = process.env.NODE_ENV === 'production';

function sessionCookie(sessionId: string, maxAgeDays: number): string {
  const secure = COOKIE_SECURE ? ' Secure;' : '';
  return `session=${sessionId}; HttpOnly; SameSite=Lax;${secure} Path=/; Max-Age=${maxAgeDays * 86400}`;
}

export async function handleRegister(req: Request): Promise<Response> {
  const parsed = await parseBody(req, registerSchema);
  if ('error' in parsed) return parsed.error;

  const data = sanitiseStrings(parsed.data) as typeof parsed.data;
  const email = data.email.toLowerCase();

  const [existing] = await pool.execute<RowDataPacket[]>(
    'SELECT id FROM users WHERE email = ?',
    [email]
  );
  if (existing.length > 0) {
    return Response.json({ error: 'Email already taken' }, { status: 409 });
  }

  const id = crypto.randomUUID();
  const passwordHash = await hash(data.password, ARGON2_OPTIONS);

  await pool.execute(
    'INSERT INTO users (id, username, email, password_hash) VALUES (?, ?, ?, ?)',
    [id, data.username, email, passwordHash]
  );

  const [rows] = await pool.execute<RowDataPacket[]>('SELECT * FROM users WHERE id = ?', [id]);
  return Response.json(userDTO(rows[0]), { status: 201 });
}

export async function handleLogin(req: Request): Promise<Response> {
  const parsed = await parseBody(req, loginSchema);
  if ('error' in parsed) return parsed.error;

  const ip = getClientIP(req);
  const ua = req.headers.get('user-agent');
  const email = (parsed.data.email as string).toLowerCase();

  const [users] = await pool.execute<RowDataPacket[]>(
    'SELECT * FROM users WHERE email = ?',
    [email]
  );

  const user = users[0] ?? null;
  const userId = user?.id ?? null;

  // Check lockout
  const lockout = await checkLoginLockout(userId, ip);
  if (lockout.locked) {
    await logLoginAttempt(userId, ip, false, lockout.reason!, ua);
    return Response.json({ error: 'Too many login attempts. Please try again later.' }, {
      status: 429,
      headers: { 'Retry-After': String(lockout.retryAfter) },
    });
  }

  if (!user) {
    // Constant-time: hash a dummy password to prevent timing-based user enumeration
    await hash('dummy-password-for-timing', ARGON2_OPTIONS);
    await logLoginAttempt(null, ip, false, 'not_found', ua);
    return Response.json({ error: 'Invalid credentials' }, { status: 401 });
  }

  if (user.is_locked) {
    await logLoginAttempt(userId, ip, false, 'account_locked', ua);
    return Response.json({ error: 'Invalid credentials' }, { status: 401 });
  }

  // Verify password
  const valid = await verify(user.password_hash, parsed.data.password);
  if (!valid) {
    await logLoginAttempt(userId, ip, false, 'wrong_password', ua);
    return Response.json({ error: 'Invalid credentials' }, { status: 401 });
  }

  // Create session
  const sessionId = crypto.randomUUID();
  const isPending2fa = user.totp_enabled === 1;
  const expiresMinutes = isPending2fa ? 5 : SESSION_MAX_AGE_DAYS * 24 * 60;

  await pool.execute(
    'INSERT INTO sessions (id, user_id, ip_address, user_agent, is_pending_2fa, expires_at) VALUES (?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ? MINUTE))',
    [sessionId, userId, ip, ua?.substring(0, 512), isPending2fa ? 1 : 0, expiresMinutes]
  );

  await logLoginAttempt(userId, ip, true, null, ua);

  if (isPending2fa) {
    return Response.json(
      { requires2fa: true, tempToken: sessionId },
      { status: 202 }
    );
  }

  return Response.json(userDTO(user), {
    headers: { 'Set-Cookie': sessionCookie(sessionId, SESSION_MAX_AGE_DAYS) },
  });
}

export async function handleLogout(req: Request): Promise<Response> {
  const cookieHeader = req.headers.get('cookie');
  if (cookieHeader) {
    const sessionId = cookieHeader
      .split(';')
      .find((c) => c.trim().startsWith('session='))
      ?.split('=')[1]
      ?.trim();
    if (sessionId) {
      await pool.execute('DELETE FROM sessions WHERE id = ?', [sessionId]);
      await invalidateSessionCache(sessionId);
    }
  }
  return Response.json({ ok: true }, {
    headers: { 'Set-Cookie': 'session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' },
  });
}

export async function handleMe(req: Request, user: SessionUser): Promise<Response> {
  const [rows] = await pool.execute<RowDataPacket[]>('SELECT * FROM users WHERE id = ?', [user.id]);
  if (rows.length === 0) return Response.json({ error: 'Not found' }, { status: 404 });

  const result = userDTO(rows[0]);
  return Response.json({
    ...result,
    household_id: user.household_id,
    household_role: user.household_role,
  });
}

/**
 * POST /api/auth/2fa/challenge
 * Accepts { tempToken, code } in body — NOT from cookie.
 * Plan §6.3: tempToken is the pending session ID returned from login.
 */
export async function handle2faChallenge(req: Request): Promise<Response> {
  const parsed = await parseBody(req, totpChallengeSchema);
  if ('error' in parsed) return parsed.error;

  const { tempToken, code } = parsed.data;

  // Get pending session by tempToken
  const [sessions] = await pool.execute<RowDataPacket[]>(
    'SELECT s.*, u.totp_secret FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.is_pending_2fa = 1 AND s.expires_at > NOW()',
    [tempToken]
  );

  if (sessions.length === 0) {
    return Response.json({ error: 'Invalid or expired 2FA session' }, { status: 401 });
  }

  const session = sessions[0];

  // Verify TOTP — use timing-safe comparison
  const { TOTP } = await import('otpauth');
  const decryptedSecret = decryptTotpSecret(session.totp_secret);
  const totp = new TOTP({ secret: decryptedSecret, issuer: process.env.TOTP_ISSUER ?? 'Stockd' });
  const delta = totp.validate({ token: code, window: 1 });

  if (delta === null) {
    // Failed 2FA codes count toward the same lockout as bad passwords.
    const ip = getClientIP(req);
    const ua = req.headers.get('user-agent');
    await logLoginAttempt(session.user_id, ip, false, '2fa_failed', ua);
    const lockout = await checkLoginLockout(session.user_id, ip);
    if (lockout.locked) {
      await pool.execute('DELETE FROM sessions WHERE id = ?', [tempToken]);
      return Response.json({ error: 'Too many login attempts. Please try again later.' }, {
        status: 429,
        headers: { 'Retry-After': String(lockout.retryAfter) },
      });
    }
    return Response.json({ error: 'Invalid 2FA code' }, { status: 401 });
  }

  // Promote session: clear pending flag, extend expiry
  await pool.execute(
    'UPDATE sessions SET is_pending_2fa = 0, expires_at = DATE_ADD(NOW(), INTERVAL ? DAY) WHERE id = ?',
    [SESSION_MAX_AGE_DAYS, tempToken]
  );

  const [users] = await pool.execute<RowDataPacket[]>('SELECT * FROM users WHERE id = ?', [session.user_id]);
  return Response.json(userDTO(users[0]), {
    headers: { 'Set-Cookie': sessionCookie(tempToken, SESSION_MAX_AGE_DAYS) },
  });
}

/**
 * DELETE /api/auth/2fa
 * Requires current password + valid TOTP code to disable 2FA.
 * Plan §6.3: "Disable: DELETE /api/auth/2fa — requires current password + valid TOTP code"
 */
export async function handle2faDisable(req: Request, user: SessionUser): Promise<Response> {
  const parsed = await parseBody(req, totpDisableSchema);
  if ('error' in parsed) return parsed.error;

  const { password, code } = parsed.data;

  // Verify current password
  const [rows] = await pool.execute<RowDataPacket[]>(
    'SELECT password_hash, totp_secret, totp_enabled FROM users WHERE id = ?',
    [user.id]
  );
  if (rows.length === 0) return Response.json({ error: 'Not found' }, { status: 404 });

  const dbUser = rows[0];
  if (!dbUser.totp_enabled) {
    return Response.json({ error: '2FA is not enabled' }, { status: 400 });
  }

  const passwordValid = await verify(dbUser.password_hash, password);
  if (!passwordValid) {
    return Response.json({ error: 'Invalid password' }, { status: 401 });
  }

  // Verify TOTP code
  const { TOTP } = await import('otpauth');
  const decryptedSecret = decryptTotpSecret(dbUser.totp_secret);
  const totp = new TOTP({ secret: decryptedSecret, issuer: process.env.TOTP_ISSUER ?? 'Stockd' });
  const delta = totp.validate({ token: code, window: 1 });

  if (delta === null) {
    return Response.json({ error: 'Invalid 2FA code' }, { status: 401 });
  }

  // Disable 2FA
  await pool.execute(
    'UPDATE users SET totp_enabled = 0, totp_secret = NULL WHERE id = ?',
    [user.id]
  );

  return Response.json({ ok: true, totp_enabled: false });
}

export async function handleDeleteAccount(req: Request, user: SessionUser): Promise<Response> {
  const parsed = await parseBody(req, deleteAccountSchema);
  if ('error' in parsed) return parsed.error;

  // Verify password
  const [rows] = await pool.execute<RowDataPacket[]>(
    'SELECT password_hash FROM users WHERE id = ?',
    [user.id]
  );
  if (rows.length === 0) return Response.json({ error: 'Not found' }, { status: 404 });

  const valid = await verify(rows[0].password_hash, parsed.data.password);
  if (!valid) {
    return Response.json({ error: 'Invalid password' }, { status: 401 });
  }

  try {
    if (user.household_id) {
      const [members] = await pool.execute<RowDataPacket[]>(
        'SELECT user_id FROM household_members WHERE household_id = ? AND user_id != ?',
        [user.household_id, user.id]
      );

      if (members.length === 0) {
        // Sole member — delete entire household (cascades to lists, items, categories, stock, templates)
        await pool.execute('DELETE FROM household_members WHERE user_id = ?', [user.id]);
        await pool.execute('DELETE FROM households WHERE id = ?', [user.household_id]);
      } else {
        await pool.execute('DELETE FROM household_members WHERE user_id = ?', [user.id]);
      }
    }

    // Delete sessions, then user.
    // Migration 013 changed items.added_by, lists.created_by, households.created_by,
    // templates.created_by to ON DELETE SET NULL — MySQL handles FK cleanup automatically.
    await pool.execute('DELETE FROM sessions WHERE user_id = ?', [user.id]);
    await invalidateUserSessionCache(user.id);
    await pool.execute('DELETE FROM users WHERE id = ?', [user.id]);
  } catch (err) {
    console.error('[deleteAccount] Failed:', err);
    return Response.json({ error: 'Failed to delete account' }, { status: 500 });
  }

  return Response.json({ ok: true }, {
    headers: { 'Set-Cookie': 'session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' },
  });
}

export async function handleUpdateProfile(req: Request, user: SessionUser): Promise<Response> {
  const parsed = await parseBody(req, updateProfileSchema);
  if ('error' in parsed) return parsed.error;

  const data = sanitiseStrings(parsed.data) as typeof parsed.data;

  if (data.email) {
    const email = data.email.toLowerCase();
    const [existing] = await pool.execute<RowDataPacket[]>(
      'SELECT id FROM users WHERE email = ? AND id != ?',
      [email, user.id]
    );
    if (existing.length > 0) {
      return Response.json({ error: 'Email already taken' }, { status: 409 });
    }
    await pool.execute('UPDATE users SET email = ? WHERE id = ?', [email, user.id]);
  }

  if (data.username) {
    await pool.execute('UPDATE users SET username = ? WHERE id = ?', [data.username, user.id]);
  }

  const [rows] = await pool.execute<RowDataPacket[]>('SELECT * FROM users WHERE id = ?', [user.id]);
  return Response.json(userDTO(rows[0]));
}

export async function handleChangePassword(req: Request, user: SessionUser): Promise<Response> {
  const parsed = await parseBody(req, changePasswordSchema);
  if ('error' in parsed) return parsed.error;

  const [rows] = await pool.execute<RowDataPacket[]>(
    'SELECT password_hash FROM users WHERE id = ?',
    [user.id]
  );
  if (rows.length === 0) return Response.json({ error: 'Not found' }, { status: 404 });

  const valid = await verify(rows[0].password_hash, parsed.data.current_password);
  if (!valid) {
    return Response.json({ error: 'Current password is incorrect' }, { status: 401 });
  }

  const newHash = await hash(parsed.data.new_password, ARGON2_OPTIONS);
  await pool.execute('UPDATE users SET password_hash = ? WHERE id = ?', [newHash, user.id]);

  return Response.json({ ok: true });
}

// UPLOAD_DIR lets the deployment point this at a mounted volume. Without it the
// path falls back inside the image, where uploads do not survive a restart.
const AVATAR_DIR = process.env.UPLOAD_DIR
  ? `${process.env.UPLOAD_DIR}/avatars`
  : import.meta.dir + '/../../uploads/avatars';

// Bun.write() creates the file but NOT its parent directories, and the image
// only copies src/api — so this directory does not exist in a fresh container
// and every upload failed with ENOENT. Creating it is idempotent and also
// covers a volume that was mounted empty after startup.
function ensureAvatarDir(): string | null {
  try {
    mkdirSync(AVATAR_DIR, { recursive: true });
    return null;
  } catch (err) {
    console.error('[avatar] Cannot create upload directory', AVATAR_DIR, err);
    return (err as NodeJS.ErrnoException).code ?? 'UNKNOWN';
  }
}

export async function handleUploadAvatar(req: Request, user: SessionUser): Promise<Response> {
  const contentType = req.headers.get('content-type') || '';
  if (!contentType.startsWith('image/')) {
    return Response.json({ error: 'Must be an image' }, { status: 400 });
  }

  const ext = contentType.includes('png') ? 'png' : contentType.includes('webp') ? 'webp' : 'jpg';
  const maxSize = 5 * 1024 * 1024; // 5MB
  const body = await req.arrayBuffer();
  if (body.byteLength > maxSize) {
    return Response.json({ error: 'Image too large (max 5MB)' }, { status: 413 });
  }

  const dirErr = ensureAvatarDir();
  if (dirErr) {
    return Response.json({ error: 'Avatar storage is unavailable on the server' }, { status: 500 });
  }

  const filename = `${user.id}.${ext}`;
  const filepath = `${AVATAR_DIR}/${filename}`;

  await Bun.write(filepath, body);
  await pool.execute('UPDATE users SET avatar_path = ? WHERE id = ?', [filename, user.id]);

  return Response.json({ avatar_url: `/api/avatars/${user.id}` });
}

export async function handleGetAvatar(req: Request, userId: string): Promise<Response> {
  const [rows] = await pool.execute<RowDataPacket[]>(
    'SELECT avatar_path FROM users WHERE id = ?',
    [userId]
  );
  if (!rows[0]?.avatar_path) {
    return new Response('Not found', { status: 404 });
  }

  const file = Bun.file(`${AVATAR_DIR}/${rows[0].avatar_path}`);
  if (!(await file.exists())) {
    return new Response('Not found', { status: 404 });
  }

  return new Response(file, {
    headers: { 'Cache-Control': 'public, max-age=3600' },
  });
}

export async function handleForgotPassword(req: Request): Promise<Response> {
  const parsed = await parseBody(req, forgotPasswordSchema);
  if ('error' in parsed) return parsed.error;

  const email = parsed.data.email.toLowerCase();

  // Always return success to prevent email enumeration
  const [users] = await pool.execute<RowDataPacket[]>(
    'SELECT id FROM users WHERE email = ?',
    [email]
  );

  if (users.length > 0) {
    const userId = users[0].id;

    // Invalidate any existing unused reset tokens for this user
    await pool.execute(
      'UPDATE password_resets SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL',
      [userId]
    );

    // Generate token and store hash
    const token = crypto.randomUUID();
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const id = crypto.randomUUID();

    await pool.execute(
      'INSERT INTO password_resets (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL 1 HOUR))',
      [id, userId, tokenHash]
    );

    // The reset link must point at the configured public origin. Building it
    // from the Host header would let an attacker inject their own domain and
    // harvest reset tokens, so that fallback exists only outside production.
    const origin = process.env.CORS_ORIGIN
      || (process.env.NODE_ENV !== 'production' ? `https://${req.headers.get('host') || 'localhost'}` : null);
    if (origin) {
      const resetUrl = `${origin}/reset-password?token=${token}`;

      try {
        await sendPasswordResetEmail(email, resetUrl);
      } catch (err) {
        console.error('[forgotPassword] Email send failed:', err);
      }
    } else {
      console.error('[forgotPassword] CORS_ORIGIN is not set — refusing to build a reset link from the Host header');
    }
  } else {
    // Constant-time: still do some work to prevent timing-based enumeration
    createHash('sha256').update(crypto.randomUUID()).digest('hex');
  }

  return Response.json({ ok: true, message: 'If an account exists with that email, a reset link has been sent.' });
}

export async function handleResetPassword(req: Request): Promise<Response> {
  const parsed = await parseBody(req, resetPasswordSchema);
  if ('error' in parsed) return parsed.error;

  const { token, new_password } = parsed.data;
  const tokenHash = createHash('sha256').update(token).digest('hex');

  const [resets] = await pool.execute<RowDataPacket[]>(
    'SELECT id, user_id FROM password_resets WHERE token_hash = ? AND expires_at > NOW() AND used_at IS NULL',
    [tokenHash]
  );

  if (resets.length === 0) {
    return Response.json({ error: 'Invalid or expired reset link' }, { status: 400 });
  }

  const { id: resetId, user_id: userId } = resets[0];

  // Mark token as used
  await pool.execute('UPDATE password_resets SET used_at = NOW() WHERE id = ?', [resetId]);

  // Update password
  const newHash = await hash(new_password, ARGON2_OPTIONS);
  await pool.execute('UPDATE users SET password_hash = ? WHERE id = ?', [newHash, userId]);

  // Invalidate all sessions for this user (force re-login)
  await pool.execute('DELETE FROM sessions WHERE user_id = ?', [userId]);
  await invalidateUserSessionCache(userId);

  return Response.json({ ok: true });
}

// ---- TOTP encryption helpers ----

function getEncryptionKey(): Buffer {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error('SESSION_SECRET not set');
  // If the secret is valid hex and long enough, use it directly
  const hexBuf = Buffer.from(secret, 'hex');
  if (hexBuf.length >= 32) {
    return hexBuf.subarray(0, 32);
  }
  // Otherwise, derive a 32-byte key via SHA-256
  return createHash('sha256').update(secret).digest();
}

export function encryptTotpSecret(plain: string): string {
  const iv = randomBytes(12);
  const key = getEncryptionKey();
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv.toString('hex'), cipher.getAuthTag().toString('hex'), enc.toString('hex')].join(':');
}

function decryptTotpSecret(encrypted: string): string {
  const [ivHex, tagHex, encHex] = encrypted.split(':');
  const key = getEncryptionKey();
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const dec = Buffer.concat([decipher.update(Buffer.from(encHex, 'hex')), decipher.final()]);
  return dec.toString('utf8');
}

export async function handle2faSetup(req: Request, user: SessionUser): Promise<Response> {
  const { TOTP, Secret } = await import('otpauth');
  const secret = new Secret();
  const totp = new TOTP({
    issuer: process.env.TOTP_ISSUER ?? 'Stockd',
    label: user.email,
    secret,
  });

  const encrypted = encryptTotpSecret(secret.base32);
  await pool.execute('UPDATE users SET totp_secret = ?, totp_enabled = 0 WHERE id = ?', [encrypted, user.id]);

  return Response.json({
    uri: totp.toString(),
    secret: secret.base32,
  });
}

export async function handle2faVerify(req: Request, user: SessionUser): Promise<Response> {
  const parsed = await parseBody(req, totpVerifySchema);
  if ('error' in parsed) return parsed.error;

  const [rows] = await pool.execute<RowDataPacket[]>('SELECT totp_secret FROM users WHERE id = ?', [user.id]);
  if (!rows[0]?.totp_secret) {
    return Response.json({ error: '2FA not set up' }, { status: 400 });
  }

  const { TOTP } = await import('otpauth');
  const decryptedSecret = decryptTotpSecret(rows[0].totp_secret);
  const totp = new TOTP({ secret: decryptedSecret, issuer: process.env.TOTP_ISSUER ?? 'Stockd' });
  const delta = totp.validate({ token: parsed.data.code, window: 1 });

  if (delta === null) {
    return Response.json({ error: 'Invalid code' }, { status: 400 });
  }

  await pool.execute('UPDATE users SET totp_enabled = 1 WHERE id = ?', [user.id]);
  return Response.json({ ok: true, totp_enabled: true });
}

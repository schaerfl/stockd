import pool from '../db/connection';
import { parseBody, createHouseholdSchema, joinHouseholdSchema } from '../middleware/validate';
import { sanitiseStrings } from '../middleware/sanitise';
import { nanoid } from 'nanoid';
import { invalidateUserSessionCache, type SessionUser } from '../middleware/auth';
import type { RowDataPacket } from 'mysql2';
import crypto from 'crypto';
import { broadcast } from './ws';
import { SUPPORTED_CURRENCIES } from '../../shared/currency';

function generateInviteCode(): string {
  return nanoid(8).toUpperCase().replace(/[^A-Z0-9]/g, 'X');
}

/** Membership straight from the database, bypassing the cached session. */
async function hasHousehold(userId: string): Promise<boolean> {
  const [rows] = await pool.execute<RowDataPacket[]>(
    'SELECT 1 FROM household_members WHERE user_id = ? LIMIT 1',
    [userId]
  );
  return rows.length > 0;
}

export async function handleCreateHousehold(req: Request, user: SessionUser): Promise<Response> {
  // The membership is read from the database rather than from user.household_id:
  // that field comes from the cached session, which is stale for up to
  // SESSION_CACHE_TTL after a membership change. Trusting it let a second
  // click create a second household.
  if (await hasHousehold(user.id)) {
    return Response.json({ error: 'You already belong to a household' }, { status: 409 });
  }

  const parsed = await parseBody(req, createHouseholdSchema);
  if ('error' in parsed) return parsed.error;

  const data = sanitiseStrings(parsed.data) as typeof parsed.data;
  const id = crypto.randomUUID();
  const inviteCode = generateInviteCode();

  await pool.execute(
    'INSERT INTO households (id, name, invite_code, invite_expires_at, created_by) VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL 48 HOUR), ?)',
    [id, data.name, inviteCode, user.id]
  );
  await pool.execute(
    'INSERT INTO household_members (household_id, user_id, role) VALUES (?, ?, ?)',
    [id, user.id, 'admin']
  );
  // The session cache still says "no household"; without this the app keeps
  // showing the setup screen until the entry expires.
  await invalidateUserSessionCache(user.id);

  return Response.json({ id, name: data.name, invite_code: inviteCode }, { status: 201 });
}

export async function handleJoinHousehold(req: Request, user: SessionUser): Promise<Response> {
  if (await hasHousehold(user.id)) {
    return Response.json({ error: 'You already belong to a household' }, { status: 409 });
  }

  const parsed = await parseBody(req, joinHouseholdSchema);
  if ('error' in parsed) return parsed.error;

  const [rows] = await pool.execute<RowDataPacket[]>(
    'SELECT * FROM households WHERE invite_expires_at > NOW()',
    []
  );

  // Timing-safe comparison of invite codes
  const household = rows.find((h) => {
    try {
      return crypto.timingSafeEqual(
        Buffer.from(h.invite_code.toUpperCase()),
        Buffer.from(parsed.data.invite_code.toUpperCase())
      );
    } catch {
      return false;
    }
  });

  if (!household) {
    return Response.json({ error: 'Invalid or expired invite code' }, { status: 404 });
  }

  await pool.execute(
    'INSERT INTO household_members (household_id, user_id, role) VALUES (?, ?, ?)',
    [household.id, user.id, 'member']
  );
  await invalidateUserSessionCache(user.id);

  broadcast(household.id, { type: 'HOUSEHOLD_UPDATED', payload: {} });
  return Response.json({ id: household.id, name: household.name });
}

export async function handleGetHousehold(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id) {
    return Response.json({ error: 'Not in a household' }, { status: 404 });
  }

  const [households] = await pool.execute<RowDataPacket[]>(
    'SELECT * FROM households WHERE id = ?',
    [user.household_id]
  );
  if (households.length === 0) return Response.json({ error: 'Not found' }, { status: 404 });

  const hh = households[0];

  const [members] = await pool.execute<RowDataPacket[]>(
    `SELECT u.id, u.username, hm.role, hm.joined_at
     FROM household_members hm
     JOIN users u ON u.id = hm.user_id
     WHERE hm.household_id = ?
     ORDER BY hm.joined_at`,
    [user.household_id]
  );

  const result: Record<string, unknown> = {
    id: hh.id,
    name: hh.name,
    list_mode: hh.list_mode,
    archive_days: hh.archive_days,
    currency: hh.currency ?? 'EUR',
    replenish_list_id: hh.replenish_list_id ?? null,
    created_at: hh.created_at,
    members: members.map((m) => ({
      id: m.id,
      username: m.username,
      role: m.role,
      joined_at: m.joined_at,
    })),
  };

  // Only show invite code to admins
  if (user.household_role === 'admin') {
    result.invite_code = hh.invite_code;
    result.invite_expires_at = hh.invite_expires_at;
  }

  return Response.json(result);
}

export async function handleRotateInvite(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id || user.household_role !== 'admin') {
    return Response.json({ error: 'Forbidden' }, { status: 403 });
  }

  const newCode = generateInviteCode();
  await pool.execute(
    'UPDATE households SET invite_code = ?, invite_expires_at = DATE_ADD(NOW(), INTERVAL 48 HOUR) WHERE id = ?',
    [newCode, user.household_id]
  );

  return Response.json({ invite_code: newCode });
}

export async function handleCreateInviteLink(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id) {
    return Response.json({ error: 'Forbidden' }, { status: 403 });
  }

  // Get current invite code
  const [rows] = await pool.execute<RowDataPacket[]>(
    'SELECT invite_code FROM households WHERE id = ?',
    [user.household_id]
  );
  if (rows.length === 0) return Response.json({ error: 'Not found' }, { status: 404 });

  const linkId = crypto.randomUUID();
  const inviteCode = rows[0].invite_code;

  // Delete any existing links for this household, then create a new one (24h TTL)
  await pool.execute('DELETE FROM invite_links WHERE household_id = ?', [user.household_id]);
  await pool.execute(
    'INSERT INTO invite_links (id, household_id, invite_code, created_by, expires_at) VALUES (?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 24 HOUR))',
    [linkId, user.household_id, inviteCode, user.id]
  );

  return Response.json({ link_id: linkId }, { status: 201 });
}

export async function handleUpdateHouseholdSettings(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id || user.household_role !== 'admin') {
    return Response.json({ error: 'Forbidden' }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const updates: string[] = [];
  const values: any[] = [];

  if (body.list_mode !== undefined && (body.list_mode === 'static' || body.list_mode === 'rotating')) {
    updates.push('list_mode = ?');
    values.push(body.list_mode);
  }
  if (body.archive_days !== undefined) {
    if (!Number.isFinite(Number(body.archive_days))) {
      return Response.json({ error: 'Invalid number' }, { status: 400 });
    }
    const days = Math.max(1, Math.min(365, Number(body.archive_days)));
    updates.push('archive_days = ?');
    values.push(days);
  }
  if (body.name !== undefined && typeof body.name === 'string' && body.name.trim().length > 0) {
    updates.push('name = ?');
    values.push(body.name.trim());
  }
  // Allow-list rather than free text: the code is rendered straight into the
  // UI and is used to pick a formatter, so it must be one we support.
  if (body.currency !== undefined && SUPPORTED_CURRENCIES.includes(body.currency)) {
    updates.push('currency = ?');
    values.push(body.currency);
  }
  // The replenish destination must point at one of this household's
  // non-archived lists; anything else is ignored rather than written.
  if (body.replenish_list_id === null) {
    updates.push('replenish_list_id = ?');
    values.push(null);
  } else if (typeof body.replenish_list_id === 'string' && /^[a-f0-9-]{36}$/.test(body.replenish_list_id)) {
    const [lists] = await pool.execute<RowDataPacket[]>(
      'SELECT id FROM lists WHERE id = ? AND household_id = ? AND is_archived = 0',
      [body.replenish_list_id, user.household_id]
    );
    if (lists.length > 0) {
      updates.push('replenish_list_id = ?');
      values.push(body.replenish_list_id);
    }
  }

  if (updates.length === 0) return Response.json({ error: 'No fields to update' }, { status: 400 });

  values.push(user.household_id);
  await pool.execute(`UPDATE households SET ${updates.join(', ')} WHERE id = ?`, values);

  broadcast(user.household_id, { type: 'HOUSEHOLD_UPDATED', payload: {} });
  return Response.json({ ok: true });
}

export async function handleLeaveHousehold(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id) {
    return Response.json({ error: 'Not in a household' }, { status: 400 });
  }

  // Check if user is the only admin
  if (user.household_role === 'admin') {
    const [admins] = await pool.execute<RowDataPacket[]>(
      'SELECT user_id FROM household_members WHERE household_id = ? AND role = ?',
      [user.household_id, 'admin']
    );
    if (admins.length <= 1) {
      // Check if there are other members who could be promoted
      const [members] = await pool.execute<RowDataPacket[]>(
        'SELECT user_id FROM household_members WHERE household_id = ? AND role != ?',
        [user.household_id, 'admin']
      );
      if (members.length > 0) {
        return Response.json({ error: 'You are the only admin. Promote another member before leaving.' }, { status: 400 });
      }
      // Last member — household will be empty, delete it
      await pool.execute('DELETE FROM household_members WHERE user_id = ?', [user.id]);
      await pool.execute('DELETE FROM households WHERE id = ?', [user.household_id]);
      return Response.json({ ok: true });
    }
  }

  await pool.execute(
    'DELETE FROM household_members WHERE household_id = ? AND user_id = ?',
    [user.household_id, user.id]
  );
  await invalidateUserSessionCache(user.id);

  // The household still exists here — the empty-household path above deletes
  // it and returns early, and there is nothing left to update then.
  broadcast(user.household_id, { type: 'HOUSEHOLD_UPDATED', payload: {} });
  return Response.json({ ok: true });
}

export async function handleKickMember(req: Request, user: SessionUser, targetUserId: string): Promise<Response> {
  if (!user.household_id || user.household_role !== 'admin') {
    return Response.json({ error: 'Forbidden' }, { status: 403 });
  }

  if (targetUserId === user.id) {
    return Response.json({ error: 'Cannot kick yourself' }, { status: 400 });
  }

  // Verify target is in same household
  const [members] = await pool.execute<RowDataPacket[]>(
    'SELECT role FROM household_members WHERE household_id = ? AND user_id = ?',
    [user.household_id, targetUserId]
  );
  if (members.length === 0) {
    return Response.json({ error: 'User not in household' }, { status: 404 });
  }

  await pool.execute(
    'DELETE FROM household_members WHERE household_id = ? AND user_id = ?',
    [user.household_id, targetUserId]
  );
  await invalidateUserSessionCache(targetUserId);

  broadcast(user.household_id, { type: 'HOUSEHOLD_UPDATED', payload: {} });
  return Response.json({ ok: true });
}

export async function handleUpdateMemberRole(req: Request, user: SessionUser, targetUserId: string): Promise<Response> {
  if (!user.household_id || user.household_role !== 'admin') {
    return Response.json({ error: 'Forbidden' }, { status: 403 });
  }

  if (targetUserId === user.id) {
    return Response.json({ error: 'Cannot change your own role' }, { status: 400 });
  }

  const body = await req.json().catch(() => ({}));
  const role = body?.role;
  if (role !== 'admin' && role !== 'member') {
    return Response.json({ error: 'Invalid role' }, { status: 400 });
  }

  // Verify target is in same household
  const [members] = await pool.execute<RowDataPacket[]>(
    'SELECT role FROM household_members WHERE household_id = ? AND user_id = ?',
    [user.household_id, targetUserId]
  );
  if (members.length === 0) {
    return Response.json({ error: 'User not in household' }, { status: 404 });
  }

  await pool.execute(
    'UPDATE household_members SET role = ? WHERE household_id = ? AND user_id = ?',
    [role, user.household_id, targetUserId]
  );
  // The role rides in the session cache too, so admin rights would otherwise
  // take up to five minutes to appear or disappear.
  await invalidateUserSessionCache(targetUserId);

  broadcast(user.household_id, { type: 'HOUSEHOLD_UPDATED', payload: {} });
  return Response.json({ ok: true });
}

export async function handleResolveInviteLink(req: Request, linkId: string): Promise<Response> {
  const [rows] = await pool.execute<RowDataPacket[]>(
    'SELECT il.invite_code, il.expires_at, h.name as household_name FROM invite_links il JOIN households h ON h.id = il.household_id WHERE il.id = ? AND il.expires_at > NOW()',
    [linkId]
  );

  if (rows.length === 0) {
    return Response.json({ error: 'Invite link expired or invalid' }, { status: 404 });
  }

  return Response.json({
    invite_code: rows[0].invite_code,
    household_name: rows[0].household_name,
    expires_at: rows[0].expires_at,
  });
}

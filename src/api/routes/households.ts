import pool from '../db/connection';
import { parseBody, createHouseholdSchema, joinHouseholdSchema } from '../middleware/validate';
import { sanitiseStrings } from '../middleware/sanitise';
import { nanoid } from 'nanoid';
import type { SessionUser } from '../middleware/auth';
import type { RowDataPacket } from 'mysql2';
import crypto from 'crypto';

function generateInviteCode(): string {
  return nanoid(8).toUpperCase().replace(/[^A-Z0-9]/g, 'X');
}

export async function handleCreateHousehold(req: Request, user: SessionUser): Promise<Response> {
  if (user.household_id) {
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

  return Response.json({ id, name: data.name, invite_code: inviteCode }, { status: 201 });
}

export async function handleJoinHousehold(req: Request, user: SessionUser): Promise<Response> {
  if (user.household_id) {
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

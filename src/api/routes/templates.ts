import pool from '../db/connection';
import { sanitiseStrings } from '../middleware/sanitise';
import type { SessionUser } from '../middleware/auth';
import type { RowDataPacket } from 'mysql2';

const exec = (sql: string, params: any[] = []) => pool.execute(sql, params);
const query = (sql: string, params: any[] = []) => pool.execute<RowDataPacket[]>(sql, params);

export async function handleGetTemplates(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id) return Response.json([]);

  const [templates] = await query(
    'SELECT * FROM templates WHERE household_id = ? ORDER BY created_at DESC',
    [user.household_id]
  );

  const result = await Promise.all(
    templates.map(async (tpl) => {
      const [items] = await query(
        'SELECT ti.*, c.name as category_name, c.emoji as category_emoji FROM template_items ti LEFT JOIN categories c ON c.id = ti.category_id WHERE ti.template_id = ? ORDER BY ti.sort_order',
        [tpl.id]
      );
      return {
        id: tpl.id,
        name: tpl.name,
        emoji: tpl.emoji,
        item_count: items.length,
        items: items.map((i) => ({
          id: i.id,
          name: i.name,
          quantity: Number(i.quantity),
          unit: i.unit,
          category_id: i.category_id,
          category_name: i.category_name,
          category_emoji: i.category_emoji,
        })),
        created_at: tpl.created_at,
      };
    })
  );

  return Response.json(result);
}

export async function handleCreateTemplate(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Join a household first' }, { status: 400 });

  const body = sanitiseStrings(await req.json().catch(() => ({}))) as any;
  if (!body.name || typeof body.name !== 'string' || body.name.trim().length === 0) {
    return Response.json({ error: 'Name is required' }, { status: 400 });
  }

  const id = crypto.randomUUID();
  await exec(
    'INSERT INTO templates (id, household_id, name, emoji, created_by) VALUES (?, ?, ?, ?, ?)',
    [id, user.household_id, body.name.trim(), body.emoji || '📋', user.id]
  );

  // Add items if provided
  if (Array.isArray(body.items)) {
    for (let i = 0; i < body.items.length; i++) {
      const item = body.items[i];
      if (!item.name || typeof item.name !== 'string') continue;
      await exec(
        'INSERT INTO template_items (id, template_id, name, quantity, unit, category_id, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [crypto.randomUUID(), id, item.name.trim(), item.quantity ?? 1, item.unit ?? null, item.category_id ?? null, i]
      );
    }
  }

  return Response.json({ id, name: body.name.trim(), emoji: body.emoji || '📋' }, { status: 201 });
}

export async function handleUpdateTemplate(req: Request, user: SessionUser, templateId: string): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  const [existing] = await query(
    'SELECT id FROM templates WHERE id = ? AND household_id = ?',
    [templateId, user.household_id]
  );
  if (existing.length === 0) return Response.json({ error: 'Not found' }, { status: 404 });

  const body = sanitiseStrings(await req.json().catch(() => ({}))) as any;
  const updates: string[] = [];
  const values: any[] = [];

  if (body.name !== undefined && typeof body.name === 'string' && body.name.trim().length > 0) {
    updates.push('name = ?');
    values.push(body.name.trim());
  }
  if (body.emoji !== undefined) {
    updates.push('emoji = ?');
    values.push(body.emoji);
  }

  if (updates.length > 0) {
    values.push(templateId);
    await exec(`UPDATE templates SET ${updates.join(', ')} WHERE id = ?`, values);
  }

  // Replace items if provided
  if (Array.isArray(body.items)) {
    await exec('DELETE FROM template_items WHERE template_id = ?', [templateId]);
    for (let i = 0; i < body.items.length; i++) {
      const item = body.items[i];
      if (!item.name || typeof item.name !== 'string') continue;
      await exec(
        'INSERT INTO template_items (id, template_id, name, quantity, unit, category_id, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [crypto.randomUUID(), templateId, item.name.trim(), item.quantity ?? 1, item.unit ?? null, item.category_id ?? null, i]
      );
    }
  }

  return Response.json({ ok: true });
}

export async function handleDeleteTemplate(req: Request, user: SessionUser, templateId: string): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Forbidden' }, { status: 403 });

  await exec('DELETE FROM templates WHERE id = ? AND household_id = ?', [templateId, user.household_id]);
  return Response.json({ ok: true });
}

export async function handleCreateListFromTemplate(req: Request, user: SessionUser, templateId: string): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'Join a household first' }, { status: 400 });

  const [templates] = await query(
    'SELECT * FROM templates WHERE id = ? AND household_id = ?',
    [templateId, user.household_id]
  );
  if (templates.length === 0) return Response.json({ error: 'Template not found' }, { status: 404 });

  const tpl = templates[0];
  const [items] = await query(
    'SELECT * FROM template_items WHERE template_id = ? ORDER BY sort_order',
    [templateId]
  );

  const body = await req.json().catch(() => ({})) as any;
  const listName = body?.name?.trim() || tpl.name;
  const listEmoji = body?.emoji || tpl.emoji;

  // Create list
  const listId = crypto.randomUUID();
  await exec(
    'INSERT INTO lists (id, household_id, created_by, name, emoji, share_mode) VALUES (?, ?, ?, ?, ?, ?)',
    [listId, user.household_id, user.id, listName, listEmoji, 'household']
  );

  // Copy template items into list
  for (const item of items) {
    await exec(
      'INSERT INTO items (id, list_id, name, quantity, unit, category_id, added_by, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [crypto.randomUUID(), listId, item.name, Number(item.quantity), item.unit, item.category_id, user.id, item.sort_order]
    );
  }

  return Response.json({ id: listId, name: listName, emoji: listEmoji, items_added: items.length }, { status: 201 });
}

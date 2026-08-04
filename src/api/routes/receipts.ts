import { mkdirSync } from 'fs';
import pool from '../db/connection';
import type { SessionUser } from '../middleware/auth';
import type { RowDataPacket } from 'mysql2';
import { checkOffItem } from './items';
import { matchReceiptLines } from '../lib/receiptMatch';
import { redisInvalidateQueryCache } from '../lib/redis';

const query = (sql: string, params: any[] = []) => pool.execute<RowDataPacket[]>(sql, params);

// Same storage rule as avatars: UPLOAD_DIR points at the mounted volume, the
// fallback inside the image does not survive a restart.
const RECEIPT_DIR = process.env.UPLOAD_DIR
  ? `${process.env.UPLOAD_DIR}/receipts`
  : import.meta.dir + '/../../uploads/receipts';

// Bun.write() does not create parent directories — same ENOENT the avatar
// upload hit. Idempotent, and covers a volume mounted empty after startup.
function ensureReceiptDir(): boolean {
  try {
    mkdirSync(RECEIPT_DIR, { recursive: true });
    return true;
  } catch (err) {
    console.error('[receipts] Cannot create upload directory', RECEIPT_DIR, err);
    return false;
  }
}

type ReceiptItemInput = { name: string; quantity: number; unit: string | null; price: number };

/** Force the OCR-corrected items into a safe, bounded shape before storing. */
function sanitiseItems(raw: unknown): ReceiptItemInput[] | null {
  if (!Array.isArray(raw)) return null;
  return raw.slice(0, 200).flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const e = entry as Record<string, unknown>;
    const name = typeof e.name === 'string' ? e.name.trim().slice(0, 200) : '';
    if (!name) return [];
    return [{
      name,
      quantity: Math.max(0, Number(e.quantity) || 0),
      unit: typeof e.unit === 'string' && e.unit.trim() ? e.unit.trim().slice(0, 20) : null,
      price: Math.max(0, Number(e.price) || 0),
    }];
  });
}

/**
 * POST /api/receipts — multipart form: image (file), plus optional items
 * (JSON string), total and list_id. Saves the photo to disk and the confirmed
 * items as JSON.
 */
export async function handleUploadReceipt(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id) return Response.json({ error: 'No household' }, { status: 400 });

  const form = await req.formData();
  const image = form.get('image');
  if (!(image instanceof File) || !image.type.startsWith('image/')) {
    return Response.json({ error: 'Must be an image' }, { status: 400 });
  }
  if (image.size > 8 * 1024 * 1024) {
    return Response.json({ error: 'Image too large (max 8MB)' }, { status: 413 });
  }

  // A receipt can be attached to a list, but only one the household owns.
  const listId = typeof form.get('list_id') === 'string' ? String(form.get('list_id')) : null;
  if (listId) {
    const [lists] = await query('SELECT id FROM lists WHERE id = ? AND household_id = ?', [listId, user.household_id]);
    if (!lists[0]) return Response.json({ error: 'List not found' }, { status: 404 });
  }

  let items: ReceiptItemInput[] | null = null;
  try {
    items = form.get('items') ? sanitiseItems(JSON.parse(String(form.get('items')))) : null;
  } catch {
    return Response.json({ error: 'Invalid items payload' }, { status: 400 });
  }
  const totalRaw = form.get('total');
  const total = totalRaw !== null && totalRaw !== '' ? Math.max(0, Number(totalRaw) || 0) : null;

  if (!ensureReceiptDir()) {
    return Response.json({ error: 'Receipt storage is unavailable on the server' }, { status: 500 });
  }

  const id = crypto.randomUUID();
  const ext = image.type.includes('png') ? 'png' : image.type.includes('webp') ? 'webp' : 'jpg';
  await Bun.write(`${RECEIPT_DIR}/${id}.${ext}`, await image.arrayBuffer());

  await query(
    'INSERT INTO receipts (id, household_id, list_id, uploaded_by, image_ext, total, items) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [id, user.household_id, listId, user.id, ext, total, items ? JSON.stringify(items) : null]
  );

  // Auto-tick: a receipt attached to a list checks off the items its lines
  // matched (same code path as the manual toggle) and writes the scanned
  // prices back into the item/price history. Unmatched lines stay untouched.
  let matches: { matched: { line: string; item_id: string; item_name: string }[]; unmatched: string[] } | null = null;
  if (listId && items && items.length > 0) {
    const [rows] = await query('SELECT * FROM items WHERE list_id = ? AND is_checked = 0', [listId]);
    const listItems = rows as (RowDataPacket & { id: string; name: string })[];
    const result = matchReceiptLines(items, listItems);

    for (const m of result.matched) {
      // Receipt lines carry a line total (qty × unit price); items.price is a
      // unit price, so divide back before writing it into the price history.
      const unitPrice = m.line.quantity > 0
        ? Math.round((m.line.price / m.line.quantity) * 100) / 100
        : m.line.price;
      await checkOffItem(user, listId, m.item, unitPrice > 0 ? unitPrice : undefined);
    }
    if (result.matched.length > 0) await redisInvalidateQueryCache(user.household_id);

    matches = {
      matched: result.matched.map((m) => ({ line: m.line.name, item_id: m.item.id, item_name: m.item.name })),
      unmatched: result.unmatched,
    };
  }

  return Response.json({ id, total, items: items ?? [], matches }, { status: 201 });
}

/**
 * GET /api/receipts?list_id= — receipt metadata for the household, newest
 * first. Image bytes are served separately by /api/receipts/:id/image.
 */
export async function handleGetReceipts(req: Request, user: SessionUser): Promise<Response> {
  if (!user.household_id) return Response.json([], { status: 200 });

  const listId = new URL(req.url).searchParams.get('list_id');
  const [rows] = listId
    ? await query('SELECT * FROM receipts WHERE household_id = ? AND list_id = ? ORDER BY created_at DESC', [user.household_id, listId])
    : await query('SELECT * FROM receipts WHERE household_id = ? ORDER BY created_at DESC', [user.household_id]);

  return Response.json(rows.map((r) => ({
    id: r.id,
    list_id: r.list_id,
    total: r.total === null ? null : Number(r.total),
    items: typeof r.items === 'string' ? JSON.parse(r.items) : r.items ?? [],
    created_at: r.created_at,
  })));
}

/** GET /api/receipts/:id/image — the photo itself, household-scoped. */
export async function handleGetReceiptImage(req: Request, user: SessionUser, receiptId: string): Promise<Response> {
  const [rows] = await query(
    'SELECT image_ext FROM receipts WHERE id = ? AND household_id = ?',
    [receiptId, user.household_id]
  );
  if (!rows[0]) return new Response('Not found', { status: 404 });

  const file = Bun.file(`${RECEIPT_DIR}/${receiptId}.${rows[0].image_ext}`);
  if (!(await file.exists())) return new Response('Not found', { status: 404 });

  return new Response(file, { headers: { 'Cache-Control': 'private, max-age=3600' } });
}

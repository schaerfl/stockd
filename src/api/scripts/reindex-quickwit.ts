// One-shot backfill of the Quickwit search index from MySQL. Run after first
// enabling QUICKWIT_URL on an existing database:
//
//   bun run reindex:quickwit
//
// Safe to re-run: doc_id is derived from (household, name), so repeats
// overwrite the same documents. Stale documents need no cleanup — a name
// that is gone from MySQL simply hydrates to nothing at search time.

import pool from '../db/connection';
import type { RowDataPacket } from 'mysql2';
import { getQuickwitUrl, initQuickwit, quickwitIndexItems, type QuickwitDoc } from '../lib/quickwit';

const BATCH_SIZE = 500;

async function main(): Promise<void> {
  if (!getQuickwitUrl()) {
    console.log('[reindex-quickwit] QUICKWIT_URL is not set — nothing to do.');
    process.exit(0);
  }

  await initQuickwit();

  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT household_id, name, description, category_name FROM (
       SELECT ih.household_id, ih.name, ih.description, c.name as category_name
       FROM item_history ih
       LEFT JOIN categories c ON c.id = ih.category_id
       UNION
       SELECT l.household_id, i.name, NULL as description, c.name as category_name
       FROM items i
       JOIN lists l ON l.id = i.list_id AND l.is_archived = 0
       LEFT JOIN categories c ON c.id = i.category_id
     ) all_items`
  );

  // One document per distinct (household, normalized name).
  const docs = new Map<string, QuickwitDoc>();
  for (const row of rows) {
    const key = `${row.household_id}:${String(row.name).toLowerCase().trim()}`;
    if (docs.has(key)) continue;
    docs.set(key, {
      doc_id: key,
      household_id: row.household_id,
      name: String(row.name).trim(),
      description: row.description ?? '',
      category_name: row.category_name ?? '',
    });
  }

  const all = [...docs.values()];
  for (let i = 0; i < all.length; i += BATCH_SIZE) {
    await quickwitIndexItems(all.slice(i, i + BATCH_SIZE));
  }

  console.log(`[reindex-quickwit] Sent ${all.length} documents.`);
  process.exit(0);
}

await main();

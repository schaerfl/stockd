import { readdir, readFile } from 'fs/promises';
import path from 'path';
import pool from './connection';

const MIGRATIONS_DIR = path.join(import.meta.dir, 'migrations');

async function ensureMigrationsTable() {
  await pool.execute(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT,
      filename VARCHAR(255) NOT NULL,
      applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY uq_filename (filename)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

async function getAppliedMigrations(): Promise<Set<string>> {
  const [rows] = await pool.execute('SELECT filename FROM schema_migrations ORDER BY id');
  return new Set((rows as { filename: string }[]).map((r) => r.filename));
}

export async function runMigrations() {
  await ensureMigrationsTable();
  const applied = await getAppliedMigrations();
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();

  for (const file of files) {
    if (applied.has(file)) continue;
    console.log(`[migrate] Applying ${file}...`);
    const sql = await readFile(path.join(MIGRATIONS_DIR, file), 'utf-8');
    const statements = sql
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const stmt of statements) {
      await pool.execute(stmt);
    }
    await pool.execute('INSERT INTO schema_migrations (filename) VALUES (?)', [file]);
    console.log(`[migrate] Applied ${file}`);
  }
  console.log('[migrate] All migrations up to date.');
}

// Run directly if executed as a script
if (import.meta.main) {
  runMigrations()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[migrate] Failed:', err);
      process.exit(1);
    });
}

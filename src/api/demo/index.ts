// DEMO_MODE — an unauthenticated, database-free instance for UI work and demos.
//
// SECURITY: this bypasses authentication completely. Every request is treated
// as the baked-in demo user. It is off unless DEMO_MODE is exactly "true", and
// server.ts prints a loud banner when it is on. Never enable it on an instance
// holding real household data.
//
// Writes are accepted and discarded so the UI's optimistic updates behave, but
// nothing persists: a reload returns the original fixtures. The one exception
// is drag-and-drop reordering, kept in memory for the life of the process —
// otherwise the refetch after every drop snaps the rows back and the feature
// can't be tried out.

import {
  demoUser, demoHousehold, demoCategories, demoStores, demoLists,
  demoArchivedLists, demoListItems, demoStock, demoHistory, demoSearchItems,
  demoTemplates,
} from './fixtures';

export const DEMO_MODE = process.env.DEMO_MODE === 'true';

const json = (body: unknown, status = 200) => Response.json(body, { status });

/** Static GET responses keyed by "METHOD /path". */
const GETS: Record<string, unknown> = {
  'GET /api/auth/me': demoUser,
  'GET /api/households/me': demoHousehold,
  'GET /api/households/me/history': demoHistory,
  'GET /api/categories': demoCategories,
  'GET /api/categories/defaults': demoCategories,
  'GET /api/stores': demoStores,
  'GET /api/lists': demoLists,
  'GET /api/lists/archived': demoArchivedLists,
  'GET /api/stock': demoStock,
  'GET /api/templates': demoTemplates,
  'GET /api/search/items': demoSearchItems,
};

/**
 * Handle an API request with fixture data. Returns null when the path is not
 * part of the demo surface, so the caller can fall through.
 */
export async function handleDemoRequest(req: Request, path: string, method: string): Promise<Response | null> {
  if (!path.startsWith('/api/')) return null;

  if (method === 'PUT' && (path === '/api/lists/order' || /^\/api\/lists\/[^/]+\/items\/order$/.test(path))) {
    const { ids } = (await req.json().catch(() => ({}))) as { ids?: unknown };
    if (!Array.isArray(ids)) return json({ error: 'Invalid body' }, 400);
    if (path === '/api/lists/order') {
      applyOrder(demoLists, ids);
    } else {
      // Every list shares the one basket, so this reorders it for all of them.
      for (const group of demoListItems) applyOrder(group.items, ids);
    }
    return json({ ok: true, demo: true });
  }

  const key = `${method} ${path}`;
  if (key in GETS) return json(GETS[key]);

  // /api/lists/:id/items — every list shows the same basket
  if (method === 'GET' && /^\/api\/lists\/[^/]+\/items$/.test(path)) {
    return json(demoListItems);
  }

  // Avatars are never stored in demo mode; the UI falls back to initials.
  if (method === 'GET' && path.startsWith('/api/avatars/')) {
    return new Response('Not found', { status: 404 });
  }

  if (method === 'POST' && path === '/api/auth/logout') return json({ ok: true });

  // Anything that mutates: accept, change nothing.
  if (method === 'POST' || method === 'PATCH' || method === 'PUT' || method === 'DELETE') {
    return json({ ok: true, demo: true });
  }

  // Unknown GET under /api — an empty list keeps the UI from throwing.
  return json([]);
}

/** Reorder `rows` in place: rows named in `ids` take that order, the rest keep theirs after them. */
function applyOrder<T extends { id: string }>(rows: T[], ids: unknown[]): void {
  if (!rows.some((r) => ids.includes(r.id))) return;
  const byId = new Map(rows.map((r) => [r.id, r]));
  const moved = ids.map((id) => byId.get(id as string)).filter((r): r is T => r !== undefined);
  const rest = rows.filter((r) => !ids.includes(r.id));
  rows.splice(0, rows.length, ...moved, ...rest);
}

export function logDemoBanner(): void {
  console.warn('');
  console.warn('  ┌────────────────────────────────────────────────────────┐');
  console.warn('  │  DEMO MODE — AUTHENTICATION IS DISABLED                │');
  console.warn('  │  Every request runs as the built-in demo user and all  │');
  console.warn('  │  data is in-memory fixtures. No database is used and   │');
  console.warn('  │  no changes are saved. Do not expose real data here.   │');
  console.warn('  └────────────────────────────────────────────────────────┘');
  console.warn('');
}

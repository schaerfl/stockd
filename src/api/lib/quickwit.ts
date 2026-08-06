// Quickwit integration — optional full-text index that narrows search
// candidates. MySQL stays the source of truth for every field the client
// sees; Quickwit only answers "which item names of this household could match
// this query", and the fuzzy matcher still decides the final ranking.
//
// Quickwit is NEVER required: without QUICKWIT_URL every helper here is a
// no-op / returns null and callers run the pure-SQL search path exactly as
// before. The same happens when Quickwit is unreachable, slow (1500 ms
// timeout) or errors — every call fails soft, logs once per process (never
// per request) and degrades to the SQL fallback. Stale index documents are
// harmless by design: a name that no longer exists in MySQL simply hydrates
// to nothing, which is why there is deliberately no delete path here.

import { DEMO_MODE } from '../demo';

export const QUICKWIT_INDEX = 'stockd_items';

export type QuickwitDoc = {
  doc_id: string;
  household_id: string;
  name: string;
  description: string;
  category_name: string;
};

const REQUEST_TIMEOUT_MS = 1500;

let failureLogged = false;

function logFailure(context: string, err: unknown): void {
  if (failureLogged) return;
  failureLogged = true;
  console.warn(
    `[quickwit] ${context} failed — search degrades to the SQL fallback. Further failures this process are not logged.`,
    err
  );
}

// Read on every call so tests and long-running processes pick up env changes
// without a restart — there is intentionally no cached client state.
export function getQuickwitUrl(): string | null {
  // Demo mode is database-free by design; it must never touch Quickwit either.
  if (DEMO_MODE) return null;
  const url = process.env.QUICKWIT_URL;
  if (!url) return null;
  return url.replace(/\/+$/, '');
}

export async function initQuickwit(): Promise<void> {
  const base = getQuickwitUrl();
  if (!base) return;
  try {
    const res = await fetch(`${base}/api/v1/indexes/${QUICKWIT_INDEX}`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.ok) return;
    if (res.status !== 404) {
      logFailure(`GET index ${QUICKWIT_INDEX}`, new Error(`HTTP ${res.status}`));
      return;
    }
  } catch (err) {
    logFailure(`GET index ${QUICKWIT_INDEX}`, err);
    return;
  }
  try {
    const res = await fetch(`${base}/api/v1/indexes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version: '0.8',
        index_id: QUICKWIT_INDEX,
        doc_mapping: {
          field_mappings: [
            { name: 'doc_id', type: 'text', tokenizer: 'raw', fast: true },
            { name: 'household_id', type: 'text', tokenizer: 'raw' },
            { name: 'name', type: 'text', tokenizer: 'default', record: 'position' },
            { name: 'description', type: 'text', tokenizer: 'default' },
            { name: 'category_name', type: 'text', tokenizer: 'default' },
          ],
        },
        search_settings: { default_search_fields: ['name', 'description', 'category_name'] },
        indexing_settings: { commit_timeout_secs: 5 },
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) logFailure('Create index', new Error(`HTTP ${res.status}`));
  } catch (err) {
    logFailure('Create index', err);
  }
}

// Characters with meaning in Quickwit's query language; stripped from user
// input before it is embedded in a query string.
const QUERY_SYNTAX_CHARS = /[+\-&|!(){}[\]^"~*?:\\/]/g;

export async function quickwitSearchNames(householdId: string, q: string): Promise<string[] | null> {
  const base = getQuickwitUrl();
  if (!base) return null;

  const terms = q
    .split(/\s+/)
    .map((term) => term.toLowerCase().replace(QUERY_SYNTAX_CHARS, ''))
    .filter((term) => term.length > 0)
    .map((term) => `${term}*`);
  // A query with no searchable term would match nothing meaningful; let the
  // caller run the SQL fallback instead.
  if (terms.length === 0) return null;

  const queryString = `household_id:"${householdId}" AND (${terms.join(' OR ')})`;
  try {
    const res = await fetch(
      `${base}/api/v1/${QUICKWIT_INDEX}/search?query=${encodeURIComponent(queryString)}&max_hits=200`,
      { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
    );
    if (!res.ok) {
      logFailure('Search', new Error(`HTTP ${res.status}`));
      return null;
    }
    const body = (await res.json()) as { hits?: Array<{ name?: string }> };
    const names: string[] = [];
    for (const hit of body.hits ?? []) {
      if (hit.name !== undefined && !names.includes(hit.name)) names.push(hit.name);
    }
    return names;
  } catch (err) {
    logFailure('Search', err);
    return null;
  }
}

// Fire-and-forget indexing: callers void the promise so a Quickwit outage can
// never delay or fail a user-facing write.
export async function quickwitIndexItems(docs: QuickwitDoc[]): Promise<void> {
  const base = getQuickwitUrl();
  if (!base || docs.length === 0) return;
  try {
    const res = await fetch(`${base}/api/v1/${QUICKWIT_INDEX}/ingest?commit=auto`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-ndjson' },
      body: docs.map((doc) => JSON.stringify(doc)).join('\n'),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) logFailure('Ingest', new Error(`HTTP ${res.status}`));
  } catch (err) {
    logFailure('Ingest', err);
  }
}

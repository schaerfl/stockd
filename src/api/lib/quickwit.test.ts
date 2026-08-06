import { afterEach, describe, expect, test } from 'bun:test';
import { quickwitSearchNames, quickwitIndexItems, type QuickwitDoc } from './quickwit';

const originalFetch = globalThis.fetch;
const originalUrl = process.env.QUICKWIT_URL;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalUrl === undefined) delete process.env.QUICKWIT_URL;
  else process.env.QUICKWIT_URL = originalUrl;
});

function stubFetch(impl: (input: any, init?: any) => Promise<any>): { calls: { input: any; init?: any }[] } {
  const calls: { input: any; init?: any }[] = [];
  globalThis.fetch = (async (input: any, init?: any) => {
    calls.push({ input, init });
    return impl(input, init);
  }) as typeof fetch;
  return { calls };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function doc(name: string): QuickwitDoc {
  return { doc_id: `h1:${name.toLowerCase()}`, household_id: 'h1', name, description: '', category_name: '' };
}

describe('quickwitSearchNames', () => {
  test('resolves to null and never calls fetch when QUICKWIT_URL is unset', async () => {
    delete process.env.QUICKWIT_URL;
    const stub = stubFetch(async () => jsonResponse(200, { hits: [] }));
    expect(await quickwitSearchNames('h1', 'milk')).toBeNull();
    expect(stub.calls).toHaveLength(0);
  });

  test('returns hit names in order on a 200 response', async () => {
    process.env.QUICKWIT_URL = 'http://quickwit:7280';
    stubFetch(async () => jsonResponse(200, { hits: [{ name: 'Milk' }, { name: 'Oat Milk' }] }));
    expect(await quickwitSearchNames('h1', 'milk')).toEqual(['Milk', 'Oat Milk']);
  });

  test('de-duplicates names', async () => {
    process.env.QUICKWIT_URL = 'http://quickwit:7280';
    stubFetch(async () => jsonResponse(200, { hits: [{ name: 'Milk' }, { name: 'Milk' }, { name: 'Oat Milk' }] }));
    expect(await quickwitSearchNames('h1', 'milk')).toEqual(['Milk', 'Oat Milk']);
  });

  test('returns null on a 500 response', async () => {
    process.env.QUICKWIT_URL = 'http://quickwit:7280';
    stubFetch(async () => jsonResponse(500, { error: 'boom' }));
    expect(await quickwitSearchNames('h1', 'milk')).toBeNull();
  });

  test('returns null when fetch rejects', async () => {
    process.env.QUICKWIT_URL = 'http://quickwit:7280';
    stubFetch(async () => {
      throw new Error('connection refused');
    });
    expect(await quickwitSearchNames('h1', 'milk')).toBeNull();
  });

  test('returns null when fetch rejects with an AbortError', async () => {
    process.env.QUICKWIT_URL = 'http://quickwit:7280';
    stubFetch(async () => {
      throw new DOMException('The operation timed out.', 'AbortError');
    });
    expect(await quickwitSearchNames('h1', 'milk')).toBeNull();
  });

  test('returns null without calling fetch for an empty or syntax-only query', async () => {
    process.env.QUICKWIT_URL = 'http://quickwit:7280';
    const stub = stubFetch(async () => jsonResponse(200, { hits: [] }));
    expect(await quickwitSearchNames('h1', '   ')).toBeNull();
    expect(await quickwitSearchNames('h1', '(*?):')).toBeNull();
    expect(stub.calls).toHaveLength(0);
  });

  test('builds a household-scoped prefix query', async () => {
    process.env.QUICKWIT_URL = 'http://quickwit:7280';
    const stub = stubFetch(async () => jsonResponse(200, { hits: [] }));
    await quickwitSearchNames('house-42', 'Oat Milk');
    expect(stub.calls).toHaveLength(1);
    const url = String(stub.calls[0].input);
    expect(url).toContain('max_hits=200');
    const queryParam = decodeURIComponent(new URL(url).searchParams.get('query') ?? '');
    expect(queryParam).toBe('household_id:"house-42" AND (oat* OR milk*)');
  });
});

describe('quickwitIndexItems', () => {
  test('posts one NDJSON line per document', async () => {
    process.env.QUICKWIT_URL = 'http://quickwit:7280';
    const stub = stubFetch(async () => jsonResponse(200, {}));
    await quickwitIndexItems([doc('Milk'), doc('Bread'), doc('Eggs')]);
    expect(stub.calls).toHaveLength(1);
    const { input, init } = stub.calls[0];
    expect(String(input)).toBe('http://quickwit:7280/api/v1/stockd_items/ingest?commit=auto');
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('application/x-ndjson');
    const lines = String(init.body).split('\n');
    expect(lines).toHaveLength(3);
    expect(lines.map((l) => JSON.parse(l).name)).toEqual(['Milk', 'Bread', 'Eggs']);
  });

  test('makes no request for an empty doc list', async () => {
    process.env.QUICKWIT_URL = 'http://quickwit:7280';
    const stub = stubFetch(async () => jsonResponse(200, {}));
    await quickwitIndexItems([]);
    expect(stub.calls).toHaveLength(0);
  });

  test('does not reject when fetch rejects', async () => {
    process.env.QUICKWIT_URL = 'http://quickwit:7280';
    stubFetch(async () => {
      throw new Error('connection refused');
    });
    await quickwitIndexItems([doc('Milk')]);
  });
});

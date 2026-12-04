// Global behavior: health, static frontend, security headers, CORS, body-size
// limit, malformed JSON, unknown routes, HTTPS listener, request timeout and
// the DDoS guard / global rate limit. Contract: tests/parity/contract/README.md.

import { expect } from 'bun:test';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  CT,
  DB_MODES,
  ParityClient,
  anyNumber,
  expectHeaders,
  expectRawHeaders,
  expectSetCookies,
  jsonHeaders,
  matching,
  redis,
  registerUser,
  UUID_V4_RE,
  newHouseholdUser,
  newUser,
  parity,
  parityDescribe,
  parityTest,
  rawHttp,
  securityHeaders,
  uniqueEmail,
  uniqueIp,
} from './support';

// ---- static-file fixtures -------------------------------------------------

const NO_STORE = {
  'cache-control': 'no-store, no-cache, must-revalidate',
  pragma: 'no-cache',
  expires: '0',
};
const IMMUTABLE = { 'cache-control': 'public, max-age=31536000, immutable' };
const SHORT_CACHE = { 'cache-control': 'public, max-age=3600, must-revalidate' };

// Bun.file responses add `content-disposition: filename="<name>"` for some
// types (webmanifest, .gz). It is an artifact of the Bun stack, not something
// the router sets: for those files it may be absent, but if present it must
// name the file and never say `attachment` (see contract §5). Everywhere else
// it must be absent (the exact header comparison enforces that).
function expectOptionalDisposition(res: { headers: Headers }, path: string) {
  const value = res.headers.get('content-disposition');
  if (value === null) return;
  const name = path.split('/').pop()!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  expect(value).toMatch(new RegExp(`^(inline; )?filename="${name}"$`));
}

function distFile(rel: string): Uint8Array {
  return new Uint8Array(readFileSync(join(parity.distDir, rel)));
}

/** First file in dist/<dir> whose name matches `re`, as a URL path. */
function findDist(dir: string, re: RegExp): string {
  const full = join(parity.distDir, dir);
  const name = existsSync(full) ? readdirSync(full).find((f) => re.test(f)) : undefined;
  if (!name) throw new Error(`no file matching ${re} in ${full} — is dist/ built?`);
  return `/${dir ? `${dir}/` : ''}${name}`;
}

function indexHtml(): Uint8Array {
  return distFile('index.html');
}

function expectIndex(res: { status: number; headers: Headers; bytes: Uint8Array }) {
  expect(res.status).toBe(200);
  expectHeaders(res, { ...securityHeaders(), ...NO_STORE, 'content-type': CT.html });
  expect(res.bytes).toEqual(indexHtml());
}

/** Raw GET for a path fetch would normalise; returns the raw response. */
function rawGet(path: string) {
  return rawHttp(
    `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Forwarded-For: ${uniqueIp()}\r\nConnection: close\r\n\r\n`,
  );
}

const UNAUTHORIZED = { error: 'Unauthorized' };
const NOT_FOUND = { error: 'Not found' };

// ---- health ---------------------------------------------------------------

parityDescribe('GET /health', () => {
  parityTest('200 with status, db and uptime', async () => {
    const res = await new ParityClient().get('/health');
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ status: 'ok', db: 'connected', uptime: anyNumber() });
    expect(res.json.uptime).toBeGreaterThanOrEqual(0);
  });

  parityTest('POST /health is not the health check: it falls through to the SPA index', async () => {
    const res = await new ParityClient().request('POST', '/health', { body: 'x' });
    expectIndex(res);
  });
});

// ---- static frontend ------------------------------------------------------

parityDescribe('static frontend', () => {
  parityTest('GET / serves dist/index.html, never cached', async () => {
    expectIndex(await new ParityClient().get('/'));
  });

  parityTest('GET /index.html serves the same file', async () => {
    expectIndex(await new ParityClient().get('/index.html'));
  });

  parityTest('query strings are ignored for static lookup', async () => {
    expectIndex(await new ParityClient().get('/index.html?v=123'));
  });

  // [description, path resolver, content-type, cache headers, Bun adds content-disposition]
  const files: [string, () => string, string, Record<string, string>, boolean?][] = [
    ['hashed JS asset', () => findDist('assets', /^index-.*\.js$/), CT.js, IMMUTABLE],
    ['hashed CSS asset', () => findDist('assets', /\.css$/), CT.css, IMMUTABLE],
    ['hashed font asset', () => findDist('assets', /\.woff2$/), 'font/woff2', IMMUTABLE],
    ['service worker', () => '/sw.js', CT.js, NO_STORE],
    ['web manifest', () => '/manifest.webmanifest', 'application/manifest+json', NO_STORE, true],
    ['other root JS (workbox)', () => findDist('', /^workbox-.*\.js$/), CT.js, SHORT_CACHE],
    ['SVG icon', () => '/icons/favicon.svg', 'image/svg+xml', SHORT_CACHE],
    ['PNG icon', () => '/icons/icon-192.png', 'image/png', SHORT_CACHE],
    ['WebAssembly', () => findDist('tesseract', /\.wasm$/), 'application/wasm', SHORT_CACHE],
    ['gzip data file (served as-is, no Content-Encoding)', () => '/tesseract/lang/eng.traineddata.gz', 'application/gzip', SHORT_CACHE, true],
  ];
  for (const [what, pathOf, contentType, cache, disposition] of files) {
    parityTest(`${what}: exact bytes, content-type and cache policy`, async () => {
      const path = pathOf();
      const res = await new ParityClient().get(path);
      expect(res.status).toBe(200);
      const expected = { ...securityHeaders(), ...cache, 'content-type': contentType };
      if (disposition) {
        expectHeaders(res, expected, ['content-disposition']);
        expectOptionalDisposition(res, path);
      } else {
        expectHeaders(res, expected);
      }
      expect(res.bytes).toEqual(distFile(path.slice(1)));
    });
  }

  parityTest('SPA fallback: unknown non-API paths serve index.html with no-store', async () => {
    const c = new ParityClient();
    for (const path of ['/lists/abc', '/some/deep/route', '/assets/missing-file.js', '/favicon.ico', '/assets', '/icons/']) {
      expectIndex(await c.get(path));
    }
  });

  parityTest('any method on a non-API path serves the static file (POST /)', async () => {
    expectIndex(await new ParityClient().request('POST', '/', { body: 'ignored' }));
  });

  parityTest('HEAD / answers with the GET headers and no body', async () => {
    const res = await new ParityClient().request('HEAD', '/');
    expect(res.status).toBe(200);
    expectHeaders(res, { ...securityHeaders(), ...NO_STORE, 'content-type': CT.html });
    expect(res.text).toBe('');
  });

  parityTest('path traversal never leaves dist: every attempt gets the SPA index', async () => {
    const html = new TextDecoder().decode(indexHtml());
    for (const path of [
      '/../package.json',
      '/assets/../../package.json',
      '/%2e%2e/package.json',
      '/..%2fpackage.json',
      '/assets/..%2f..%2fpackage.json',
      '/..%5cpackage.json',
    ]) {
      const res = await rawGet(path);
      expect({ path, status: res.status, body: res.body }).toEqual({ path, status: 200, body: html });
      expectRawHeaders(res.headers, { ...securityHeaders(), ...NO_STORE, 'content-type': CT.html });
    }
  });
});

// ---- unknown routes, wrong methods ------------------------------------------

parityDescribe('unknown API routes and wrong methods', () => {
  parityTest('without a session every unmatched /api path is 401 (auth runs before routing)', async () => {
    const c = new ParityClient();
    for (const [method, path] of [
      ['GET', '/api/does-not-exist'],
      ['GET', '/api'],
      ['GET', '/apifoo'],
      ['GET', '/api/auth/login'],
      ['DELETE', '/api/lists'],
    ] as const) {
      const res = await c.request(method, path);
      expect({ method, path, status: res.status, json: res.json }).toEqual({ method, path, status: 401, json: UNAUTHORIZED });
      expectHeaders(res, jsonHeaders());
    }
  });

  parityTest('with a session an unmatched route or method is 404 {"error":"Not found"}', async () => {
    const { client } = await newHouseholdUser();
    for (const [method, path] of [
      ['GET', '/api/does-not-exist'],
      ['GET', '/api'],
      ['GET', '/apifoo'],
      ['GET', '/api/auth/login'],
      ['PUT', '/api/auth/me'],
      ['DELETE', '/api/lists'],
      ['GET', '/api/lists/not-a-uuid'],
      ['GET', '/api/lists/00000000-0000-4000-8000-00000000000G/items'],
    ] as const) {
      const res = await client.request(method, path);
      expect({ method, path, status: res.status, json: res.json }).toEqual({ method, path, status: 404, json: NOT_FOUND });
      expectHeaders(res, jsonHeaders());
    }
  });
}, { modes: DB_MODES });

// ---- security headers ---------------------------------------------------------

parityDescribe('security headers', () => {
  parityTest('present with the same values on JSON, static, error and preflight responses', async () => {
    const c = new ParityClient();
    const health = await c.get('/health');
    expectHeaders(health, jsonHeaders());
    const page = await c.get('/');
    expectHeaders(page, { ...securityHeaders(), ...NO_STORE, 'content-type': CT.html });
    const preflight = await c.request('OPTIONS', '/api/lists');
    expectHeaders(preflight, securityHeaders());
  });

  parityTest('present on 401 and 404 API errors', async () => {
    const anon = await new ParityClient().get('/api/auth/me');
    expect(anon.status).toBe(401);
    expectHeaders(anon, jsonHeaders());
    const { client } = await newUser();
    const missing = await client.get('/api/nope');
    expect(missing.status).toBe(404);
    expectHeaders(missing, jsonHeaders());
  }, { modes: DB_MODES });
});

// ---- CORS -------------------------------------------------------------------------

parityDescribe('CORS', () => {
  const preflightHeaders = (origin: string) => ({
    Origin: origin,
    'Access-Control-Request-Method': 'POST',
    'Access-Control-Request-Headers': 'content-type',
  });

  parityTest('preflight from the allowed origin: 204, empty body, fixed CORS headers', async () => {
    const res = await new ParityClient().request('OPTIONS', '/api/lists', { headers: preflightHeaders(parity.corsOrigin) });
    expect(res.status).toBe(204);
    expect(res.text).toBe('');
    expectHeaders(res, securityHeaders());
  });

  parityTest('preflight from a foreign origin gets the identical answer (origin is never echoed)', async () => {
    const res = await new ParityClient().request('OPTIONS', '/api/lists', { headers: preflightHeaders('https://evil.example') });
    expect(res.status).toBe(204);
    expect(res.text).toBe('');
    expectHeaders(res, securityHeaders());
    expect(res.headers.get('access-control-allow-origin')).toBe(parity.corsOrigin);
  });

  parityTest('OPTIONS on any path, API or not, known or not, is a 204 preflight', async () => {
    const c = new ParityClient();
    for (const path of ['/', '/health', '/api/does-not-exist', '/api/auth/login']) {
      const res = await c.request('OPTIONS', path);
      expect({ path, status: res.status, body: res.text }).toEqual({ path, status: 204, body: '' });
      expectHeaders(res, securityHeaders());
    }
  });

  parityTest('actual requests carry the same CORS headers for allowed, foreign and missing Origin', async () => {
    const c = new ParityClient();
    for (const origin of [parity.corsOrigin, 'https://evil.example', undefined]) {
      const res = await c.get('/health', { headers: origin ? { Origin: origin } : {} });
      expect(res.status).toBe(200);
      expectHeaders(res, jsonHeaders());
    }
  });
});

// ---- body size limit --------------------------------------------------------------

const FORGOT_OK = { ok: true, message: 'If an account exists with that email, a reset link has been sent.' };

/** A forgot-password JSON body padded to exactly `size` bytes (unknown keys are stripped by validation). */
function paddedForgotBody(size: number): string {
  const base = { email: uniqueEmail('nobody'), pad: '' };
  const overhead = JSON.stringify(base).length;
  return JSON.stringify({ ...base, pad: 'a'.repeat(size - overhead) });
}

/** A request body stream (sent with Transfer-Encoding: chunked, no Content-Length). */
function chunked(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(ctrl) {
      for (let i = 0; i < bytes.length; i += 16384) ctrl.enqueue(bytes.subarray(i, i + 16384));
      ctrl.close();
    },
  });
}

parityDescribe('request body size limit (MAX_BODY_BYTES)', () => {
  const TOO_LARGE_HEADERS = { 'content-type': CT.text };

  parityTest('body of exactly MAX_BODY_BYTES passes (Content-Length)', async () => {
    const body = paddedForgotBody(parity.maxBodyBytes);
    expect(body.length).toBe(parity.maxBodyBytes);
    const res = await new ParityClient().request('POST', '/api/auth/forgot-password', {
      body,
      headers: { 'Content-Type': 'application/json' },
    });
    expect(res.status).toBe(200);
    expect(res.json).toEqual(FORGOT_OK);
  });

  parityTest('one byte over is 413 "Payload Too Large", plain text, WITHOUT security headers', async () => {
    const res = await new ParityClient().request('POST', '/api/auth/forgot-password', {
      body: paddedForgotBody(parity.maxBodyBytes + 1),
      headers: { 'Content-Type': 'application/json' },
    });
    expect(res.status).toBe(413);
    expect(res.text).toBe('Payload Too Large');
    expectHeaders(res, TOO_LARGE_HEADERS);
  });

  parityTest('chunked bodies are capped the same way', async () => {
    const c = new ParityClient();
    const ok = await c.request('POST', '/api/auth/forgot-password', {
      body: chunked(paddedForgotBody(parity.maxBodyBytes)),
      headers: { 'Content-Type': 'application/json' },
    });
    expect(ok.status).toBe(200);
    expect(ok.json).toEqual(FORGOT_OK);

    const big = await c.request('POST', '/api/auth/forgot-password', {
      body: chunked(paddedForgotBody(parity.maxBodyBytes + 1)),
      headers: { 'Content-Type': 'application/json' },
    });
    expect(big.status).toBe(413);
    expect(big.text).toBe('Payload Too Large');
    expectHeaders(big, TOO_LARGE_HEADERS);
  });

  parityTest('the limit is checked before authentication, for every non-GET method', async () => {
    const c = new ParityClient();
    const body = 'x'.repeat(parity.maxBodyBytes + 1);
    for (const [method, path] of [
      ['POST', '/api/lists'],
      ['PATCH', '/api/lists/00000000-0000-4000-8000-000000000000'],
      ['PUT', '/api/lists/order'],
      ['DELETE', '/api/does-not-exist'],
    ] as const) {
      const res = await c.request(method, path, { body });
      expect({ method, path, status: res.status, body: res.text }).toEqual({ method, path, status: 413, body: 'Payload Too Large' });
      expectHeaders(res, TOO_LARGE_HEADERS);
    }
  });

  parityTest('avatar and receipt uploads are exempt from the JSON cap', async () => {
    const c = new ParityClient();
    const body = 'x'.repeat(parity.maxBodyBytes + 1);
    for (const path of ['/api/auth/avatar', '/api/receipts']) {
      const res = await c.request('POST', path, { body });
      expect({ path, status: res.status, json: res.json }).toEqual({ path, status: 401, json: UNAUTHORIZED });
      expectHeaders(res, jsonHeaders());
    }
  });

  parityTest('non-API paths are not size-checked', async () => {
    const res = await new ParityClient().request('POST', '/', { body: 'x'.repeat(parity.maxBodyBytes + 1) });
    expectIndex(res);
  });
}, { modes: DB_MODES });

// ---- malformed JSON -----------------------------------------------------------------

parityDescribe('JSON body parsing', () => {
  const INVALID_JSON = { error: 'Invalid JSON' };

  parityTest('malformed JSON is 400 {"error":"Invalid JSON"}', async () => {
    const c = new ParityClient();
    for (const body of ['{bad', '', '{"email": "a@b.c",}', 'null x']) {
      const res = await c.request('POST', '/api/auth/login', { body, headers: { 'Content-Type': 'application/json' } });
      expect({ body, status: res.status, json: res.json }).toEqual({ body, status: 400, json: INVALID_JSON });
      expectHeaders(res, jsonHeaders());
    }
  });

  parityTest('the body is parsed as JSON whatever the Content-Type', async () => {
    const c = new ParityClient();
    for (const contentType of ['text/plain', 'application/x-www-form-urlencoded']) {
      const res = await c.request('POST', '/api/auth/forgot-password', {
        body: JSON.stringify({ email: uniqueEmail('nobody') }),
        headers: { 'Content-Type': contentType },
      });
      expect({ contentType, status: res.status, json: res.json }).toEqual({ contentType, status: 200, json: FORGOT_OK });
    }
  });
}, { modes: DB_MODES });

// ---- HTTPS listener ---------------------------------------------------------------------

parityDescribe('HTTPS listener (port 443, self-signed)', () => {
  parityTest('serves /health identically', async () => {
    const res = await new ParityClient({ tls: true }).get('/health');
    expect(res.status).toBe(200);
    expectHeaders(res, jsonHeaders());
    expect(res.json).toEqual({ status: 'ok', db: 'connected', uptime: anyNumber() });
  });

  parityTest('serves the frontend identically', async () => {
    expectIndex(await new ParityClient({ tls: true }).get('/'));
  });

  parityTest('serves the API identically', async () => {
    const res = await new ParityClient({ tls: true }).get('/api/auth/me');
    expect(res.status).toBe(401);
    expect(res.json).toEqual(UNAUTHORIZED);
    expectHeaders(res, jsonHeaders());
  }, { modes: DB_MODES });

  parityTest('a session created over HTTP is valid over HTTPS (one app, two listeners)', async () => {
    const { client, id } = await newUser();
    const tlsClient = new ParityClient({ ip: client.ip, tls: true });
    tlsClient.cookies.set('session', client.sessionId!);
    const res = await tlsClient.get('/api/auth/me');
    expect(res.status).toBe(200);
    expect(res.json.id).toBe(id);
  }, { modes: DB_MODES });
});

// ---- session cookie -----------------------------------------------------------------------

parityDescribe('session cookie', () => {
  parityTest('login sets session=<uuid> with HttpOnly, SameSite=Lax, Secure (production), Path=/, Max-Age from SESSION_MAX_AGE_DAYS', async () => {
    const u = await registerUser();
    const res = await u.client.post('/api/auth/login', { email: u.email, password: u.password });
    expect(res.status).toBe(200);
    expectSetCookies(res, [
      matching(new RegExp(`^session=${UUID_V4_RE.source.slice(1, -1)}; HttpOnly; SameSite=Lax; Secure; Path=/; Max-Age=${parity.sessionMaxAgeDays * 86400}$`)),
    ]);
  });

  parityTest('logout clears it with SameSite=Strict and Max-Age=0', async () => {
    const { client } = await newUser();
    const res = await client.post('/api/auth/logout');
    expect(res.status).toBe(200);
    expectSetCookies(res, ['session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0']);
    expect(client.sessionId).toBeUndefined();
  });
}, { modes: DB_MODES });

// ---- request timeout ----------------------------------------------------------------------

parityDescribe('request timeout (REQUEST_TIMEOUT_MS)', () => {
  parityTest(
    'an API handler still waiting for its body after REQUEST_TIMEOUT_MS answers 408 "Request Timeout"',
    async () => {
      // Content-Length promises 64 bytes; only 1 is sent, so the login handler
      // blocks reading the body until the router's timeout fires.
      const started = Date.now();
      const res = await rawHttp(
        'POST /api/auth/login HTTP/1.1\r\n' +
          'Host: 127.0.0.1\r\n' +
          `X-Forwarded-For: ${uniqueIp()}\r\n` +
          'Content-Type: application/json\r\n' +
          'Content-Length: 64\r\n' +
          '\r\n' +
          '{',
        { timeoutMs: parity.requestTimeoutMs + 8000 },
      );
      const elapsed = Date.now() - started;
      expect(res.status).toBe(408);
      expect(res.body).toBe('Request Timeout');
      // Quirk: application/octet-stream, not text/plain (see contract, "Quirks").
      expectRawHeaders(res.headers, { ...securityHeaders(), 'content-type': CT.octet });
      // Both bounds: the server must use REQUEST_TIMEOUT_MS (3000 in run.sh),
      // not its 10 s default.
      expect(elapsed).toBeGreaterThanOrEqual(parity.requestTimeoutMs - 250);
      expect(elapsed).toBeLessThan(parity.requestTimeoutMs + 1500);
    },
    { timeout: parity.requestTimeoutMs + 10000 },
  );
}, { modes: DB_MODES });

// ---- DDoS guard / global rate limit -------------------------------------------------------

parityDescribe('DDoS guard (RATE_LIMIT_RPS requests per IP per 60 s window)', () => {
  const TOO_MANY = 'Too Many Requests';

  /** Send `n` preflights (the cheapest request) with `headers` (which carry the client IP); return the statuses. */
  async function burst(n: number, headers: Record<string, string | null>): Promise<number[]> {
    const c = new ParityClient();
    const statuses: number[] = [];
    for (let i = 0; i < n; i += 20) {
      const batch = Array.from({ length: Math.min(20, n - i) }, () =>
        c.request('OPTIONS', '/health', { headers }).then((r) => r.status),
      );
      statuses.push(...(await Promise.all(batch)));
    }
    return statuses;
  }

  function retryAfterWithinBlock(value: string | null) {
    const n = Number(value);
    expect(Number.isInteger(n)).toBe(true);
    expect(n).toBeGreaterThanOrEqual(parity.rateLimitBlockSecs - 3);
    expect(n).toBeLessThanOrEqual(parity.rateLimitBlockSecs);
  }

  parityTest(
    'request RATE_LIMIT_RPS+1 is blocked with 429, the block covers every path, other IPs are unaffected',
    async () => {
      const ip = uniqueIp();
      const statuses = await burst(parity.rateLimitRps, { 'X-Forwarded-For': ip });
      expect(statuses).toEqual(Array(parity.rateLimitRps).fill(204));

      const c = new ParityClient({ ip });
      const tripped = await c.get('/health');
      expect(tripped.status).toBe(429);
      expect(tripped.text).toBe(TOO_MANY);
      expectHeaders(tripped, { 'content-type': CT.text, 'retry-after': String(parity.rateLimitBlockSecs) });

      for (const [method, path] of [
        ['GET', '/'],
        ['GET', '/api/auth/me'],
        ['POST', '/api/auth/login'],
        ['OPTIONS', '/api/lists'],
      ] as const) {
        const res = await c.request(method, path);
        expect({ method, path, status: res.status, body: res.text }).toEqual({ method, path, status: 429, body: TOO_MANY });
        expectHeaders(res, { 'content-type': CT.text, 'retry-after': expect.stringMatching(/^\d+$/) });
        retryAfterWithinBlock(res.headers.get('retry-after'));
      }

      // Over TLS too: the limiter is shared by both listeners.
      const viaTls = await new ParityClient({ ip, tls: true }).get('/health');
      expect(viaTls.status).toBe(429);

      const other = await new ParityClient().get('/health');
      expect(other.status).toBe(200);
    },
    { timeout: 30000 },
  );

  parityTest('with Redis, the window counter is rl:<ip> with a 60 s expiry', async () => {
    const ip = uniqueIp();
    const c = new ParityClient({ ip });
    expect((await c.get('/health')).status).toBe(200);
    expect((await c.get('/health')).status).toBe(200);
    expect(await redis().get(`rl:${ip}`)).toBe('2');
    const ttl = await redis().ttl(`rl:${ip}`);
    expect(ttl).toBeGreaterThan(55);
    expect(ttl).toBeLessThanOrEqual(60);
    expect(await redis().exists(`block:${ip}`)).toBe(false);
  }, { modes: ['redis'] });

  parityTest(
    'behind a trusted proxy the client IP is the rightmost untrusted X-Forwarded-For entry (changed 2026-12)',
    async () => {
      // The test client connects from loopback, which run.sh trusts
      // (TRUSTED_PROXIES). A client-supplied entry in front of the real one
      // does not change who is counted.
      const ip = uniqueIp();
      const spoofed = uniqueIp();
      const statuses = await burst(parity.rateLimitRps, { 'X-Forwarded-For': `${spoofed}, ${ip}` });
      expect(statuses).toEqual(Array(parity.rateLimitRps).fill(204));

      const blocked = await new ParityClient({ ip }).get('/health');
      expect(blocked.status).toBe(429);
      const viaSpoofed = await new ParityClient({ ip: spoofed }).get('/health');
      expect(viaSpoofed.status).toBe(200);
      // A trusted hop after the client is skipped.
      const viaTrustedHop = await new ParityClient().get('/health', { headers: { 'X-Forwarded-For': `${ip}, 127.0.0.1` } });
      expect(viaTrustedHop.status).toBe(429);
    },
    { timeout: 30000 },
  );

  parityTest(
    'without X-Forwarded-For the client IP is X-Real-IP',
    async () => {
      const ip = uniqueIp();
      const realIpOnly = { 'X-Forwarded-For': null, 'X-Real-IP': ip };
      const statuses = await burst(parity.rateLimitRps, realIpOnly);
      expect(statuses).toEqual(Array(parity.rateLimitRps).fill(204));
      const viaRealIp = await new ParityClient().get('/health', { headers: realIpOnly });
      expect(viaRealIp.status).toBe(429);
      // The same address via X-Forwarded-For is the same client.
      const viaXff = await new ParityClient({ ip }).get('/health');
      expect(viaXff.status).toBe(429);
    },
    { timeout: 30000 },
  );
});

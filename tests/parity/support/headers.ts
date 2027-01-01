// Exact header assertions.
//
// expectHeaders() compares the *complete* response header set against an
// expected object, minus the headers an HTTP stack computes on its own (see
// STACK_HEADERS). An unexpected extra header fails the test just like a
// missing or different one. Set-Cookie is excluded here; assert it with
// expectSetCookies() / res.setCookies.

import { expect } from 'bun:test';
import { parity } from './env';

/**
 * Headers that any HTTP server stack generates or rewrites by itself. They are
 * not part of the contract and are never compared:
 *   date, content-length, connection, keep-alive, transfer-encoding.
 */
export const STACK_HEADERS = ['date', 'content-length', 'connection', 'keep-alive', 'transfer-encoding'] as const;

/**
 * The headers the router adds to every response that goes through it
 * (API, static, health, preflight, 404, 401, 408, 500). NOT added to the
 * DDoS 429 and the 413 body-size rejection.
 */
export function securityHeaders(): Record<string, string> {
  return {
    'content-security-policy':
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' wss:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; worker-src 'self' blob:",
    'x-frame-options': 'DENY',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'permissions-policy': 'camera=(self), microphone=(), geolocation=()',
    'access-control-allow-origin': parity.corsOrigin,
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers': 'Content-Type',
    'access-control-allow-credentials': 'true',
  };
}

/** Exact Content-Type values the backend emits. */
export const CT = {
  json: 'application/json;charset=utf-8',
  text: 'text/plain;charset=utf-8',
  html: 'text/html;charset=utf-8',
  js: 'text/javascript;charset=utf-8',
  css: 'text/css;charset=utf-8',
  /**
   * Plain-string responses that pass through the router's header wrapper
   * (408 timeout, avatar 404) lose their implicit text/plain type: Bun
   * re-wraps the body as a stream and sends application/octet-stream.
   */
  octet: 'application/octet-stream',
} as const;

/** securityHeaders() + `{ 'content-type': application/json;charset=utf-8 }` + extra. */
export function jsonHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { ...securityHeaders(), 'content-type': CT.json, ...extra };
}

/** Response headers as a plain object: lower-case names, stack headers and set-cookie removed. */
export function headerObject(headers: Headers, ignore: readonly string[] = []): Record<string, string> {
  const skip = new Set<string>([...STACK_HEADERS, 'set-cookie', ...ignore.map((h) => h.toLowerCase())]);
  const out: Record<string, string> = {};
  headers.forEach((value, name) => {
    const k = name.toLowerCase();
    if (!skip.has(k)) out[k] = value;
  });
  return out;
}

/**
 * Assert the complete header set (minus STACK_HEADERS, set-cookie and
 * `ignore`). Keys of `expected` must be lower-case. Values are compared
 * exactly; asymmetric matchers (expect.stringMatching …) are allowed.
 */
export function expectHeaders(
  res: { headers: Headers },
  expected: Record<string, unknown>,
  ignore: readonly string[] = [],
): void {
  expect(headerObject(res.headers, ignore) as unknown).toEqual(expected);
}

/** Assert the exact list of Set-Cookie lines (order matters). Matchers allowed. */
export function expectSetCookies(res: { setCookies: string[] }, expected: unknown[]): void {
  expect(res.setCookies as unknown[]).toEqual(expected);
}

/** Like expectHeaders() for a rawHttp() response (header object with lower-case keys). */
export function expectRawHeaders(
  headers: Record<string, string>,
  expected: Record<string, unknown>,
  ignore: readonly string[] = [],
): void {
  const skip = new Set<string>([...STACK_HEADERS, 'set-cookie', ...ignore.map((h) => h.toLowerCase())]);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) if (!skip.has(k)) out[k] = v;
  expect(out as unknown).toEqual(expected);
}

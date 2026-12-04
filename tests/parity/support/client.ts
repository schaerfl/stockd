// HTTP client for the parity suite: one ParityClient = one simulated browser
// (its own cookie jar and its own client IP).
//
// Client IP isolation: the backend keys the DDoS guard, the global rate limit,
// the login lockout (login_log.ip_address) and the per-IP WebSocket cap on the
// client IP, which it takes from the first X-Forwarded-For entry (then
// X-Real-IP, then the literal 127.0.0.1). Every ParityClient sends a unique
// X-Forwarded-For address so tests never share limiter state.

import { parity } from './env';

// ---- client IPs ----------------------------------------------------------

// Addresses come from 10.0.0.0/8. A random start per test process plus a
// counter makes them unique within a process (one `bun test` run) and very
// unlikely to collide across `--parallel` workers.
let ipCounter = Math.floor(Math.random() * 0xfff000);

/** A fresh client IP that no other client in this run uses. */
export function uniqueIp(): string {
  ipCounter = (ipCounter + 1) % 0xffffff;
  const n = ipCounter + 1; // never 10.0.0.0
  return `10.${(n >> 16) & 0xff}.${(n >> 8) & 0xff}.${n & 0xff}`;
}

// ---- responses -----------------------------------------------------------

export interface ParityResponse {
  status: number;
  /** Response headers exactly as received (no decompression, no redirects). */
  headers: Headers;
  /** Raw body bytes. */
  bytes: Uint8Array;
  /** Body decoded as UTF-8. */
  text: string;
  /** Parsed JSON body, or undefined if the body is not valid JSON. */
  json: any;
  /** Every Set-Cookie header line, in order. */
  setCookies: string[];
}

async function toParityResponse(res: Response): Promise<ParityResponse> {
  const bytes = new Uint8Array(await res.arrayBuffer());
  const text = new TextDecoder().decode(bytes);
  let json: unknown = undefined;
  if (text.length > 0) {
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
  }
  return { status: res.status, headers: res.headers, bytes, text, json, setCookies: res.headers.getSetCookie() };
}

// ---- cookie jar ----------------------------------------------------------

/** Parsed Set-Cookie line: name, value and lower-cased attributes. */
export interface SetCookie {
  name: string;
  value: string;
  /** Attribute name (lower-case) → value ('' for flags like HttpOnly). */
  attributes: Record<string, string>;
}

export function parseSetCookie(line: string): SetCookie {
  const [pair, ...attrs] = line.split(';');
  const eq = pair.indexOf('=');
  const name = (eq === -1 ? pair : pair.slice(0, eq)).trim();
  const value = eq === -1 ? '' : pair.slice(eq + 1).trim();
  const attributes: Record<string, string> = {};
  for (const a of attrs) {
    const t = a.trim();
    if (!t) continue;
    const i = t.indexOf('=');
    if (i === -1) attributes[t.toLowerCase()] = '';
    else attributes[t.slice(0, i).trim().toLowerCase()] = t.slice(i + 1).trim();
  }
  return { name, value, attributes };
}

// ---- client --------------------------------------------------------------

export interface RequestOptions {
  /** JSON body; sets Content-Type: application/json. */
  json?: unknown;
  /** Raw body (string, bytes, FormData, Blob, stream). Mutually exclusive with json. */
  body?: BodyInit;
  /**
   * Extra request headers. They override the defaults; `null` removes a
   * default (e.g. `{ 'X-Forwarded-For': null }` to send no forwarded IP).
   */
  headers?: Record<string, string | null>;
  /** Send the jar's cookies (default true) and store Set-Cookie (default true). */
  cookies?: boolean;
  /** Use the HTTPS listener instead of plain HTTP. */
  tls?: boolean;
}

export interface ClientOptions {
  /** Client IP sent as X-Forwarded-For (default: uniqueIp()). */
  ip?: string;
  /** Talk to the TLS listener by default. */
  tls?: boolean;
}

/**
 * A simulated browser. Requests go to PARITY_BASE_URL (or PARITY_TLS_URL with
 * `tls`), never follow redirects, never decompress, and carry
 * `X-Forwarded-For: <this.ip>` plus the jar's cookies.
 */
export class ParityClient {
  readonly ip: string;
  readonly tls: boolean;
  /** Cookie name → value. Path/Domain/Secure are not modelled (the backend only sets Path=/). */
  readonly cookies = new Map<string, string>();

  constructor(opts: ClientOptions = {}) {
    this.ip = opts.ip ?? uniqueIp();
    this.tls = opts.tls ?? false;
  }

  /** Value of the `session` cookie, if the jar holds one. */
  get sessionId(): string | undefined {
    return this.cookies.get('session');
  }

  cookieHeader(): string | undefined {
    if (this.cookies.size === 0) return undefined;
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  /** Apply Set-Cookie lines: store, or delete on Max-Age<=0 / past Expires / empty value. */
  storeCookies(lines: string[]): void {
    for (const line of lines) {
      const c = parseSetCookie(line);
      const maxAge = c.attributes['max-age'];
      const expires = c.attributes['expires'];
      const expired =
        (maxAge !== undefined && Number(maxAge) <= 0) ||
        (expires !== undefined && Date.parse(expires) <= Date.now());
      if (expired || c.value === '') this.cookies.delete(c.name);
      else this.cookies.set(c.name, c.value);
    }
  }

  url(path: string, tls = this.tls): string {
    return (tls ? parity.tlsUrl : parity.baseUrl) + path;
  }

  async request(method: string, path: string, opts: RequestOptions = {}): Promise<ParityResponse> {
    const useCookies = opts.cookies ?? true;
    const headers: Record<string, string> = {
      'X-Forwarded-For': this.ip,
      // Browser-like; with decompress:false a compressing server shows up as
      // a Content-Encoding header and compressed bytes.
      'Accept-Encoding': 'gzip, deflate, br',
    };
    let body: BodyInit | undefined = opts.body;
    if (opts.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.json);
    }
    const cookie = useCookies ? this.cookieHeader() : undefined;
    if (cookie) headers['Cookie'] = cookie;
    for (const [name, value] of Object.entries(opts.headers ?? {})) {
      // Header names are case-insensitive: drop any default spelled differently.
      for (const k of Object.keys(headers)) if (k.toLowerCase() === name.toLowerCase()) delete headers[k];
      if (value !== null) headers[name] = value;
    }

    const res = await fetch(this.url(path, opts.tls), {
      method,
      headers,
      body,
      redirect: 'manual',
      decompress: false,
      tls: { rejectUnauthorized: false },
    } as RequestInit);
    const out = await toParityResponse(res);
    if (useCookies) this.storeCookies(out.setCookies);
    return out;
  }

  get(path: string, opts?: RequestOptions) { return this.request('GET', path, opts); }
  post(path: string, json?: unknown, opts?: RequestOptions) { return this.request('POST', path, { ...opts, json }); }
  put(path: string, json?: unknown, opts?: RequestOptions) { return this.request('PUT', path, { ...opts, json }); }
  patch(path: string, json?: unknown, opts?: RequestOptions) { return this.request('PATCH', path, { ...opts, json }); }
  delete(path: string, json?: unknown, opts?: RequestOptions) { return this.request('DELETE', path, { ...opts, json }); }
}

// ---- raw HTTP/1.1 --------------------------------------------------------

export interface RawResponse {
  status: number;
  /** Header name (lower-case) → value; repeated headers joined with ', '. */
  headers: Record<string, string>;
  body: string;
}

/**
 * Send raw bytes to the plain-HTTP listener and read one response. For cases
 * fetch cannot express (a body that stalls mid-way, malformed framing).
 * `request` is written as-is; nothing is added. Resolves once a complete
 * response has arrived (Content-Length, chunked, read-until-close, or headers
 * only for 101/204/304), rejects after `timeoutMs`. The socket is closed
 * afterwards.
 */
export async function rawHttp(request: string, opts: { timeoutMs?: number } = {}): Promise<RawResponse> {
  const url = new URL(parity.baseUrl);
  const port = Number(url.port || 80);
  const timeoutMs = opts.timeoutMs ?? 15000;
  let buf = Buffer.alloc(0);
  let closing = false;

  return await new Promise<RawResponse>((resolve, reject) => {
    let settled = false;
    let sock: { end(): void } | undefined;
    const finish = (err: Error | null, value?: RawResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { sock?.end(); } catch {}
      if (err) reject(err);
      else resolve(value!);
    };
    const timer = setTimeout(() => finish(new Error(`rawHttp: no complete response within ${timeoutMs} ms`)), timeoutMs);

    const tryParse = () => {
      const sep = buf.indexOf('\r\n\r\n');
      if (sep === -1) return;
      const head = buf.subarray(0, sep).toString('latin1').split('\r\n');
      const status = Number(head[0].split(' ')[1]);
      const headers: Record<string, string> = {};
      for (const line of head.slice(1)) {
        const i = line.indexOf(':');
        const k = line.slice(0, i).trim().toLowerCase();
        const v = line.slice(i + 1).trim();
        headers[k] = headers[k] === undefined ? v : `${headers[k]}, ${v}`;
      }
      const rest = buf.subarray(sep + 4);
      if (status === 101 || status === 204 || status === 304) {
        finish(null, { status, headers, body: '' });
      } else if (headers['content-length'] !== undefined) {
        const len = Number(headers['content-length']);
        if (rest.length >= len) finish(null, { status, headers, body: rest.subarray(0, len).toString('utf8') });
      } else if ((headers['transfer-encoding'] ?? '').toLowerCase().includes('chunked')) {
        let pos = 0;
        const parts: Buffer[] = [];
        while (true) {
          const lineEnd = rest.indexOf('\r\n', pos);
          if (lineEnd === -1) return;
          const size = parseInt(rest.subarray(pos, lineEnd).toString('latin1'), 16);
          if (Number.isNaN(size)) return finish(new Error('rawHttp: bad chunk size'));
          if (size === 0) return finish(null, { status, headers, body: Buffer.concat(parts).toString('utf8') });
          if (rest.length < lineEnd + 2 + size + 2) return;
          parts.push(rest.subarray(lineEnd + 2, lineEnd + 2 + size));
          pos = lineEnd + 2 + size + 2;
        }
      } else if (closing) {
        // No framing: the body runs until the server closes the connection.
        finish(null, { status, headers, body: rest.toString('utf8') });
      }
    };

    Bun.connect({
      hostname: url.hostname,
      port,
      socket: {
        open(s) {
          sock = s;
          s.write(request);
        },
        data(_s, chunk) {
          buf = Buffer.concat([buf, Buffer.from(chunk)]);
          tryParse();
        },
        close() {
          closing = true;
          tryParse();
          finish(new Error('rawHttp: connection closed before a complete response'));
        },
        error(_s, err) {
          finish(err);
        },
      },
    }).catch((err) => finish(err));
  });
}

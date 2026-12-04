// WebSocket helpers for /api/ws.
//
// openWs() opens a real WebSocket as a ParityClient (its cookies and its
// X-Forwarded-For IP) and buffers incoming messages so tests can await them
// in order. A refused upgrade (401/429/503) cannot be observed through the
// WebSocket API; use wsUpgradeRaw() to see the exact HTTP response.

import { parity } from './env';
import { rawHttp, type ParityClient, type RawResponse } from './client';

export interface WsConnection {
  ws: WebSocket;
  /** Next message (parsed JSON if possible, else the raw string). Rejects after timeoutMs (default 3000). */
  next(timeoutMs?: number): Promise<any>;
  /** Resolve once no message arrives for `quietMs` (default 300); returns what did arrive. */
  drain(quietMs?: number): Promise<any[]>;
  /** Close and wait for the close event. */
  close(): Promise<void>;
  /** Resolves with the close code once the server or client closes. */
  closed: Promise<number>;
}

function parse(data: unknown): any {
  const s = typeof data === 'string' ? data : new TextDecoder().decode(data as ArrayBuffer);
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

/** Open /api/ws as `client`. Rejects if the connection does not open within timeoutMs. */
export async function openWs(client: ParityClient, opts: { tls?: boolean; timeoutMs?: number } = {}): Promise<WsConnection> {
  const base = (opts.tls ?? client.tls) ? parity.tlsUrl.replace(/^https/, 'wss') : parity.baseUrl.replace(/^http/, 'ws');
  const headers: Record<string, string> = { 'X-Forwarded-For': client.ip };
  const cookie = client.cookieHeader();
  if (cookie) headers['Cookie'] = cookie;
  // Bun extension: headers and tls options on the WebSocket constructor.
  const ws = new WebSocket(`${base}/api/ws`, { headers, tls: { rejectUnauthorized: false } } as any);

  const queue: any[] = [];
  const waiters: ((v: any) => void)[] = [];
  ws.addEventListener('message', (ev) => {
    const msg = parse(ev.data);
    const w = waiters.shift();
    if (w) w(msg);
    else queue.push(msg);
  });
  const closed = new Promise<number>((resolve) => ws.addEventListener('close', (ev) => resolve(ev.code)));

  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('openWs: no open event')), opts.timeoutMs ?? 3000);
    ws.addEventListener('open', () => { clearTimeout(t); resolve(); });
    ws.addEventListener('error', () => { clearTimeout(t); reject(new Error('openWs: connection failed (upgrade refused?)')); });
  });

  const next = (timeoutMs = 3000) =>
    new Promise<any>((resolve, reject) => {
      if (queue.length > 0) return resolve(queue.shift());
      const t = setTimeout(() => {
        const i = waiters.indexOf(w);
        if (i !== -1) waiters.splice(i, 1);
        reject(new Error(`WsConnection.next: no message within ${timeoutMs} ms`));
      }, timeoutMs);
      const w = (v: any) => { clearTimeout(t); resolve(v); };
      waiters.push(w);
    });

  return {
    ws,
    next,
    async drain(quietMs = 300) {
      const out: any[] = [];
      while (true) {
        try {
          out.push(await next(quietMs));
        } catch {
          return out;
        }
      }
    },
    async close() {
      if (ws.readyState !== WebSocket.CLOSED) ws.close();
      await closed;
    },
    closed,
  };
}

/**
 * Send a WebSocket upgrade request for /api/ws over raw HTTP as `client` and
 * return the server's HTTP answer (101 on success, else e.g. 401/429/503).
 * On 101 the socket is closed right away.
 */
export async function wsUpgradeRaw(client: ParityClient): Promise<RawResponse> {
  const lines = [
    'GET /api/ws HTTP/1.1',
    `Host: ${new URL(parity.baseUrl).host}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
    'Sec-WebSocket-Version: 13',
    `Sec-WebSocket-Key: ${Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64')}`,
    `X-Forwarded-For: ${client.ip}`,
  ];
  const cookie = client.cookieHeader();
  if (cookie) lines.push(`Cookie: ${cookie}`);
  return rawHttp(lines.join('\r\n') + '\r\n\r\n');
}

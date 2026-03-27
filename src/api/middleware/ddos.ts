const WINDOW_MS = 60_000;
const MAX_RPS = Number(process.env.RATE_LIMIT_RPS ?? 200);
const BLOCK_SECS = Number(process.env.RATE_LIMIT_BLOCK_SECS ?? 30);

const connectionCounts = new Map<string, { count: number; windowStart: number }>();
const blocked = new Map<string, number>();

// Clean up stale entries every 10 minutes
setInterval(() => {
  const now = Date.now();
  for (const [ip, until] of blocked) {
    if (now >= until) blocked.delete(ip);
  }
  for (const [ip, entry] of connectionCounts) {
    if (now - entry.windowStart > WINDOW_MS * 2) connectionCounts.delete(ip);
  }
}, 600_000);

export function getClientIP(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  const real = req.headers.get('x-real-ip');
  if (real) return real;
  return '127.0.0.1';
}

export function ddosGuard(req: Request): Response | null {
  const ip = getClientIP(req);
  const now = Date.now();

  const blockUntil = blocked.get(ip);
  if (blockUntil && now < blockUntil) {
    return new Response('Too Many Requests', {
      status: 429,
      headers: { 'Retry-After': String(Math.ceil((blockUntil - now) / 1000)) },
    });
  }

  const entry = connectionCounts.get(ip) ?? { count: 0, windowStart: now };
  if (now - entry.windowStart > WINDOW_MS) {
    entry.count = 1;
    entry.windowStart = now;
  } else {
    entry.count++;
  }
  connectionCounts.set(ip, entry);

  if (entry.count > MAX_RPS) {
    blocked.set(ip, now + BLOCK_SECS * 1000);
    connectionCounts.delete(ip);
    return new Response('Too Many Requests', {
      status: 429,
      headers: { 'Retry-After': String(BLOCK_SECS) },
    });
  }

  return null;
}

const MAX_BODY_BYTES = Number(process.env.MAX_BODY_BYTES ?? 65536);

export async function bodySizeGuard(req: Request): Promise<Response | null> {
  const contentLength = Number(req.headers.get('content-length') ?? 0);
  if (contentLength > MAX_BODY_BYTES) {
    return new Response('Payload Too Large', { status: 413 });
  }

  // Stream-cap for chunked transfers without Content-Length
  if (!req.headers.get('content-length') && req.body) {
    const reader = req.body.getReader();
    let totalBytes = 0;
    const chunks: Uint8Array[] = [];

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_BODY_BYTES) {
        reader.cancel();
        return new Response('Payload Too Large', { status: 413 });
      }
      chunks.push(value);
    }
  }

  return null;
}

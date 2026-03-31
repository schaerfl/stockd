import { readFileSync } from 'fs';
import { router } from './router';
import { runMigrations } from './db/migrate';
import { wsHandler, canUpgrade, trackWsConnect } from './routes/ws';
import { getSessionUser } from './middleware/auth';
import { getClientIP } from './middleware/ddos';
import { generateSelfSignedCert } from './lib/selfSigned';

function loadTLS(): { cert: string | Buffer; key: string | Buffer } {
  const certPath = process.env.TLS_CERT_PATH;
  const keyPath = process.env.TLS_KEY_PATH;

  if (certPath && keyPath) {
    try {
      return { cert: readFileSync(certPath), key: readFileSync(keyPath) };
    } catch (err) {
      console.warn('[TLS] Failed to load certs from provided paths:', err);
    }
  }

  console.warn('[TLS] TLS_CERT_PATH / TLS_KEY_PATH not set — generating self-signed cert.');
  console.warn('[TLS] For production: mount a real cert and set TLS_CERT_PATH + TLS_KEY_PATH.');
  return generateSelfSignedCert();
}

const serverOptions = {
  websocket: {
    ...wsHandler,
    close(ws: any) {
      wsHandler.close(ws);
    },
  },
};

function handleRequest(req: Request, server: any): Response | Promise<Response> {
  const url = new URL(req.url);

  // WebSocket upgrade
  if (url.pathname === '/api/ws') {
    const ip = getClientIP(req);
    if (!canUpgrade(ip)) {
      return new Response('Too many connections', { status: 429 });
    }

    return (async () => {
      const user = await getSessionUser(req);
      if (!user || !user.household_id) {
        return new Response('Unauthorized', { status: 401 });
      }
      const upgraded = server.upgrade(req, {
        data: { userId: user.id, householdId: user.household_id, ip },
      });
      if (upgraded) {
        trackWsConnect(ip);
        return undefined as unknown as Response;
      }
      return new Response('WebSocket upgrade failed', { status: 500 });
    })();
  }

  return router(req);
}

async function start() {
  try {
    await runMigrations();
  } catch (err) {
    console.error('[startup] Migration failed:', err);
    console.warn('[startup] Continuing without DB — migrations will retry on first request');
  }

  const tls = loadTLS();

  // HTTPS on 443
  Bun.serve({
    port: 443,
    tls,
    fetch: handleRequest,
    ...serverOptions,
  });
  console.log('[stockd] HTTPS server running on https://localhost:443');

  // HTTP on 80 (plain, no redirect — serves the full app)
  Bun.serve({
    port: 80,
    fetch: handleRequest,
    ...serverOptions,
  });
  console.log('[stockd] HTTP server running on http://localhost:80');
}

start();

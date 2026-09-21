import { readFileSync } from 'fs';
import { router } from './router';
import { runMigrations } from './db/migrate';
import { wsHandler, canUpgrade, trackWsConnect, initRedisPubSub } from './routes/ws';
import { initQuickwit } from './lib/quickwit';
import { getSessionUser } from './middleware/auth';
import { getClientIP } from './middleware/ddos';
import { generateSelfSignedCert } from './lib/selfSigned';
import { DEMO_MODE, logDemoBanner } from './demo';
import { startCleanupJob } from './lib/cleanup';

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
    return (async () => {
      const ip = getClientIP(req);
      if (!(await canUpgrade(ip))) {
        return new Response('Too many connections', { status: 429 });
      }

      // Live updates need a session lookup, which needs the database. Demo mode
      // has neither, so the upgrade is refused and the client falls back to
      // plain polling instead of erroring on every reconnect.
      if (DEMO_MODE) {
        return new Response('WebSocket disabled in demo mode', { status: 503 });
      }

      const user = await getSessionUser(req);
      if (!user || !user.household_id) {
        return new Response('Unauthorized', { status: 401 });
      }
      const upgraded = server.upgrade(req, {
        data: { userId: user.id, householdId: user.household_id, ip },
      });
      if (upgraded) {
        await trackWsConnect(ip);
        return undefined as unknown as Response;
      }
      return new Response('WebSocket upgrade failed', { status: 500 });
    })();
  }

  return router(req);
}

async function start() {
  if (DEMO_MODE) {
    // No migrations: demo mode never touches the database.
    logDemoBanner();
  } else {
    try {
      await runMigrations();
      startCleanupJob();
    } catch (err) {
      console.error('[startup] Migration failed:', err);
      console.warn('[startup] Continuing without DB — migrations will retry on first request');
    }
  }

  // Cross-pod WebSocket bridge. No-op without REDIS_URL and in demo mode
  // (getRedis() returns null in both cases).
  await initRedisPubSub();

  // Optional search index. No-op without QUICKWIT_URL — no connection
  // attempt, no log line.
  await initQuickwit();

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

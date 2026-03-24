import { readFileSync } from 'fs';
import { router } from './router';
import { runMigrations } from './db/migrate';
import { wsHandler, canUpgrade, trackWsConnect, trackWsDisconnect } from './routes/ws';
import { getSessionUser } from './middleware/auth';
import { getClientIP } from './middleware/ddos';

function loadTLS() {
  const certPath = process.env.TLS_CERT_PATH;
  const keyPath = process.env.TLS_KEY_PATH;

  if (certPath && keyPath) {
    try {
      return { cert: readFileSync(certPath), key: readFileSync(keyPath) };
    } catch (err) {
      console.warn('[TLS] Failed to load certs:', err);
    }
  }

  console.warn('[TLS] No certs provided — running without TLS (dev mode).');
  return undefined;
}

async function start() {
  // Run migrations
  try {
    await runMigrations();
  } catch (err) {
    console.error('[startup] Migration failed:', err);
    console.warn('[startup] Continuing without DB — migrations will retry on first request');
  }

  const port = Number(process.env.PORT ?? 3000);
  const tls = loadTLS();

  const server = Bun.serve({
    port,
    tls,
    fetch(req, server) {
      const url = new URL(req.url);

      // WebSocket upgrade
      if (url.pathname === '/api/ws') {
        const ip = getClientIP(req);
        if (!canUpgrade(ip)) {
          return new Response('Too many connections', { status: 429 });
        }

        // We'll validate session async and upgrade
        return (async () => {
          const user = await getSessionUser(req);
          if (!user || !user.household_id) {
            return new Response('Unauthorized', { status: 401 });
          }
          const upgraded = server.upgrade(req, {
            data: { userId: user.id, householdId: user.household_id },
          });
          if (upgraded) {
            trackWsConnect(ip);
            return undefined as unknown as Response;
          }
          return new Response('WebSocket upgrade failed', { status: 500 });
        })();
      }

      return router(req);
    },
    websocket: {
      ...wsHandler,
      close(ws) {
        wsHandler.close(ws);
        // Note: we can't easily get IP here, but connections are bounded
      },
    },
  });

  console.log(`[stockd] Server running on ${tls ? 'https' : 'http'}://localhost:${port}`);
}

start();

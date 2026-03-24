import { getSessionUser, requireAuth } from './middleware/auth';
import { ddosGuard, bodySizeGuard } from './middleware/ddos';
import { setSecurityHeaders } from './middleware/securityHeaders';
import { handleRegister, handleLogin, handleLogout, handleMe, handle2faChallenge, handle2faSetup, handle2faVerify, handle2faDisable } from './routes/auth';
import { handleCreateHousehold, handleJoinHousehold, handleGetHousehold, handleRotateInvite } from './routes/households';
import { handleGetLists, handleCreateList, handleUpdateList, handleDeleteList } from './routes/lists';
import { handleGetItems, handleAddItem, handleUpdateItem, handleDeleteItem, handleGetHistory, handleGetCategories } from './routes/items';
import { checkConnection } from './db/connection';

const REQUEST_TIMEOUT_MS = Number(process.env.REQUEST_TIMEOUT_MS ?? 10000);

// CORS origin: configurable via CORS_ORIGIN env var. Never '*' in production.
function getAllowedOrigin(): string {
  const corsOrigin = process.env.CORS_ORIGIN;
  if (corsOrigin) return corsOrigin;
  if (process.env.NODE_ENV === 'production') {
    // In production without explicit CORS_ORIGIN, restrict to same-origin only
    return '';
  }
  // In development, allow localhost origins
  return 'https://localhost:5173';
}

const ALLOWED_ORIGIN = getAllowedOrigin();

function withTimeout(handler: () => Promise<Response>): Promise<Response> {
  return Promise.race([
    handler(),
    new Promise<Response>((resolve) =>
      setTimeout(() => resolve(new Response('Request Timeout', { status: 408 })), REQUEST_TIMEOUT_MS)
    ),
  ]);
}

function addHeaders(res: Response, req?: Request): Response {
  const headers = new Headers(res.headers);
  // Use configured origin; in production without CORS_ORIGIN, no CORS headers are set (same-origin only)
  setSecurityHeaders(headers, ALLOWED_ORIGIN);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export async function router(req: Request): Promise<Response> {
  // DDoS guard
  const blocked = ddosGuard(req);
  if (blocked) return blocked;

  const url = new URL(req.url);
  const path = url.pathname;
  const method = req.method;

  // CORS preflight
  if (method === 'OPTIONS') {
    return addHeaders(new Response(null, { status: 204 }), req);
  }

  // Health check
  if (path === '/health' && method === 'GET') {
    const dbOk = await checkConnection();
    return addHeaders(Response.json({ status: 'ok', db: dbOk ? 'connected' : 'disconnected', uptime: process.uptime() }), req);
  }

  // Static files — serve frontend
  if (!path.startsWith('/api')) {
    return addHeaders(await serveFrontend(path), req);
  }

  // Body size guard for non-GET requests
  if (method !== 'GET') {
    const sizeBlocked = await bodySizeGuard(req);
    if (sizeBlocked) return sizeBlocked;
  }

  // Route to handler
  const response = await withTimeout(async () => {
    try {
      return await routeAPI(req, path, method);
    } catch (err) {
      console.error('[router] Error:', err);
      if (process.env.NODE_ENV === 'production') {
        return Response.json({ error: 'Internal server error' }, { status: 500 });
      }
      return Response.json({ error: String(err) }, { status: 500 });
    }
  });

  return addHeaders(response, req);
}

async function routeAPI(req: Request, path: string, method: string): Promise<Response> {
  // Public routes (no auth required)
  if (path === '/api/auth/register' && method === 'POST') return handleRegister(req);
  if (path === '/api/auth/login' && method === 'POST') return handleLogin(req);
  if (path === '/api/auth/2fa/challenge' && method === 'POST') return handle2faChallenge(req);

  // Auth-required routes
  const user = await getSessionUser(req);
  const authErr = requireAuth(user);
  if (authErr) return authErr;

  // Auth
  if (path === '/api/auth/logout' && method === 'POST') return handleLogout(req);
  if (path === '/api/auth/me' && method === 'GET') return handleMe(req, user!);
  if (path === '/api/auth/2fa/setup' && method === 'POST') return handle2faSetup(req, user!);
  if (path === '/api/auth/2fa/verify' && method === 'POST') return handle2faVerify(req, user!);
  if (path === '/api/auth/2fa' && method === 'DELETE') return handle2faDisable(req, user!);

  // Households
  if (path === '/api/households' && method === 'POST') return handleCreateHousehold(req, user!);
  if (path === '/api/households/join' && method === 'POST') return handleJoinHousehold(req, user!);
  if (path === '/api/households/me' && method === 'GET') return handleGetHousehold(req, user!);
  if (path === '/api/households/invite/rotate' && method === 'POST') return handleRotateInvite(req, user!);

  // Lists
  if (path === '/api/lists' && method === 'GET') return handleGetLists(req, user!);
  if (path === '/api/lists' && method === 'POST') return handleCreateList(req, user!);

  // Categories & History
  if (path === '/api/categories' && method === 'GET') return handleGetCategories(req, user!);
  if (path === '/api/households/me/history' && method === 'GET') return handleGetHistory(req, user!);

  // Parameterized list routes
  const listMatch = path.match(/^\/api\/lists\/([a-f0-9-]{36})$/);
  if (listMatch) {
    if (method === 'PATCH') return handleUpdateList(req, user!, listMatch[1]);
    if (method === 'DELETE') return handleDeleteList(req, user!, listMatch[1]);
  }

  // Items routes
  const itemsMatch = path.match(/^\/api\/lists\/([a-f0-9-]{36})\/items$/);
  if (itemsMatch) {
    if (method === 'GET') return handleGetItems(req, user!, itemsMatch[1]);
    if (method === 'POST') return handleAddItem(req, user!, itemsMatch[1]);
  }

  const itemMatch = path.match(/^\/api\/lists\/([a-f0-9-]{36})\/items\/([a-f0-9-]{36})$/);
  if (itemMatch) {
    if (method === 'PATCH') return handleUpdateItem(req, user!, itemMatch[1], itemMatch[2]);
    if (method === 'DELETE') return handleDeleteItem(req, user!, itemMatch[1], itemMatch[2]);
  }

  return Response.json({ error: 'Not found' }, { status: 404 });
}

async function serveFrontend(path: string): Promise<Response> {
  const distDir = import.meta.dir + '/../../dist';
  let filePath = path === '/' ? '/index.html' : path;

  const file = Bun.file(distDir + filePath);
  if (await file.exists()) {
    return new Response(file);
  }

  // SPA fallback
  const index = Bun.file(distDir + '/index.html');
  if (await index.exists()) {
    return new Response(index);
  }

  return new Response('Not found', { status: 404 });
}

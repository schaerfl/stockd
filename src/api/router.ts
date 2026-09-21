import { getSessionUser, requireAuth } from './middleware/auth';
import { ddosGuard, bodySizeGuard } from './middleware/ddos';
import { setSecurityHeaders } from './middleware/securityHeaders';
import { handleRegister, handleLogin, handleLogout, handleMe, handle2faChallenge, handle2faSetup, handle2faVerify, handle2faDisable, handleDeleteAccount, handleUpdateProfile, handleChangePassword, handleUploadAvatar, handleGetAvatar, handleForgotPassword, handleResetPassword } from './routes/auth';
import { handleCreateHousehold, handleJoinHousehold, handleGetHousehold, handleRotateInvite, handleCreateInviteLink, handleResolveInviteLink, handleLeaveHousehold, handleKickMember, handleUpdateMemberRole, handleUpdateHouseholdSettings } from './routes/households';
import { handleGetLists, handleGetArchivedLists, handleCreateList, handleReorderLists, handleUpdateList, handleDeleteList, handleArchiveList, handleClearList } from './routes/lists';
import { handleGetItems, handleAddItem, handleUpdateItem, handleDeleteItem, handleReorderItems, handleGetHistory, handleSearchItems, handleGetCategories, handleCreateCategory, handleUpdateCategory, handleGetDefaultCategories, handleSetupCategories, handleCreateHistoryItem, handleUpdateHistoryItem, handleDeleteHistoryItem } from './routes/items';
import { handleGetStores, handleCreateStore, handleDeleteStore } from './routes/stores';
import { handleGetStock, handleAddStock, handleUpdateStock, handleDeleteStock } from './routes/stock';
import { handleGetTemplates, handleCreateTemplate, handleUpdateTemplate, handleDeleteTemplate, handleCreateListFromTemplate } from './routes/templates';
import { handleUploadReceipt, handleGetReceipts, handleGetReceiptImage } from './routes/receipts';
import { checkConnection } from './db/connection';
import { DEMO_MODE, handleDemoRequest } from './demo';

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
  const blocked = await ddosGuard(req);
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

  // DEMO_MODE short-circuits the entire API with fixtures, before auth and
  // before any DB access, so a demo instance needs no MySQL at all.
  if (DEMO_MODE) {
    const demo = await handleDemoRequest(req, path, method);
    if (demo) return addHeaders(demo, req);
  }

  // Body size guard for non-GET requests (skip for image uploads — avatar and
  // receipt photos exceed the 64KB JSON cap and are size-checked in their
  // handlers instead)
  if (method !== 'GET' && path !== '/api/auth/avatar' && path !== '/api/receipts') {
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
  if (path === '/api/auth/forgot-password' && method === 'POST') return handleForgotPassword(req);
  if (path === '/api/auth/reset-password' && method === 'POST') return handleResetPassword(req);

  // Public invite link resolution
  const inviteLinkMatch = path.match(/^\/api\/invite\/([a-f0-9-]{36})$/);
  if (inviteLinkMatch && method === 'GET') return handleResolveInviteLink(req, inviteLinkMatch[1]);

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
  if (path === '/api/auth/account' && method === 'DELETE') return handleDeleteAccount(req, user!);
  if (path === '/api/auth/profile' && method === 'PATCH') return handleUpdateProfile(req, user!);
  if (path === '/api/auth/password' && method === 'POST') return handleChangePassword(req, user!);
  if (path === '/api/auth/avatar' && method === 'POST') return handleUploadAvatar(req, user!);

  // Avatar serving (public within auth)
  const avatarMatch = path.match(/^\/api\/avatars\/([a-f0-9-]{36})$/);
  if (avatarMatch && method === 'GET') return handleGetAvatar(req, avatarMatch[1]);

  // Households
  if (path === '/api/households' && method === 'POST') return handleCreateHousehold(req, user!);
  if (path === '/api/households/join' && method === 'POST') return handleJoinHousehold(req, user!);
  if (path === '/api/households/me' && method === 'GET') return handleGetHousehold(req, user!);
  if (path === '/api/households/invite/rotate' && method === 'POST') return handleRotateInvite(req, user!);
  if (path === '/api/households/invite/link' && method === 'POST') return handleCreateInviteLink(req, user!);
  if (path === '/api/households/leave' && method === 'POST') return handleLeaveHousehold(req, user!);
  if (path === '/api/households/me' && method === 'PATCH') return handleUpdateHouseholdSettings(req, user!);

  // Parameterized household member routes
  const memberMatch = path.match(/^\/api\/households\/members\/([a-f0-9-]{36})$/);
  if (memberMatch && method === 'DELETE') return handleKickMember(req, user!, memberMatch[1]);
  if (memberMatch && method === 'PATCH') return handleUpdateMemberRole(req, user!, memberMatch[1]);

  // Lists
  if (path === '/api/lists' && method === 'GET') return handleGetLists(req, user!);
  if (path === '/api/lists/archived' && method === 'GET') return handleGetArchivedLists(req, user!);
  if (path === '/api/lists' && method === 'POST') return handleCreateList(req, user!);
  if (path === '/api/lists/order' && method === 'PUT') return handleReorderLists(req, user!);

  // Categories & History
  if (path === '/api/categories' && method === 'GET') return handleGetCategories(req, user!);
  if (path === '/api/categories' && method === 'POST') return handleCreateCategory(req, user!);
  if (path === '/api/categories/defaults' && method === 'GET') return handleGetDefaultCategories(req, user!);
  if (path === '/api/categories/setup' && method === 'POST') return handleSetupCategories(req, user!);
  if (path === '/api/households/me/history' && method === 'GET') return handleGetHistory(req, user!);
  if (path === '/api/search/items' && method === 'GET') return handleSearchItems(req, user!);
  if (path === '/api/items/history' && method === 'POST') return handleCreateHistoryItem(req, user!);

  // Parameterized category routes
  const categoryMatch = path.match(/^\/api\/categories\/([a-f0-9-]{36})$/);
  if (categoryMatch && method === 'PATCH') return handleUpdateCategory(req, user!, categoryMatch[1]);

  // Parameterized history item routes
  const historyItemMatch = path.match(/^\/api\/items\/history\/([a-f0-9-]{36})$/);
  if (historyItemMatch && method === 'PATCH') return handleUpdateHistoryItem(req, user!, historyItemMatch[1]);
  if (historyItemMatch && method === 'DELETE') return handleDeleteHistoryItem(req, user!, historyItemMatch[1]);

  // Stock
  if (path === '/api/stock' && method === 'GET') return handleGetStock(req, user!);
  if (path === '/api/stock' && method === 'POST') return handleAddStock(req, user!);

  // Parameterized stock routes
  const stockMatch = path.match(/^\/api\/stock\/([a-f0-9-]{36})$/);
  if (stockMatch && method === 'PATCH') return handleUpdateStock(req, user!, stockMatch[1]);
  if (stockMatch && method === 'DELETE') return handleDeleteStock(req, user!, stockMatch[1]);

  // Stores
  if (path === '/api/stores' && method === 'GET') return handleGetStores(req, user!);
  if (path === '/api/stores' && method === 'POST') return handleCreateStore(req, user!);

  // Receipts
  if (path === '/api/receipts' && method === 'POST') return handleUploadReceipt(req, user!);
  if (path === '/api/receipts' && method === 'GET') return handleGetReceipts(req, user!);

  const receiptImageMatch = path.match(/^\/api\/receipts\/([a-f0-9-]{36})\/image$/);
  if (receiptImageMatch && method === 'GET') return handleGetReceiptImage(req, user!, receiptImageMatch[1]);

  // Parameterized store routes
  const storeMatch = path.match(/^\/api\/stores\/([a-f0-9-]{36})$/);
  if (storeMatch && method === 'DELETE') return handleDeleteStore(req, user!, storeMatch[1]);

  // Templates
  if (path === '/api/templates' && method === 'GET') return handleGetTemplates(req, user!);
  if (path === '/api/templates' && method === 'POST') return handleCreateTemplate(req, user!);

  const templateMatch = path.match(/^\/api\/templates\/([a-f0-9-]{36})$/);
  if (templateMatch && method === 'PATCH') return handleUpdateTemplate(req, user!, templateMatch[1]);
  if (templateMatch && method === 'DELETE') return handleDeleteTemplate(req, user!, templateMatch[1]);

  const templateListMatch = path.match(/^\/api\/templates\/([a-f0-9-]{36})\/create-list$/);
  if (templateListMatch && method === 'POST') return handleCreateListFromTemplate(req, user!, templateListMatch[1]);

  // List archive/clear routes
  const listArchiveMatch = path.match(/^\/api\/lists\/([a-f0-9-]{36})\/archive$/);
  if (listArchiveMatch && method === 'POST') return handleArchiveList(req, user!, listArchiveMatch[1]);

  const listClearMatch = path.match(/^\/api\/lists\/([a-f0-9-]{36})\/clear$/);
  if (listClearMatch && method === 'POST') return handleClearList(req, user!, listClearMatch[1]);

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

  const itemsOrderMatch = path.match(/^\/api\/lists\/([a-f0-9-]{36})\/items\/order$/);
  if (itemsOrderMatch && method === 'PUT') return handleReorderItems(req, user!, itemsOrderMatch[1]);

  const itemMatch = path.match(/^\/api\/lists\/([a-f0-9-]{36})\/items\/([a-f0-9-]{36})$/);
  if (itemMatch) {
    if (method === 'PATCH') return handleUpdateItem(req, user!, itemMatch[1], itemMatch[2]);
    if (method === 'DELETE') return handleDeleteItem(req, user!, itemMatch[1], itemMatch[2]);
  }

  return Response.json({ error: 'Not found' }, { status: 404 });
}

// Cache policy:
//   - Vite emits content-hashed filenames in /assets/ (e.g. index-abc123.js).
//     These are safe to cache forever — a new build = new filename.
//   - index.html and manifest.webmanifest reference those hashed assets, so
//     they MUST NOT be cached — otherwise the PWA keeps pointing at old files.
//   - iOS home-screen PWAs are particularly aggressive about caching HTML;
//     `no-store` is the only header that reliably defeats them.
function cacheHeadersFor(filePath: string): Record<string, string> {
  if (filePath.startsWith('/assets/')) {
    return { 'Cache-Control': 'public, max-age=31536000, immutable' };
  }
  if (filePath === '/index.html' || filePath.endsWith('.webmanifest') || filePath.endsWith('/sw.js')) {
    return {
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0',
    };
  }
  // Icons, fonts, etc. — short cache with revalidation.
  return { 'Cache-Control': 'public, max-age=3600, must-revalidate' };
}

async function serveFrontend(path: string): Promise<Response> {
  const distDir = import.meta.dir + '/../../dist';
  const filePath = path === '/' ? '/index.html' : path;

  const file = Bun.file(distDir + filePath);
  if (await file.exists()) {
    return new Response(file, { headers: cacheHeadersFor(filePath) });
  }

  // SPA fallback — always serve index.html with no-store.
  const index = Bun.file(distDir + '/index.html');
  if (await index.exists()) {
    return new Response(index, { headers: cacheHeadersFor('/index.html') });
  }

  return new Response('Not found', { status: 404 });
}

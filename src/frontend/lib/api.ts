const BASE = '/api';

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...options?.headers },
      ...options,
    });
  } catch (err) {
    // fetch only rejects when the request never completed: expired/invalid TLS
    // cert, DNS failure, offline, connection refused. The server logs nothing
    // in this case because nothing reached it — so say so, rather than letting
    // callers fall through to a generic "<action> failed".
    console.error(`[api] ${path} — request did not reach the server:`, err);
    throw { status: 0, error: 'Cannot reach the server. Check your connection.' };
  }

  if (!res.ok) {
    // Guards in ddos.ts reply with a plain-text body, and HTTP/2 has no
    // statusText, so neither reliably yields an `error` field. Fall back to
    // the status code so the message is never empty.
    const body = await res.json().catch(() => ({}));
    const error = (body as { error?: string }).error
      || res.statusText
      || `Request failed (HTTP ${res.status})`;
    throw { status: res.status, ...body, error };
  }
  return res.json();
}

// Auth
export const api = {
  register: (data: { username: string; email: string; password: string }) =>
    request('/auth/register', { method: 'POST', body: JSON.stringify(data) }),

  login: (data: { email: string; password: string }) =>
    request<{ id?: string; requires2fa?: boolean; tempToken?: string }>('/auth/login', { method: 'POST', body: JSON.stringify(data) }),

  verify2fa: (data: { tempToken: string; code: string }) =>
    request('/auth/2fa/challenge', { method: 'POST', body: JSON.stringify(data) }),

  setup2fa: () =>
    request<{ uri: string; secret: string }>('/auth/2fa/setup', { method: 'POST' }),

  confirm2fa: (code: string) =>
    request('/auth/2fa/verify', { method: 'POST', body: JSON.stringify({ code }) }),

  disable2fa: (data: { password: string; code: string }) =>
    request('/auth/2fa', { method: 'DELETE', body: JSON.stringify(data) }),

  deleteAccount: (password: string) =>
    request('/auth/account', { method: 'DELETE', body: JSON.stringify({ password }) }),

  updateProfile: (data: { username?: string; email?: string }) =>
    request('/auth/profile', { method: 'PATCH', body: JSON.stringify(data) }),

  changePassword: (data: { current_password: string; new_password: string; sign_out_other_sessions?: boolean }) =>
    request('/auth/password', { method: 'POST', body: JSON.stringify(data) }),

  uploadAvatar: (file: File) => {
    return fetch('/api/auth/avatar', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': file.type },
      body: file,
    }).then(async (res) => {
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: res.statusText }));
        throw { status: res.status, ...body };
      }
      return res.json() as Promise<{ avatar_url: string }>;
    });
  },

  forgotPassword: (email: string) =>
    request<{ ok: boolean; message: string }>('/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email }) }),

  resetPassword: (data: { token: string; new_password: string }) =>
    request('/auth/reset-password', { method: 'POST', body: JSON.stringify(data) }),

  logout: () => request('/auth/logout', { method: 'POST' }),

  me: () => request<{ id: string; username: string; email: string; avatar_url: string | null; totp_enabled: boolean; household_id: string | null; household_role: string | null }>('/auth/me'),

  // Households
  createHousehold: (name: string) =>
    request('/households', { method: 'POST', body: JSON.stringify({ name }) }),

  joinHousehold: (invite_code: string) =>
    request('/households/join', { method: 'POST', body: JSON.stringify({ invite_code }) }),

  getHousehold: () =>
    request<{ id: string; name: string; list_mode: string; archive_days: number; currency: string; replenish_list_id: string | null; invite_code?: string; members: { id: string; username: string; role: string; joined_at: string }[] }>('/households/me'),

  rotateInvite: () =>
    request<{ invite_code: string }>('/households/invite/rotate', { method: 'POST' }),

  createInviteLink: () =>
    request<{ link_id: string }>('/households/invite/link', { method: 'POST' }),

  leaveHousehold: () =>
    request('/households/leave', { method: 'POST' }),

  kickMember: (userId: string) =>
    request(`/households/members/${userId}`, { method: 'DELETE' }),

  updateMemberRole: (userId: string, role: 'admin' | 'member') =>
    request(`/households/members/${userId}`, { method: 'PATCH', body: JSON.stringify({ role }) }),

  resolveInviteLink: (linkId: string) =>
    request<{ invite_code: string; household_name: string; expires_at: string }>(`/invite/${linkId}`),

  // Stock
  getStock: () =>
    request<Array<{ id: string; name: string; quantity: number; target_quantity: number | null; min_quantity: number | null; auto_replenish: boolean; expires_on: string | null; unit: string | null; category_id: string | null; category_name: string | null; category_emoji: string | null; updated_at: string }>>('/stock'),

  addStock: (data: { name: string; quantity?: number; expires_on?: string; unit?: string; category_id?: string }) =>
    request<{ id: string; name: string; quantity: number }>('/stock', { method: 'POST', body: JSON.stringify(data) }),

  updateStock: (id: string, data: { quantity?: number; target_quantity?: number | null; min_quantity?: number | null; auto_replenish?: boolean; expires_on?: string | null; unit?: string; category_id?: string | null }) =>
    request(`/stock/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),

  deleteStock: (id: string) =>
    request(`/stock/${id}`, { method: 'DELETE' }),

  // Stores
  getStores: () =>
    request<Array<{ id: string; name: string; category_order: string[] | null }>>('/stores'),

  createStore: (data: { name: string }) =>
    request<{ id: string; name: string }>('/stores', { method: 'POST', body: JSON.stringify(data) }),

  /** Categories in the order of the store's aisles. An empty list restores the usual order. */
  setStoreOrder: (id: string, ids: string[]) =>
    request(`/stores/${id}/category-order`, { method: 'PUT', body: JSON.stringify({ ids }) }),

  deleteStore: (id: string) =>
    request(`/stores/${id}`, { method: 'DELETE' }),

  // Lists
  getLists: () =>
    request<Array<{ id: string; name: string; emoji: string; store: string | null; stores: { id: string; name: string }[]; total_items: number; checked_items: number; members: { id: string; username: string }[] }>>('/lists'),

  createList: (data: { name: string; emoji?: string; store?: string; store_ids?: string[] }) =>
    request('/lists', { method: 'POST', body: JSON.stringify(data) }),

  updateList: (id: string, data: Record<string, unknown>) =>
    request(`/lists/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),

  deleteList: (id: string) =>
    request(`/lists/${id}`, { method: 'DELETE' }),

  reorderLists: (ids: string[]) =>
    request('/lists/order', { method: 'PUT', body: JSON.stringify({ ids }) }),

  // Items
  getItems: (listId: string) =>
    request<Array<{ category: { id: string; name: string; emoji: string }; items: Array<{ id: string; name: string; quantity: number; unit: string | null; is_checked: boolean; note: string | null; store_id: string | null; store_name: string | null; price: number; added_by: string; checked_by: string | null }> }>>(`/lists/${listId}/items`),

  addItem: (listId: string, data: { name: string; quantity?: number; unit?: string; category_id?: string; note?: string; store_id?: string; price?: number }) =>
    request<{ id?: string }>(`/lists/${listId}/items`, { method: 'POST', body: JSON.stringify(data) }),

  updateItem: (listId: string, itemId: string, data: Record<string, unknown>) =>
    request(`/lists/${listId}/items/${itemId}`, { method: 'PATCH', body: JSON.stringify(data) }),

  deleteItem: (listId: string, itemId: string) =>
    request(`/lists/${listId}/items/${itemId}`, { method: 'DELETE' }),

  reorderItems: (listId: string, ids: string[]) =>
    request(`/lists/${listId}/items/order`, { method: 'PUT', body: JSON.stringify({ ids }) }),

  // Categories & History
  getCategories: () =>
    request<Array<{ id: string; name: string; emoji: string }>>('/categories'),

  createCategory: (data: { name: string; emoji: string }) =>
    request<{ id: string; name: string; emoji: string }>('/categories', { method: 'POST', body: JSON.stringify(data) }),

  updateCategory: (id: string, data: { name?: string; emoji?: string }) =>
    request(`/categories/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),

  getDefaultCategories: () =>
    request<Array<{ id: string; name: string; emoji: string; sort_order: number }>>('/categories/defaults'),

  setupCategories: (categories: Array<{ id: string; name: string }>) =>
    request('/categories/setup', { method: 'POST', body: JSON.stringify({ categories }) }),

  getHistory: (q?: string) =>
    request<Array<{ id: string; name: string; category_id: string | null; category_emoji: string; quantity: number; unit: string | null; bought_count: number }>>(`/households/me/history${q ? `?q=${encodeURIComponent(q)}` : ''}`),

  createHistoryItem: (data: { name: string; description?: string; category_id?: string; quantity?: number; unit?: string; store_id?: string; price?: number }) =>
    request<{ id: string; name: string; category_id: string | null }>('/items/history', { method: 'POST', body: JSON.stringify(data) }),

  updateHistoryItem: (id: string, data: { name?: string; description?: string | null; category_id?: string | null; quantity?: number; unit?: string | null; store_id?: string | null; price?: number }) =>
    request(`/items/history/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),

  deleteHistoryItem: (id: string) =>
    request(`/items/history/${id}`, { method: 'DELETE' }),

  searchItems: (params: { q?: string; category_id?: string }) => {
    const sp = new URLSearchParams();
    if (params.q) sp.set('q', params.q);
    if (params.category_id) sp.set('category_id', params.category_id);
    return request<Array<{
      history_id: string | null; name: string; description: string | null; category_id: string | null; category_name: string | null; category_emoji: string | null;
      lists: Array<{ item_id: string; list_id: string; list_name: string; list_emoji: string; is_checked: boolean; quantity: number; unit: string | null }>;
    }>>(`/search/items?${sp}`);
  },

  getArchivedLists: () =>
    request<Array<{ id: string; name: string; emoji: string; total_items: number; checked_items: number; archived_at: string }>>('/lists/archived'),

  // List archive/clear
  archiveList: (listId: string) =>
    request(`/lists/${listId}/archive`, { method: 'POST' }),

  clearList: (listId: string) =>
    request(`/lists/${listId}/clear`, { method: 'POST' }),

  // Receipts — image upload is multipart, so it bypasses the JSON helper like
  // the avatar upload does.
  uploadReceipt: (file: File, data: { items?: Array<{ name: string; quantity: number; unit: string | null; price: number }>; total?: number | null; list_id?: string }) => {
    const form = new FormData();
    form.append('image', file);
    if (data.items) form.append('items', JSON.stringify(data.items));
    if (data.total !== undefined && data.total !== null) form.append('total', String(data.total));
    if (data.list_id) form.append('list_id', data.list_id);
    return fetch('/api/receipts', { method: 'POST', credentials: 'include', body: form }).then(async (res) => {
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: res.statusText }));
        throw { status: res.status, ...body };
      }
      return res.json() as Promise<{
        id: string; total: number | null; items: unknown[];
        // Auto-tick result, only present when the receipt was saved with a
        // list_id and scanned items: which lines checked off a list item and
        // which matched nothing.
        matches: { matched: Array<{ line: string; item_id: string; item_name: string }>; unmatched: string[] } | null;
      }>;
    });
  },

  // Recipes: the server reads the page, because browsers may not fetch other sites.
  importRecipe: (url: string) =>
    request<{ title: string; servings: number | null; ingredients: string[] }>('/recipes/import', { method: 'POST', body: JSON.stringify({ url }) }),

  // Barcodes: a name the household chose, else one from Open Food Facts.
  getBarcode: (code: string, lang: string) =>
    request<{ code: string; source: 'household' | 'openfoodfacts'; name: string; brand: string; generic: string; amount: string }>(`/barcodes/${code}?lang=${lang}`),
  nameBarcode: (code: string, name: string) =>
    request(`/barcodes/${code}`, { method: 'PUT', body: JSON.stringify({ name }) }),

  // Household settings
  updateHouseholdSettings: (data: { list_mode?: string; archive_days?: number; name?: string; currency?: string; replenish_list_id?: string | null }) =>
    request('/households/me', { method: 'PATCH', body: JSON.stringify(data) }),

  // Templates
  getTemplates: () =>
    request<Array<{
      id: string; name: string; emoji: string; item_count: number;
      items: Array<{ id: string; name: string; quantity: number; unit: string | null; category_id: string | null; category_name: string | null; category_emoji: string | null }>;
      created_at: string;
    }>>('/templates'),

  createTemplate: (data: { name: string; emoji?: string; items?: Array<{ name: string; quantity?: number; unit?: string; category_id?: string }> }) =>
    request<{ id: string; name: string; emoji: string }>('/templates', { method: 'POST', body: JSON.stringify(data) }),

  updateTemplate: (id: string, data: { name?: string; emoji?: string; items?: Array<{ name: string; quantity?: number; unit?: string; category_id?: string }> }) =>
    request(`/templates/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),

  deleteTemplate: (id: string) =>
    request(`/templates/${id}`, { method: 'DELETE' }),

  createListFromTemplate: (templateId: string, data?: { name?: string; emoji?: string }) =>
    request<{ id: string; name: string; emoji: string; items_added: number }>(`/templates/${templateId}/create-list`, { method: 'POST', body: JSON.stringify(data ?? {}) }),
};

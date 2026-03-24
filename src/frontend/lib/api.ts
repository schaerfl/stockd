const BASE = '/api';

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...options?.headers },
    ...options,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw { status: res.status, ...body };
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

  logout: () => request('/auth/logout', { method: 'POST' }),

  me: () => request<{ id: string; username: string; email: string; household_id: string | null; household_role: string | null }>('/auth/me'),

  // Households
  createHousehold: (name: string) =>
    request('/households', { method: 'POST', body: JSON.stringify({ name }) }),

  joinHousehold: (invite_code: string) =>
    request('/households/join', { method: 'POST', body: JSON.stringify({ invite_code }) }),

  getHousehold: () =>
    request<{ id: string; name: string; invite_code?: string; members: { id: string; username: string; role: string }[] }>('/households/me'),

  rotateInvite: () =>
    request<{ invite_code: string }>('/households/invite/rotate', { method: 'POST' }),

  // Lists
  getLists: () =>
    request<Array<{ id: string; name: string; emoji: string; store: string | null; total_items: number; checked_items: number; members: { id: string; username: string }[] }>>('/lists'),

  createList: (data: { name: string; emoji?: string; store?: string }) =>
    request('/lists', { method: 'POST', body: JSON.stringify(data) }),

  updateList: (id: string, data: Record<string, unknown>) =>
    request(`/lists/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),

  deleteList: (id: string) =>
    request(`/lists/${id}`, { method: 'DELETE' }),

  // Items
  getItems: (listId: string) =>
    request<Array<{ category: { id: string; name: string; emoji: string }; items: Array<{ id: string; name: string; quantity: number; unit: string | null; is_checked: boolean; note: string | null; added_by: string; checked_by: string | null }> }>>(`/lists/${listId}/items`),

  addItem: (listId: string, data: { name: string; quantity?: number; unit?: string; category_id?: string; note?: string }) =>
    request(`/lists/${listId}/items`, { method: 'POST', body: JSON.stringify(data) }),

  updateItem: (listId: string, itemId: string, data: Record<string, unknown>) =>
    request(`/lists/${listId}/items/${itemId}`, { method: 'PATCH', body: JSON.stringify(data) }),

  deleteItem: (listId: string, itemId: string) =>
    request(`/lists/${listId}/items/${itemId}`, { method: 'DELETE' }),

  // Categories & History
  getCategories: () =>
    request<Array<{ id: string; name: string; emoji: string }>>('/categories'),

  getHistory: (q?: string) =>
    request<Array<{ id: string; name: string; category_emoji: string; bought_count: number }>>(`/households/me/history${q ? `?q=${encodeURIComponent(q)}` : ''}`),
};

// Factories: build state through the real API, the way a browser would.
// Each factory asserts its own setup step and throws a descriptive error if
// the backend answers unexpectedly (that is a broken precondition, not the
// behavior under test).

import { ParityClient, type ParityResponse } from './client';

/** Password every factory user gets unless overridden. Satisfies the 8..128 rule. */
export const PASSWORD = 'parity-password-1';

function rand(len = 10): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, len);
}

/** A unique, valid email (lower-case, @parity.test). */
export function uniqueEmail(prefix = 'user'): string {
  return `${prefix}-${rand()}@parity.test`;
}

/** A unique, valid username (3..32 chars of [a-zA-Z0-9_- ]). */
export function uniqueUsername(prefix = 'user'): string {
  return `${prefix}_${rand(8)}`;
}

function fail(step: string, res: ParityResponse): never {
  throw new Error(`factory ${step}: unexpected ${res.status} ${res.text.slice(0, 300)}`);
}

export interface UserData {
  id: string;
  username: string;
  email: string;
  avatar_url: string | null;
  totp_enabled: boolean;
  created_at: string;
}

export interface TestUser {
  /** The user's browser: own cookie jar, own client IP. Logged in unless `register` only. */
  client: ParityClient;
  /** Body of POST /api/auth/register (201). */
  user: UserData;
  id: string;
  email: string;
  username: string;
  password: string;
}

export interface UserOptions {
  email?: string;
  username?: string;
  password?: string;
  /** Use this client instead of a fresh one. */
  client?: ParityClient;
}

/** POST /api/auth/register only (no session). */
export async function registerUser(opts: UserOptions = {}): Promise<TestUser> {
  const client = opts.client ?? new ParityClient();
  const email = opts.email ?? uniqueEmail();
  const username = opts.username ?? uniqueUsername();
  const password = opts.password ?? PASSWORD;
  const res = await client.post('/api/auth/register', { username, email, password });
  if (res.status !== 201) fail('register', res);
  return { client, user: res.json, id: res.json.id, email, username, password };
}

/** POST /api/auth/login with the user's credentials; the session cookie lands in the client's jar. */
export async function login(client: ParityClient, email: string, password = PASSWORD): Promise<ParityResponse> {
  const res = await client.post('/api/auth/login', { email, password });
  if (res.status !== 200) fail('login', res);
  if (!client.sessionId) throw new Error('factory login: no session cookie set');
  return res;
}

/** Register + log in. The returned client is authenticated. */
export async function newUser(opts: UserOptions = {}): Promise<TestUser> {
  const u = await registerUser(opts);
  await login(u.client, u.email, u.password);
  return u;
}

export interface HouseholdData {
  id: string;
  name: string;
  invite_code: string;
}

export interface HouseholdUser extends TestUser {
  /** Body of POST /api/households (201): { id, name, invite_code }. */
  household: HouseholdData;
}

/** Register + log in + create a household (the user becomes its admin). */
export async function newHouseholdUser(
  opts: UserOptions & { householdName?: string } = {},
): Promise<HouseholdUser> {
  const u = await newUser(opts);
  const name = opts.householdName ?? `Household ${rand(6)}`;
  const res = await u.client.post('/api/households', { name });
  if (res.status !== 201) fail('create household', res);
  return { ...u, household: res.json };
}

/** POST /api/households/join with an invite code (expects 200). */
export async function joinHousehold(client: ParityClient, inviteCode: string): Promise<ParityResponse> {
  const res = await client.post('/api/households/join', { invite_code: inviteCode });
  if (res.status !== 200) fail('join household', res);
  return res;
}

/** Register + log in + join `household` as a member. */
export async function newMember(household: HouseholdData, opts: UserOptions = {}): Promise<HouseholdUser> {
  const u = await newUser(opts);
  await joinHousehold(u.client, household.invite_code);
  return { ...u, household };
}

export interface ListData {
  id: string;
  name: string;
  emoji: string;
}

/** POST /api/lists. Requires a household member client. */
export async function createList(client: ParityClient, body: { name?: string; emoji?: string } = {}): Promise<ListData> {
  const res = await client.post('/api/lists', { name: body.name ?? `List ${rand(6)}`, ...(body.emoji ? { emoji: body.emoji } : {}) });
  if (res.status !== 201) fail('create list', res);
  return res.json;
}

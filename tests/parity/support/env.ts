// Parity-suite configuration and the skip guard.
//
// Every value comes from PARITY_* environment variables set by
// scripts/parity/run.sh. Nothing here throws at import time: without
// PARITY_BASE_URL (plain `bun test` from the repo root) every parity
// describe/test is registered as skipped and no network or DB access happens.

import { describe, test } from 'bun:test';

export type ParityMode = 'redis' | 'noredis' | 'demo';

/** True when run.sh started a backend and pointed the suite at it. */
export const enabled = Boolean(process.env.PARITY_BASE_URL);

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  return raw === undefined || raw === '' ? fallback : Number(raw);
}

/** Resolved suite configuration. Defaults mirror run.sh. */
export const parity = {
  /** Plain-HTTP listener, e.g. http://127.0.0.1 (port 80). */
  baseUrl: process.env.PARITY_BASE_URL ?? 'http://127.0.0.1',
  /** TLS listener, e.g. https://127.0.0.1 (port 443, self-signed). */
  tlsUrl: process.env.PARITY_TLS_URL ?? 'https://127.0.0.1',
  mode: (process.env.PARITY_MODE ?? 'redis') as ParityMode,
  /** 'bun' or 'go' — informational only; tests must not branch on it. */
  target: process.env.PARITY_TARGET ?? 'go',
  smtpApiUrl: process.env.PARITY_SMTP_API_URL ?? 'http://127.0.0.1:2526',
  /** The backend's Redis (redis mode only); undefined in noredis and demo modes. */
  redisUrl: process.env.PARITY_REDIS_URL || undefined,
  distDir: process.env.PARITY_DIST_DIR ?? `${import.meta.dir}/../../../dist`,
  uploadDir: process.env.PARITY_UPLOAD_DIR ?? '',
  // Backend settings (run.sh CONTRACT_ENV). Derive expectations from these,
  // never from the code defaults.
  corsOrigin: process.env.PARITY_CORS_ORIGIN ?? 'https://stockd.parity.test',
  smtpFrom: process.env.PARITY_SMTP_FROM ?? 'Stockd Parity <noreply@parity.test>',
  adminEmail: process.env.PARITY_ADMIN_EMAIL ?? 'admin@parity.test',
  totpIssuer: process.env.PARITY_TOTP_ISSUER ?? 'StockdParity',
  sessionMaxAgeDays: num('PARITY_SESSION_MAX_AGE_DAYS', 29),
  sessionInactivityDays: num('PARITY_SESSION_INACTIVITY_DAYS', 6),
  rateLimitRps: num('PARITY_RATE_LIMIT_RPS', 150),
  rateLimitBlockSecs: num('PARITY_RATE_LIMIT_BLOCK_SECS', 300),
  loginMaxPer15Min: num('PARITY_LOGIN_MAX_PER_15MIN', 4),
  loginMaxPerHour: num('PARITY_LOGIN_MAX_PER_HOUR', 9),
  loginMaxPerDay: num('PARITY_LOGIN_MAX_PER_DAY', 19),
  loginIpMaxPer15Min: num('PARITY_LOGIN_IP_MAX_PER_15MIN', 19),
  maxBodyBytes: num('PARITY_MAX_BODY_BYTES', 60000),
  requestTimeoutMs: num('PARITY_REQUEST_TIMEOUT_MS', 3000),
  /** WS_REVALIDATE_MS: how often open WebSockets are re-validated (Go addition). */
  wsRevalidateMs: num('PARITY_WS_REVALIDATE_MS', 500),
  /** TRUSTED_PROXIES as run.sh sets it: the test client connects from loopback. */
  trustedProxies: process.env.PARITY_TRUSTED_PROXIES ?? '127.0.0.0/8,::1',
  db: {
    hostname: process.env.PARITY_DB_HOST ?? '127.0.0.1',
    port: num('PARITY_DB_PORT', 33306),
    database: process.env.PARITY_DB_NAME ?? 'stockd',
    username: process.env.PARITY_DB_USER ?? 'stockd_app',
    password: process.env.PARITY_DB_PASSWORD ?? 'parity',
  },
};

export interface ModeOptions {
  /** Run only in these modes (default: all three). */
  modes?: ParityMode[];
}

function skipped(opts?: ModeOptions): boolean {
  if (!enabled) return true;
  return opts?.modes !== undefined && !opts.modes.includes(parity.mode);
}

/** True if the current run's mode is one of `modes` (and the suite is enabled). */
export function inMode(...modes: ParityMode[]): boolean {
  return enabled && modes.includes(parity.mode);
}

/**
 * `describe` that is skipped without a running backend, or when the current
 * mode is not in `opts.modes`. Use it for every top-level block of a parity
 * test file.
 */
export function parityDescribe(name: string, fn: () => void, opts?: ModeOptions): void {
  describe.skipIf(skipped(opts))(name, fn);
}

/** `test` with the same skip rules as parityDescribe. */
export function parityTest(
  name: string,
  fn: () => void | Promise<unknown>,
  opts?: ModeOptions & { timeout?: number },
): void {
  test.skipIf(skipped(opts))(name, fn, opts?.timeout);
}

/** Modes with a real database and authentication (everything but demo). */
export const DB_MODES: ParityMode[] = ['redis', 'noredis'];

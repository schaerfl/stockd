// Test-side access to the SMTP fake (support/smtp-fake.ts, started by run.sh).
// Mail is matched by recipient; give every simulated user a unique address
// (factories do) and mailboxes never interfere across tests.

import { parity } from './env';
import type { CapturedMail } from './smtp-fake';

export type { CapturedMail };

/** All messages captured so far whose envelope recipients include `to`. */
export async function mailsTo(to: string): Promise<CapturedMail[]> {
  const res = await fetch(`${parity.smtpApiUrl}/messages?to=${encodeURIComponent(to.toLowerCase())}`);
  if (!res.ok) throw new Error(`SMTP fake API answered ${res.status}`);
  return (await res.json()) as CapturedMail[];
}

/**
 * Poll until at least `count` messages to `to` exist (default 1) and return
 * them oldest first. Throws after `timeoutMs` (default 5000).
 */
export async function waitForMails(
  to: string,
  opts: { count?: number; timeoutMs?: number } = {},
): Promise<CapturedMail[]> {
  const count = opts.count ?? 1;
  const deadline = Date.now() + (opts.timeoutMs ?? 5000);
  let got: CapturedMail[] = [];
  while (Date.now() < deadline) {
    got = await mailsTo(to);
    if (got.length >= count) return got;
    await Bun.sleep(50);
  }
  throw new Error(`waitForMails: expected ${count} message(s) to ${to}, got ${got.length} within ${opts.timeoutMs ?? 5000} ms`);
}

/** The first message to `to`, waiting for it (see waitForMails). */
export async function waitForMail(to: string, opts: { timeoutMs?: number } = {}): Promise<CapturedMail> {
  return (await waitForMails(to, { count: 1, ...opts }))[0];
}

/**
 * Assert that no message to `to` arrives within `windowMs` (default 1000).
 * Negative checks need a window; keep it short and use it sparingly.
 */
export async function expectNoMail(to: string, windowMs = 1000): Promise<void> {
  const deadline = Date.now() + windowMs;
  while (Date.now() < deadline) {
    const got = await mailsTo(to);
    if (got.length > 0) throw new Error(`expectNoMail: ${got.length} message(s) to ${to}, first subject ${JSON.stringify(got[0].subject)}`);
    await Bun.sleep(100);
  }
}

// Best-before dates of stock items. A date is a plain calendar day
// (YYYY-MM-DD) and is compared with the day it is where the user is.

type Dated = { quantity: number; expires_on?: string | null };

/** Days before the date from which an item counts as expiring soon. */
export const EXPIRES_SOON_DAYS = 7;

const DAY = 86_400_000;

/** Whole days until the date: 0 today, negative once it has passed. */
export function daysLeft(expiresOn: string, now = new Date()): number {
  const [y = 0, m = 1, d = 1] = expiresOn.split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / DAY);
}

/** Expires within EXPIRES_SOON_DAYS or already has, and there is some left. */
export function isExpiring(s: Dated, now = new Date()): boolean {
  return s.quantity > 0 && !!s.expires_on && daysLeft(s.expires_on, now) <= EXPIRES_SOON_DAYS;
}

/** The items to use first, the most urgent one on top. */
export function expiringFirst<T extends Dated & { name: string }>(items: T[], now = new Date()): T[] {
  return items.filter((s) => isExpiring(s, now))
    .sort((a, b) => a.expires_on!.localeCompare(b.expires_on!) || a.name.localeCompare(b.name));
}

/** "Expires tomorrow", "Best before 14 Mar", …; the year only when the date is far away. */
export function expiryLabel(expiresOn: string, t: (key: string, params?: Record<string, string>) => string, locale: string, now = new Date()): string {
  const left = daysLeft(expiresOn, now);
  if (left === 0) return t('stock.expiresToday');
  if (left === 1) return t('stock.expiresTomorrow');
  if (left > 1 && left <= EXPIRES_SOON_DAYS) return t('stock.expiresInDays', { days: String(left) });
  const [y = 0, m = 1, d = 1] = expiresOn.split('-').map(Number);
  const date = new Date(y, m - 1, d).toLocaleDateString(locale, {
    day: 'numeric', month: 'short', ...(Math.abs(left) > 300 && { year: 'numeric' }),
  });
  return t(left < 0 ? 'stock.expiredOn' : 'stock.bestBefore', { date });
}

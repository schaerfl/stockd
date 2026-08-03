// Shared by the API (to validate what may be stored) and the frontend (to
// render amounts), so the two can never disagree about what is supported.

export const SUPPORTED_CURRENCIES = ['EUR', 'CHF', 'USD', 'GBP'] as const;

export type Currency = (typeof SUPPORTED_CURRENCIES)[number];

export const DEFAULT_CURRENCY: Currency = 'EUR';

/** Symbol used for compact display next to an amount. */
export const CURRENCY_SYMBOL: Record<Currency, string> = {
  EUR: '€',
  CHF: 'CHF',
  USD: '$',
  GBP: '£',
};

export function isCurrency(value: unknown): value is Currency {
  return typeof value === 'string' && (SUPPORTED_CURRENCIES as readonly string[]).includes(value);
}

/**
 * Format an amount for display. Uses the browser's locale for grouping and
 * decimal separators, falling back to a plain symbol + fixed(2) where
 * Intl is unavailable or the code is unexpected.
 */
export function formatMoney(amount: number, currency: string, locale?: string): string {
  const code = isCurrency(currency) ? currency : DEFAULT_CURRENCY;
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${CURRENCY_SYMBOL[code]} ${amount.toFixed(2)}`;
  }
}

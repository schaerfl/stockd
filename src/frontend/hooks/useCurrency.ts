import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useI18n } from '../i18n/I18nContext';
import { DEFAULT_CURRENCY, formatMoney } from '../../shared/currency';

/**
 * Currency is a household setting, so every price in the app reads it from the
 * same query. The household is already cached by other screens, so this does
 * not add a request in practice.
 */
export function useCurrency() {
  const { locale } = useI18n();
  const { data: household } = useQuery({ queryKey: ['household'], queryFn: api.getHousehold });
  const currency = household?.currency ?? DEFAULT_CURRENCY;

  return {
    currency,
    /** Format an amount in the household's currency, e.g. "41,20 €". */
    money: (amount: number) => formatMoney(amount, currency, locale),
  };
}

import { createContext, useContext, useState, useCallback, useMemo, type ReactNode } from 'react';
import en from './en.json';
import de from './de.json';

const translations: Record<string, Record<string, string>> = { en, de };

type I18nContextType = {
  locale: string;
  setLocale: (l: string) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
};

const I18nContext = createContext<I18nContextType>(null!);

function detectLocale(): string {
  const stored = localStorage.getItem('stockd-locale');
  if (stored && translations[stored]) return stored;
  const lang = navigator.language.toLowerCase();
  if (lang.startsWith('de')) return 'de';
  return 'en';
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState(detectLocale);

  const setLocale = useCallback((l: string) => {
    localStorage.setItem('stockd-locale', l);
    setLocaleState(l);
  }, []);

  const t = useCallback((key: string, params?: Record<string, string | number>): string => {
    let str = translations[locale]?.[key] ?? translations.en[key] ?? key;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        str = str.replaceAll(`{{${k}}}`, String(v));
      }
    }
    return str;
  }, [locale]);

  const value = useMemo(() => ({ locale, setLocale, t }), [locale, setLocale, t]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  return useContext(I18nContext);
}

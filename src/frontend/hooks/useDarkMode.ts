import { useSyncExternalStore, useCallback } from 'react';

// Shared state outside React — single source of truth
let darkMode = (() => {
  if (typeof window === 'undefined') return false;
  const stored = localStorage.getItem('stockd:darkMode');
  if (stored !== null) return stored === 'true';
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
})();

// Apply immediately on load (before any component mounts)
if (typeof document !== 'undefined') {
  document.documentElement.classList.toggle('dark', darkMode);
}

const listeners = new Set<() => void>();

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function getSnapshot() {
  return darkMode;
}

function setDark(value: boolean) {
  darkMode = value;
  document.documentElement.classList.toggle('dark', value);
  localStorage.setItem('stockd:darkMode', String(value));
  listeners.forEach((cb) => cb());
}

export function useDarkMode() {
  const isDark = useSyncExternalStore(subscribe, getSnapshot);
  const toggle = useCallback(() => setDark(!darkMode), []);
  return { isDark, toggle };
}

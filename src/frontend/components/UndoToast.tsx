import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/I18nContext';

const UNDO_WINDOW_MS = 5000;

type PendingDelete = { id: string; message: string; onCommit: () => void };

type UndoContextValue = {
  deleteWithUndo: (opts: { id: string; message: string; onCommit: () => void }) => void;
  isPendingDelete: (id: string) => boolean;
};

const UndoContext = createContext<UndoContextValue | null>(null);

export function UndoProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const { t } = useI18n();
  const [pending, setPending] = useState<PendingDelete | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Mirror of `pending` for the unmount cleanup, which would otherwise close
  // over stale state.
  const pendingRef = useRef<PendingDelete | null>(null);
  pendingRef.current = pending;

  const commit = useCallback((entry: PendingDelete) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    setPending(null);
    entry.onCommit();
  }, []);

  const deleteWithUndo = useCallback(
    (opts: PendingDelete) => {
      // One toast at a time: a new deletion flushes the previous one so it
      // is never silently swallowed.
      if (pendingRef.current) commit(pendingRef.current);
      setPending(opts);
      timerRef.current = setTimeout(() => commit(opts), UNDO_WINDOW_MS);
    },
    [commit],
  );

  const isPendingDelete = useCallback((id: string) => pending?.id === id, [pending]);

  // Deletions are deferred, not cancelled — navigating away (or closing the
  // tab, via teardown) must still send the pending request.
  useEffect(() => {
    return () => {
      if (pendingRef.current) {
        if (timerRef.current) clearTimeout(timerRef.current);
        pendingRef.current.onCommit();
      }
    };
  }, []);

  return (
    <UndoContext.Provider value={{ deleteWithUndo, isPendingDelete }}>
      {children}
      {pending && (
        <div
          className="fixed left-1/2 -translate-x-1/2 z-40 modal-backdrop"
          style={{ bottom: 'calc(env(safe-area-inset-bottom) + 5rem)' }}>
          {/* label/warm-50 are an inverted pair in both themes, so the pill
              stays legible in dark mode where --color-label is near-white. */}
          <div className="flex items-center gap-4 bg-[var(--color-label)] text-[var(--color-warm-50)] rounded-full pl-4 pr-2 py-2 shadow-lg">
            <span className="text-sm truncate max-w-[16rem]">{pending.message}</span>
            <button
              onClick={() => {
                if (timerRef.current) clearTimeout(timerRef.current);
                timerRef.current = null;
                setPending(null);
              }}
              className="text-sm font-semibold px-2 py-1">
              {t('common.undo')}
            </button>
          </div>
        </div>
      )}
    </UndoContext.Provider>
  );
}

export function useUndo(): UndoContextValue {
  const ctx = useContext(UndoContext);
  if (!ctx) throw new Error('useUndo must be used within UndoProvider');
  return ctx;
}

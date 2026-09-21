import { useState } from 'react';
import { useI18n } from '../i18n/I18nContext';
import { CURRENT_VERSION } from '../changelog';
import { CHANGELOG_SEEN_KEY, entriesSince } from '../lib/changelog';

export default function ChangelogModal() {
  const { t, locale } = useI18n();
  // Read once up front: the modal's content never changes during a session,
  // and once dismissed it stays hidden for the stored version.
  const [entries, setEntries] = useState(() =>
    entriesSince(localStorage.getItem(CHANGELOG_SEEN_KEY))
  );

  if (entries.length === 0) return null;

  const dismiss = () => {
    localStorage.setItem(CHANGELOG_SEEN_KEY, CURRENT_VERSION);
    setEntries([]);
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/45 modal-backdrop" onClick={dismiss}>
      <div className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet max-h-[80lvh] overflow-y-auto"
        style={{ paddingBottom: 'max(20px, env(safe-area-inset-bottom))' }} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grabber" />
        <h3 className="text-[20px] font-extrabold tracking-[-0.02em] mb-3">{t('changelog.title')}</h3>
        {entries.map((entry) => (
          <div key={entry.version} className="mb-3">
            <p className="text-[13px] font-semibold text-[var(--color-label-2)] mb-1">
              {t('changelog.version', { version: entry.version })} · {entry.date}
            </p>
            <ul className="text-[15px] leading-[1.45] flex flex-col gap-1">
              {(locale === 'de' ? entry.de : entry.en).map((bullet, i) => (
                <li key={i} className="flex gap-2">
                  <span className="text-[var(--color-tint)]">·</span>
                  <span>{bullet}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
        <button onClick={dismiss}
          className="cta mt-2">
          {t('changelog.dismiss')}
        </button>
      </div>
    </div>
  );
}

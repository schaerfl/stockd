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
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 modal-backdrop" onClick={dismiss}>
      <div className="bg-white rounded-2xl p-5 mx-6 w-full max-w-sm modal-panel max-h-[70vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-lg font-bold text-forest-500 mb-1">{t('changelog.title')}</h3>
        {entries.map((entry) => (
          <div key={entry.version} className="mb-3">
            <p className="text-xs text-muted mb-1">
              {t('changelog.version', { version: entry.version })} · {entry.date}
            </p>
            <ul className="text-sm text-forest-500">
              {(locale === 'de' ? entry.de : entry.en).map((bullet, i) => (
                <li key={i} className="flex gap-2">
                  <span>·</span>
                  <span>{bullet}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
        <button onClick={dismiss}
          className="w-full p-3 rounded-xl bg-forest-500 text-white font-bold text-sm">
          {t('changelog.dismiss')}
        </button>
      </div>
    </div>
  );
}

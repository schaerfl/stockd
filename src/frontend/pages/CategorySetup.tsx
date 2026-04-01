import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useI18n } from '../i18n/I18nContext';

// Map seed category IDs to i18n keys
const CATEGORY_I18N: Record<string, string> = {
  'cat-produce': 'category.produce',
  'cat-dairy': 'category.dairy',
  'cat-meat': 'category.meat',
  'cat-bakery': 'category.bakery',
  'cat-frozen': 'category.frozen',
  'cat-beverages': 'category.beverages',
  'cat-snacks': 'category.snacks',
  'cat-personal-care': 'category.personalCare',
  'cat-cleaning': 'category.cleaning',
  'cat-other': 'category.other',
};

export default function CategorySetup() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [initialized, setInitialized] = useState(false);
  const [error, setError] = useState('');

  const { data: defaults = [], isLoading } = useQuery({
    queryKey: ['categories', 'defaults'],
    queryFn: api.getDefaultCategories,
  });

  // Get translated name for a category
  function translatedName(cat: { id: string; name: string }) {
    const key = CATEGORY_I18N[cat.id];
    return key ? t(key) : cat.name;
  }

  // Select all by default once data loads (useEffect avoids setState-during-render)
  useEffect(() => {
    if (defaults.length > 0 && !initialized) {
      setSelected(new Set(defaults.map((c) => c.id)));
      setInitialized(true);
    }
  }, [defaults, initialized]);

  const setupMutation = useMutation({
    mutationFn: (cats: Array<{ id: string; name: string }>) => api.setupCategories(cats),
    onSuccess: async () => {
      // Fetch updated categories so AppShell transitions instantly without loading flash
      await qc.fetchQuery({ queryKey: ['categories'], queryFn: api.getCategories, staleTime: 0 });
      navigate('/', { replace: true });
    },
    onError: (err: any) => setError(err.error || 'Failed to save categories'),
  });

  function toggleCategory(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    if (selected.size === defaults.length) {
      setSelected(new Set());
    } else {
      setSelected(new Set(defaults.map((c) => c.id)));
    }
  }

  return (
    <div className="flex flex-col h-dvh bg-warm-50">
      <div className="bg-forest-500 px-4 pb-4" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
        <h1 className="text-xl font-bold text-white">{t('categorySetup.title')}</h1>
        <p className="text-white/60 text-sm mt-1">{t('categorySetup.subtitle')}</p>
      </div>

      <div className="flex-1 overflow-y-auto px-3.5 pt-3 pb-3">
        {isLoading && <div className="text-center text-muted py-8">{t('common.loading')}</div>}
        {error && <div className="text-red-500 text-sm bg-red-50 p-3 rounded-xl mb-3">{error}</div>}

        {defaults.length > 0 && (
          <>
            <button onClick={toggleAll} className="text-sm font-semibold text-forest-500 mb-3">
              {selected.size === defaults.length ? t('categorySetup.deselectAll') : t('categorySetup.selectAll')}
            </button>

            <div className="space-y-2">
              {defaults.map((cat) => (
                <button
                  key={cat.id}
                  onClick={() => toggleCategory(cat.id)}
                  className={`w-full flex items-center gap-3 px-3.5 py-3 rounded-2xl border-1.5 transition-all
                    ${selected.has(cat.id)
                      ? 'bg-forest-500 border-forest-500 text-white'
                      : 'bg-white border-forest-500/10 text-forest-500'}`}
                >
                  <span className="text-xl">{cat.emoji}</span>
                  <span className="font-semibold text-[15px]">{translatedName(cat)}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="px-3.5 pt-2 space-y-2.5" style={{ paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom))' }}>
        <button
          onClick={() => setupMutation.mutate(defaults.filter((c) => selected.has(c.id)).map((c) => ({ id: c.id, name: translatedName(c) })))}
          disabled={setupMutation.isPending}
          className="w-full p-4 rounded-xl bg-forest-500 text-white font-bold text-base disabled:opacity-50"
        >
          {setupMutation.isPending
            ? t('categorySetup.saving')
            : t('categorySetup.confirm', { count: String(selected.size) })}
        </button>
        <button
          onClick={() => setupMutation.mutate([])
          }
          disabled={setupMutation.isPending}
          className="w-full text-center text-muted text-sm py-1"
        >
          {t('categorySetup.skip')}
        </button>
      </div>
    </div>
  );
}

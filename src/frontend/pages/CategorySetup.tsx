import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { CategoryGlyph } from '../lib/icons';
import { useI18n } from '../i18n/I18nContext';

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
    refetchOnMount: 'always',
  });

  function translatedName(cat: { id: string; name: string }) {
    const key = CATEGORY_I18N[cat.id];
    return key ? t(key) : cat.name;
  }

  useEffect(() => {
    if (defaults.length > 0 && !initialized) {
      setSelected(new Set(defaults.map((c) => c.id)));
      setInitialized(true);
    }
  }, [defaults, initialized]);

  const setupMutation = useMutation({
    mutationFn: (cats: Array<{ id: string; name: string }>) => api.setupCategories(cats),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['categories'] });
      navigate('/', { replace: true });
    },
    onError: (err: any) => setError(err.error || 'Failed to save categories'),
  });

  function toggleCategory(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  return (
    <div className="flex flex-col h-lvh bg-warm-50">
      <div className="px-3.5" style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}>
        <div className="flex items-center justify-between min-h-[38px]">
          <button onClick={() => setupMutation.mutate([])} className="text-forest-500 text-[15px]">
            {t('categorySetup.skip')}
          </button>
          <span className="text-[13px] text-[var(--color-label-2)]">{t('categorySetup.step', { current: '3', total: '3' })}</span>
          <button onClick={() => setupMutation.mutate(defaults.filter((c) => selected.has(c.id)).map((c) => ({ id: c.id, name: translatedName(c) })))}
            disabled={setupMutation.isPending}
            className="text-forest-500 text-[15px] font-semibold disabled:text-[var(--color-label-3)]">
            {t('categorySetup.done')}
          </button>
        </div>
      </div>

      <div className="lt-block" style={{ paddingTop: 16 }}>
        <h1>{t('categorySetup.title')}</h1>
        <p className="sub" style={{ fontSize: 16, lineHeight: 1.45, marginTop: 10 }}>{t('categorySetup.subtitle')}</p>
      </div>

      <div className="flex-1 overflow-y-auto px-3.5 pt-6 pb-3 scroll-container">
        {isLoading && <div className="text-center text-muted py-8 text-sm">{t('common.loading')}</div>}
        {error && <div className="text-red-500 text-sm bg-red-50 p-3 rounded-xl mb-3">{error}</div>}

        {defaults.length > 0 && (
          <>
            <div className="flex items-baseline justify-between mb-3 px-1.5">
              <span className="text-[32px] font-bold tracking-tight" style={{ fontFeatureSettings: '"tnum"' }}>
                {selected.size}
              </span>
              <span className="text-[13px] text-[var(--color-label-2)]">{t('categorySetup.selectedOf', { total: String(defaults.length) })}</span>
            </div>

            <div className="flex gap-2 flex-wrap">
              {defaults.map((cat) => (
                <button key={cat.id} onClick={() => toggleCategory(cat.id)}
                  className={`chip ${selected.has(cat.id) ? 'on' : ''}`}>
                  <CategoryGlyph emoji={cat.emoji} name={cat.name} size={15} />
                  <span>{translatedName(cat)}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="px-3.5 pt-2" style={{ paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom))' }}>
        <button
          onClick={() => setupMutation.mutate(defaults.filter((c) => selected.has(c.id)).map((c) => ({ id: c.id, name: translatedName(c) })))}
          disabled={setupMutation.isPending}
          className="cta">
          {setupMutation.isPending ? t('categorySetup.saving') : t('categorySetup.continue')}
        </button>
      </div>
    </div>
  );
}

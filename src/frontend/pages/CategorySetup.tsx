import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { IconTile } from '../lib/icons';
import { Check } from '../lib/ui-icons';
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
    onError: (err: any) => setError(err.error || t('errors.saveCategories')),
  });

  function toggleCategory(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  const save = () => setupMutation.mutate(defaults.filter((c) => selected.has(c.id)).map((c) => ({ id: c.id, name: translatedName(c) })));

  return (
    <div className="flex flex-col h-lvh bg-warm-50">
      <div className="flex-1 overflow-y-auto px-5 pb-4 scroll-container flex flex-col gap-3.5"
        style={{ paddingTop: 'max(24px, calc(env(safe-area-inset-top) + 16px))' }}>
        {/* Last step of onboarding: household first, then categories. */}
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-2 gap-1.5" aria-hidden="true">
            <span className="h-1.5 rounded-full bg-[var(--color-brand)]" />
            <span className="h-1.5 rounded-full bg-[var(--color-brand)]" />
          </div>
          <span className="text-[13px] font-semibold text-[var(--color-label-2)]">{t('categorySetup.step', { current: '2', total: '2' })}</span>
        </div>
        <h1 className="mt-2 text-[26px] font-extrabold leading-[1.1] tracking-[-0.04em]">{t('categorySetup.title')}</h1>
        <p className="text-[15px] leading-[1.45] text-[var(--color-label-2)] -mt-1">{t('categorySetup.subtitle')}</p>

        {isLoading && <div className="text-center text-[var(--color-label-2)] py-8 text-[14px]">{t('common.loading')}</div>}
        {error && <div className="auth-error" role="alert">{error}</div>}

        {defaults.length > 0 && (
          <div className="grid grid-cols-2 gap-2.5">
            {defaults.map((cat) => {
              const on = selected.has(cat.id);
              return (
                <button key={cat.id} type="button" aria-pressed={on} onClick={() => toggleCategory(cat.id)}
                  className={`rounded-[20px] flex flex-col gap-3 text-left bg-[var(--color-warm-100)] ${
                    on ? 'border-2 border-[var(--color-tint)] p-[13px]' : 'border border-[var(--color-separator)] p-3.5'}`}>
                  <span className="flex items-start justify-between">
                    <IconTile emoji={cat.emoji} name={cat.name} size={40} />
                    <span className={`w-6 h-6 rounded-full flex items-center justify-center ${
                      on ? 'bg-[var(--color-brand)] text-[var(--color-on-brand)]' : 'border-[1.5px] border-[var(--color-fill-2)]'}`}>
                      {on && <Check size={14} />}
                    </span>
                  </span>
                  <span className="text-[15px] font-bold leading-tight">{translatedName(cat)}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="shrink-0 px-5 pt-2 flex gap-2" style={{ paddingBottom: 'max(16px, env(safe-area-inset-bottom))' }}>
        <button onClick={() => setupMutation.mutate([])} disabled={setupMutation.isPending} className="gbtn !w-auto px-6">
          {t('categorySetup.skip')}
        </button>
        <button onClick={save} disabled={setupMutation.isPending} className="cta flex-1">
          {setupMutation.isPending
            ? t('categorySetup.saving')
            : t('categorySetup.continueCount', { selected: String(selected.size), total: String(defaults.length) })}
        </button>
      </div>
    </div>
  );
}

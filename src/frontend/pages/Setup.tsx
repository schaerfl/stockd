import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, House2, Users, BasketShopping } from '../lib/ui-icons';
import AuthLayout from '../components/AuthLayout';
import { api } from '../lib/api';
import { useI18n } from '../i18n/I18nContext';

export default function Setup() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [mode, setMode] = useState<'choice' | 'create' | 'join'>('choice');
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const qc = useQueryClient();

  async function navigateToCategorySetup() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['auth'] }),
      qc.prefetchQuery({ queryKey: ['categories', 'defaults'], queryFn: api.getDefaultCategories }),
    ]);
    navigate('/setup/categories');
  }

  const createMutation = useMutation({
    mutationFn: () => api.createHousehold(name),
    onSuccess: () => navigateToCategorySetup(),
    onError: (err: any) => setError(err.error || t('errors.generic')),
  });

  const joinMutation = useMutation({
    mutationFn: () => api.joinHousehold(code),
    onSuccess: () => navigateToCategorySetup(),
    onError: (err: any) => setError(err.error || t('errors.generic')),
  });

  // Called as a function, not rendered as a component, so the buttons are not
  // remounted on every keystroke in the forms below.
  function option({ which, icon: Icon, title, hint, tint }: {
    which: 'create' | 'join'; icon: typeof House2; title: string; hint: string; tint: boolean;
  }) {
    const on = mode === which;
    return (
      <button type="button" aria-expanded={on} onClick={() => { setMode(on ? 'choice' : which); setError(''); }}
        className={`grp w-full text-left p-4 flex items-center gap-3.5 ${on ? '!border-[var(--color-tint)] !border-2 !p-[15px]' : ''}`}>
        <span className={`ic-tile ${tint ? 'tint' : 'fill'} !w-11 !h-11 !rounded-[14px]`}><Icon size={20} /></span>
        <span className="flex-1 min-w-0">
          <span className="block text-[17px] font-bold tracking-[-0.015em]">{title}</span>
          <span className="block text-[13px] text-[var(--color-label-2)] mt-0.5">{hint}</span>
        </span>
        <ChevronRight size={16} className={`text-[var(--color-label-2)] shrink-0 transition-transform ${on ? 'rotate-90' : ''}`} />
      </button>
    );
  }

  return (
    <AuthLayout icon={BasketShopping} title={t('setup.title')} subtitle={t('setup.subtitle')}>
      {option({ which: "create", icon: House2, title: t('setup.createHousehold'), hint: t('setup.createHint'), tint: true })}
      {mode === 'create' && (
        <form onSubmit={(e) => { e.preventDefault(); createMutation.mutate(); }} className="flex flex-col gap-3.5">
          {error && <div className="auth-error" role="alert">{error}</div>}
          <div className="grp">
            <div className="auth-field">
              <label htmlFor="setup-name">{t('setup.householdName')}</label>
              <input id="setup-name" type="text" value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
            </div>
          </div>
          <button type="submit" disabled={createMutation.isPending} className="cta">
            {createMutation.isPending ? t('setup.creating') : t('setup.create')}
          </button>
        </form>
      )}

      {option({ which: "join", icon: Users, title: t('setup.joinWithCode'), hint: t('setup.joinHint'), tint: false })}
      {mode === 'join' && (
        <form onSubmit={(e) => { e.preventDefault(); joinMutation.mutate(); }} className="flex flex-col gap-3.5">
          {error && <div className="auth-error" role="alert">{error}</div>}
          <div className="grp">
            <div className="auth-field">
              <label htmlFor="setup-code">{t('setup.inviteCode')}</label>
              <input id="setup-code" type="text" value={code} autoComplete="off"
                onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={8} required autoFocus
                className="tabular-nums tracking-[0.2em]" />
            </div>
          </div>
          <button type="submit" disabled={joinMutation.isPending} className="cta">
            {joinMutation.isPending ? t('setup.joining') : t('setup.join')}
          </button>
        </form>
      )}
    </AuthLayout>
  );
}

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, Home, Users } from 'lucide-react';
import { api } from '../lib/api';
import { useI18n } from '../i18n/I18nContext';
import { pressable } from '../lib/a11y';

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

  if (mode === 'choice') {
    return (
      <div className="h-full bg-warm-50 flex flex-col items-center justify-start px-6 pt-20 pb-8 overflow-y-auto">
        <div className="w-full max-w-sm">
          <div className="text-center mb-12">
            <h1 className="wordmark">stock<span>'d</span></h1>
            <p className="text-muted text-sm mt-3">{t('setup.subtitle')}</p>
          </div>

          <p className="sh">{t('setup.title')}</p>
          <div className="grp">
            <div className="row" {...pressable(() => setMode('create'))}>
              <div className="ic ic-tile tint"><Home size={15} strokeWidth={1.8} /></div>
              <div className="nm">
                <div className="t">{t('setup.createHousehold')}</div>
              </div>
            </div>
            <div className="row" {...pressable(() => setMode('join'))}>
              <div className="ic"><Users size={14} strokeWidth={1.8} /></div>
              <div className="nm">
                <div className="t">{t('setup.joinWithCode')}</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full bg-warm-50 flex flex-col">
      <div className="px-3.5" style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}>
        <div className="flex items-center min-h-[38px]">
          <button onClick={() => { setMode('choice'); setError(''); }}
            className="flex items-center gap-0.5 text-forest-500 text-[15px]">
            <ChevronLeft size={18} strokeWidth={2.2} /> {t('setup.back')}
          </button>
        </div>
      </div>

      <div className="lt-block">
        <h1>{mode === 'create' ? t('setup.createTitle') : t('setup.joinTitle')}</h1>
      </div>

      <div className="flex-1 px-6 overflow-y-auto">
        {error && <div className="text-red-600 text-sm bg-red-50 p-3 rounded-xl mb-3">{error}</div>}
        {mode === 'create' ? (
          <form onSubmit={(e) => { e.preventDefault(); createMutation.mutate(); }} className="flex flex-col gap-3">
            <div className="grp">
              <div className="field">
                <label>{t('setup.householdName')}</label>
                <input type="text" value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
              </div>
            </div>
            <button type="submit" disabled={createMutation.isPending} className="cta mt-4">
              {createMutation.isPending ? t('setup.creating') : t('setup.create')}
            </button>
          </form>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); joinMutation.mutate(); }} className="flex flex-col gap-3">
            <input type="text" placeholder={t('setup.inviteCode')} value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={8} required autoFocus
              className="w-full p-4 rounded-xl bg-white text-center font-mono text-xl tracking-[0.3em] outline-none border border-[var(--color-separator)] focus:border-forest-500" />
            <button type="submit" disabled={joinMutation.isPending} className="cta mt-2">
              {joinMutation.isPending ? t('setup.joining') : t('setup.join')}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

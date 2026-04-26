import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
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
    // Refetch auth + prefetch defaults BEFORE navigating, so when CategorySetup
    // mounts the user already has household_id and the category list is ready.
    // Otherwise AppShell briefly re-renders <Setup/> and CategorySetup mounts
    // with empty defaults (user previously needed a manual reload).
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['auth'] }),
      qc.prefetchQuery({ queryKey: ['categories', 'defaults'], queryFn: api.getDefaultCategories }),
    ]);
    navigate('/setup/categories');
  }

  const createMutation = useMutation({
    mutationFn: () => api.createHousehold(name),
    onSuccess: () => navigateToCategorySetup(),
    onError: (err: any) => setError(err.error || 'Failed'),
  });

  const joinMutation = useMutation({
    mutationFn: () => api.joinHousehold(code),
    onSuccess: () => navigateToCategorySetup(),
    onError: (err: any) => setError(err.error || 'Failed'),
  });

  if (mode === 'choice') {
    return (
      <div className="h-full bg-warm-50 flex flex-col items-center justify-center p-6">
        <div className="w-full max-w-sm text-center">
          <h1 className="text-3xl font-bold text-forest-500 mb-2">{t('setup.title')}</h1>
          <p className="text-muted text-sm mb-10">{t('setup.subtitle')}</p>
          <button onClick={() => setMode('create')}
            className="w-full p-4 rounded-xl bg-forest-500 text-white font-bold text-base mb-3">
            {t('setup.createHousehold')}
          </button>
          <button onClick={() => setMode('join')}
            className="w-full p-4 rounded-xl bg-white border border-forest-500/15 text-forest-500 font-bold text-base">
            {t('setup.joinWithCode')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full bg-warm-50 flex flex-col items-center justify-center p-6">
      <div className="w-full max-w-sm">
        <button onClick={() => { setMode('choice'); setError(''); }} className="text-forest-500 font-semibold text-sm mb-6">← {t('setup.back')}</button>
        <h2 className="text-2xl font-bold text-forest-500 mb-6">
          {mode === 'create' ? t('setup.createTitle') : t('setup.joinTitle')}
        </h2>
        {error && <div className="text-red-600 text-sm bg-red-50 p-3 rounded-xl mb-3">{error}</div>}
        {mode === 'create' ? (
          <form onSubmit={(e) => { e.preventDefault(); createMutation.mutate(); }} className="flex flex-col gap-3">
            <input type="text" placeholder={t('setup.householdName')} value={name} onChange={(e) => setName(e.target.value)}
              className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none" required />
            <button type="submit" disabled={createMutation.isPending}
              className="w-full p-4 rounded-xl bg-forest-500 text-white font-bold text-base mt-2 disabled:opacity-50">
              {createMutation.isPending ? t('setup.creating') : t('setup.create')}
            </button>
          </form>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); joinMutation.mutate(); }} className="flex flex-col gap-3">
            <input type="text" placeholder={t('setup.inviteCode')} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())}
              maxLength={8} className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none text-center font-mono text-xl tracking-widest" required />
            <button type="submit" disabled={joinMutation.isPending}
              className="w-full p-4 rounded-xl bg-forest-500 text-white font-bold text-base mt-2 disabled:opacity-50">
              {joinMutation.isPending ? t('setup.joining') : t('setup.join')}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

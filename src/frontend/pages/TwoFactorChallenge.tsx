import { useState } from 'react';
import { useNavigate, useLocation } from 'react-router';
import { api } from '../lib/api';
import { useQueryClient } from '@tanstack/react-query';
import { useI18n } from '../i18n/I18nContext';

export default function TwoFactorChallenge() {
  const { t } = useI18n();
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();
  const tempToken = (location.state as { tempToken?: string })?.tempToken ?? '';

  if (!tempToken) {
    navigate('/login', { replace: true });
    return null;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await api.verify2fa({ tempToken, code });
      await qc.invalidateQueries({ queryKey: ['auth'] });
      navigate('/', { replace: true });
    } catch (err: any) {
      setError(err.error || 'Invalid code');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-warm-50 flex flex-col items-center justify-center p-6">
      <div className="w-full max-w-sm">
        <h1 className="text-3xl font-bold text-forest-500 mb-1">{t('twoFactor.title')}</h1>
        <p className="text-muted text-sm mb-8">{t('twoFactor.instructions')}</p>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          {error && <div className="text-red-600 text-sm bg-red-50 p-3 rounded-xl">{error}</div>}
          <input
            type="text"
            inputMode="numeric"
            pattern="\d{6}"
            maxLength={6}
            placeholder={t('twoFactor.placeholder')}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 text-center text-2xl font-semibold tracking-[0.3em] focus:border-forest-500 focus:bg-white outline-none"
            autoFocus
            required
          />
          <button
            type="submit"
            disabled={loading || code.length !== 6}
            className="w-full p-4 rounded-xl bg-forest-500 text-white font-bold text-base mt-2 disabled:opacity-50"
          >
            {loading ? t('twoFactor.verifying') : t('twoFactor.verify')}
          </button>
        </form>

        <button
          onClick={() => navigate('/login', { replace: true })}
          className="w-full text-center text-muted text-sm mt-6"
        >
          {t('twoFactor.backToLogin')}
        </button>
      </div>
    </div>
  );
}

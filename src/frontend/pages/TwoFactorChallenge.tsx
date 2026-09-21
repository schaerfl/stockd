import { useEffect, useState } from 'react';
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
  const inviteTarget = (location.state as { inviteTarget?: string })?.inviteTarget ?? '/';

  // Redirecting during render is a side effect — do it in an effect.
  useEffect(() => {
    if (!tempToken) navigate('/login', { replace: true });
  }, [tempToken, navigate]);

  if (!tempToken) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await api.verify2fa({ tempToken, code });
      await qc.invalidateQueries({ queryKey: ['auth'] });
      navigate(inviteTarget, { replace: true });
    } catch (err: any) {
      setError(err.error || 'Invalid code');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="h-full bg-warm-50 flex flex-col items-center justify-start px-6 pt-20 pb-8 overflow-y-auto">
      <div className="w-full max-w-sm">
        <div className="text-center mb-12">
          <h1 className="wordmark">stock<span>'d</span></h1>
          <p className="text-muted text-sm mt-3">{t('twoFactor.instructions')}</p>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          {error && <div className="text-red-600 text-sm bg-red-50 p-3 rounded-xl">{error}</div>}
          <input
            type="text" inputMode="numeric" pattern="\d{6}" maxLength={6}
            placeholder={t('twoFactor.placeholder')} value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            className="w-full p-4 rounded-xl bg-white text-[var(--color-label)] text-center text-2xl font-semibold tracking-[0.3em] outline-none border border-[var(--color-separator)] focus:border-forest-500"
            style={{ fontFeatureSettings: '"tnum"' }}
            autoFocus required
          />
          <button type="submit" disabled={loading || code.length !== 6} className="cta mt-2">
            {loading ? t('twoFactor.verifying') : t('twoFactor.verify')}
          </button>
        </form>

        <button onClick={() => navigate('/login', { replace: true })}
          className="w-full text-center text-muted text-[13px] mt-5">
          {t('twoFactor.backToLogin')}
        </button>
      </div>
    </div>
  );
}

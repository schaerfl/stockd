import { useEffect, useState } from 'react';
import { useNavigate, useLocation } from 'react-router';
import { api } from '../lib/api';
import { useQueryClient } from '@tanstack/react-query';
import { useI18n } from '../i18n/I18nContext';
import AuthLayout from '../components/AuthLayout';
import { ShieldCheck, ChevronLeft } from '../lib/ui-icons';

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
    <AuthLayout icon={ShieldCheck} title={t('twoFactor.title')} subtitle={t('twoFactor.instructions')}>
      <form onSubmit={handleSubmit} className="flex flex-col gap-3.5">
        {error && <div className="auth-error" role="alert">{error}</div>}
        <label htmlFor="otp" className="sr-only">{t('twoFactor.codeLabel')}</label>
        {/* One real input (so one-time-code autofill works) drawn as six boxes. */}
        <div className="relative">
          <input
            id="otp" type="text" inputMode="numeric" pattern="\d{6}" maxLength={6}
            autoComplete="one-time-code" value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            className="peer absolute inset-0 w-full h-full opacity-0 cursor-text"
            autoFocus required
          />
          <div className="grid grid-cols-6 gap-2 pointer-events-none" aria-hidden="true">
            {Array.from({ length: 6 }, (_, i) => (
              <span key={i}
                className={`h-14 rounded-[14px] flex items-center justify-center text-[24px] font-extrabold tabular-nums bg-[var(--color-warm-100)] ${
                  i === Math.min(code.length, 5) ? 'border-2 border-[var(--color-tint)]' : 'border border-[var(--color-separator)]'}`}>
                {code[i] ?? ''}
              </span>
            ))}
          </div>
        </div>
        <button type="submit" disabled={loading || code.length !== 6} className="cta">
          {loading ? t('twoFactor.verifying') : t('twoFactor.verify')}
        </button>
      </form>

      <button onClick={() => navigate('/login', { replace: true })} className="auth-link self-start">
        <ChevronLeft size={16} /> {t('twoFactor.backToLogin')}
      </button>
    </AuthLayout>
  );
}

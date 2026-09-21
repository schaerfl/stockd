import { useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../hooks/useAuth';
import { useI18n } from '../i18n/I18nContext';
import PasswordInput from '../components/PasswordInput';
import { ShoppingBasket, QrCode } from 'lucide-react';

export default function Login() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const { login } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const invite = searchParams.get('invite');
  // The regex keeps the param from becoming an open redirect target.
  const inviteTarget = invite && /^[A-Za-z0-9_-]+$/.test(invite) ? `/invite/${invite}` : '/';
  const qc = useQueryClient();
  const { t } = useI18n();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const result = await login.mutateAsync({ email, password });
      if (result.requires2fa) {
        navigate('/2fa', { state: { tempToken: result.tempToken, inviteTarget }, replace: true });
        return;
      }
      // Fire-and-forget: navigate immediately, let the auth refetch settle in
      // the background instead of blocking the transition on it.
      void qc.invalidateQueries({ queryKey: ['auth'] });
      navigate(inviteTarget);
    } catch (err: any) {
      setError(err.error || t('errors.login'));
    }
  }

  return (
    <div className="h-full bg-warm-50 flex flex-col items-center justify-start px-6 pt-16 pb-8 overflow-y-auto">
      <div className="w-full max-w-sm">
        {/* Left-aligned brand block, per the mockup: mark, then a greeting
            headline rather than a centred wordmark. */}
        <div className="mb-9">
          <div className="auth-mark"><ShoppingBasket size={30} strokeWidth={1.9} /></div>
          <h1 className="text-[34px] font-bold leading-tight tracking-[-0.025em] mt-6">
            {t('login.welcome')}
          </h1>
          <p className="text-muted text-[15px] leading-relaxed mt-2 max-w-[290px]">{t('login.subtitle')}</p>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          {error && <div className="text-red-600 text-sm bg-red-50 p-3 rounded-xl">{error}</div>}

          <div className="grp">
            <div className="field">
              <label>{t('login.email')}</label>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
            </div>
            <div className="h-px bg-[var(--color-separator)] mx-3.5" />
            <div className="field">
              <label>{t('login.password')}</label>
              <PasswordInput
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="w-full bg-transparent border-none outline-none p-0 pr-8 text-[15px]"
              />
            </div>
          </div>

          <button type="submit" disabled={login.isPending} className="cta mt-4">
            {login.isPending ? t('login.signingIn') : t('login.signIn')}
          </button>
        </form>

        <p className="text-right mt-3">
          <Link to="/forgot-password" className="text-muted text-[13px]">{t('login.forgotPassword')}</Link>
        </p>

        {/* Joining with a code is a first-class path, not buried in a link */}
        <Link to="/setup" className="gbtn mt-4 flex items-center justify-center gap-2 no-underline">
          <QrCode size={19} strokeWidth={1.8} />
          {t('login.joinWithCode')}
        </Link>

        <p className="text-center text-muted text-[13px] mt-6">
          {t('login.noAccount')} <Link to={inviteTarget !== '/' ? `/register?invite=${invite}` : '/register'} className="text-forest-500 font-semibold">{t('login.signUp')}</Link>
        </p>
      </div>
    </div>
  );
}

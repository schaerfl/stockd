import { useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../hooks/useAuth';
import { useI18n } from '../i18n/I18nContext';
import PasswordInput from '../components/PasswordInput';
import { BasketShopping, Users } from '../lib/ui-icons';
import AuthLayout from '../components/AuthLayout';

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
    <AuthLayout icon={BasketShopping} title={t('login.welcome')} subtitle={t('login.subtitle')}>
      <form onSubmit={handleSubmit} className="flex flex-col gap-3.5">
        {error && <div className="auth-error" role="alert">{error}</div>}

        <div className="grp">
          <div className="auth-field">
            <label htmlFor="login-email">{t('login.email')}</label>
            <input id="login-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
          </div>
          <div className="auth-field">
            <label htmlFor="login-password">{t('login.password')}</label>
            <PasswordInput id="login-password" value={password} onChange={(e) => setPassword(e.target.value)}
              required autoComplete="current-password" className="pr-10" />
          </div>
        </div>

        <button type="submit" disabled={login.isPending} className="cta">
          {login.isPending ? t('login.signingIn') : t('login.signIn')}
        </button>
      </form>

      <div className="flex justify-end -mt-1">
        <Link to="/forgot-password" className="auth-link">{t('login.forgotPassword')}</Link>
      </div>

      {/* Joining with a code is a first-class path, not buried in a link */}
      <Link to="/setup" className="gbtn flex items-center justify-center gap-2 no-underline">
        <Users size={18} />
        {t('login.joinWithCode')}
      </Link>

      <p className="text-center text-[15px] text-[var(--color-label-2)] mt-2">
        {t('login.noAccount')}{' '}
        <Link to={inviteTarget !== '/' ? `/register?invite=${invite}` : '/register'} className="font-bold text-[var(--color-tint)]">{t('login.signUp')}</Link>
      </p>
    </AuthLayout>
  );
}

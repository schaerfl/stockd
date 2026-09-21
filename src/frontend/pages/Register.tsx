import { useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../hooks/useAuth';
import { useI18n } from '../i18n/I18nContext';
import PasswordInput from '../components/PasswordInput';
import { BasketShopping } from '../lib/ui-icons';
import AuthLayout from '../components/AuthLayout';

export default function Register() {
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const { register, login } = useAuth();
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
      await register.mutateAsync({ username, email, password });
      await login.mutateAsync({ email, password });
      // Fire-and-forget: navigate immediately (same pattern as Login).
      void qc.invalidateQueries({ queryKey: ['auth'] });
      navigate(inviteTarget);
    } catch (err: any) {
      setError(err.error || t('errors.register'));
    }
  }

  return (
    <AuthLayout icon={BasketShopping} title={t('register.subtitle')} subtitle={t('register.lead')}>
      <form onSubmit={handleSubmit} className="flex flex-col gap-3.5">
        {error && <div className="auth-error" role="alert">{error}</div>}

        <div className="grp">
          <div className="auth-field">
            <label htmlFor="reg-username">{t('register.username')}</label>
            <input id="reg-username" type="text" value={username} onChange={(e) => setUsername(e.target.value)} required minLength={3} autoComplete="username" />
          </div>
          <div className="auth-field">
            <label htmlFor="reg-email">{t('register.email')}</label>
            <input id="reg-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
          </div>
          <div className="auth-field">
            <label htmlFor="reg-password">{t('register.password')}</label>
            <PasswordInput id="reg-password" value={password} onChange={(e) => setPassword(e.target.value)}
              required minLength={8} autoComplete="new-password" className="pr-10" />
          </div>
        </div>

        <button type="submit" disabled={register.isPending} className="cta">
          {register.isPending ? t('register.creating') : t('register.createAccount')}
        </button>
      </form>

      <p className="text-center text-[15px] text-[var(--color-label-2)] mt-2">
        {t('register.haveAccount')}{' '}
        <Link to={inviteTarget !== '/' ? `/login?invite=${invite}` : '/login'} className="font-bold text-[var(--color-tint)]">{t('register.signIn')}</Link>
      </p>
    </AuthLayout>
  );
}

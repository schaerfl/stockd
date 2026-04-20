import { useState } from 'react';
import { useNavigate, Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../hooks/useAuth';
import { useI18n } from '../i18n/I18nContext';
import PasswordInput from '../components/PasswordInput';

export default function Login() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const { login } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { t } = useI18n();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const result = await login.mutateAsync({ email, password });
      if (result.requires2fa) {
        navigate('/2fa', { state: { tempToken: result.tempToken }, replace: true });
        return;
      }
      await qc.invalidateQueries({ queryKey: ['auth'] });
      navigate('/');
    } catch (err: any) {
      setError(err.error || 'Login failed');
    }
  }

  return (
    <div className="h-full bg-warm-50 flex flex-col items-center justify-center p-6">
      <div className="w-full max-w-sm">
        <h1 className="text-3xl font-bold text-forest-500 mb-1">{t('login.title')}</h1>
        <p className="text-muted text-sm mb-8">{t('login.subtitle')}</p>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          {error && <div className="text-red-600 text-sm bg-red-50 p-3 rounded-xl">{error}</div>}
          <input type="email" placeholder={t('login.email')} value={email} onChange={(e) => setEmail(e.target.value)}
            className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none" required />
          <div>
            <PasswordInput placeholder={t('login.password')} value={password} onChange={(e) => setPassword(e.target.value)} required />
            <Link to="/forgot-password" className="text-forest-500 text-xs font-semibold mt-1.5 inline-block">
              {t('login.forgotPassword')}
            </Link>
          </div>
          <button type="submit" disabled={login.isPending}
            className="w-full p-4 rounded-xl bg-forest-500 text-white font-bold text-base mt-2 disabled:opacity-50">
            {login.isPending ? t('login.signingIn') : t('login.signIn')}
          </button>
        </form>

        <p className="text-center text-muted text-sm mt-6">
          {t('login.noAccount')} <Link to="/register" className="text-forest-500 font-semibold">{t('login.signUp')}</Link>
        </p>
      </div>
    </div>
  );
}

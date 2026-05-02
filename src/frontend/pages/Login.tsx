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
    <div className="h-full bg-warm-50 flex flex-col items-center justify-start px-6 pt-20 pb-8 overflow-y-auto">
      <div className="w-full max-w-sm">
        <div className="text-center mb-12">
          <h1 className="wordmark">stock<span>'d</span></h1>
          <p className="text-muted text-sm mt-3">{t('login.subtitle')}</p>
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

        <p className="text-center mt-5">
          <Link to="/forgot-password" className="text-forest-500 text-[13px]">{t('login.forgotPassword')}</Link>
        </p>
        <p className="text-center text-muted text-[13px] mt-2">
          {t('login.noAccount')} <Link to="/register" className="text-forest-500">{t('login.signUp')}</Link>
        </p>
      </div>
    </div>
  );
}

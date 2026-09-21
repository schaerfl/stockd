import { useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../hooks/useAuth';
import { useI18n } from '../i18n/I18nContext';
import PasswordInput from '../components/PasswordInput';
import { ShoppingBasket } from 'lucide-react';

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
      setError(err.error || 'Registration failed');
    }
  }

  return (
    <div className="h-full bg-warm-50 flex flex-col items-center justify-start px-6 pt-20 pb-8 overflow-y-auto">
      <div className="w-full max-w-sm">
        {/* Matches the Login brand block so the two screens feel continuous */}
        <div className="mb-9">
          <div className="auth-mark"><ShoppingBasket size={30} strokeWidth={1.9} /></div>
          <h1 className="text-[34px] font-bold leading-tight tracking-[-0.025em] mt-6">
            {t('register.subtitle')}
          </h1>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          {error && <div className="text-red-600 text-sm bg-red-50 p-3 rounded-xl">{error}</div>}

          <div className="grp">
            <div className="field">
              <label>{t('register.username')}</label>
              <input type="text" value={username} onChange={(e) => setUsername(e.target.value)} required minLength={3} autoComplete="username" />
            </div>
            <div className="h-px bg-[var(--color-separator)] mx-3.5" />
            <div className="field">
              <label>{t('register.email')}</label>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
            </div>
            <div className="h-px bg-[var(--color-separator)] mx-3.5" />
            <div className="field">
              <label>{t('register.password')}</label>
              <PasswordInput
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={8}
                className="w-full bg-transparent border-none outline-none p-0 pr-8 text-[15px]"
              />
            </div>
          </div>

          <button type="submit" disabled={register.isPending} className="cta mt-4">
            {register.isPending ? t('register.creating') : t('register.createAccount')}
          </button>
        </form>

        <p className="text-center text-muted text-[13px] mt-5">
          {t('register.haveAccount')} <Link to={inviteTarget !== '/' ? `/login?invite=${invite}` : '/login'} className="text-forest-500">{t('register.signIn')}</Link>
        </p>
      </div>
    </div>
  );
}

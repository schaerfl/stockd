import { useState } from 'react';
import { useNavigate, Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../hooks/useAuth';
import { useI18n } from '../i18n/I18nContext';

export default function Register() {
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const { register, login } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { t } = useI18n();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      await register.mutateAsync({ username, email, password });
      await login.mutateAsync({ email, password });
      await qc.invalidateQueries({ queryKey: ['auth'] });
      navigate('/');
    } catch (err: any) {
      setError(err.error || 'Registration failed');
    }
  }

  return (
    <div className="min-h-screen bg-warm-50 flex flex-col items-center justify-center p-6">
      <div className="w-full max-w-sm">
        <h1 className="text-3xl font-bold text-forest-500 mb-1">{t('register.title')}</h1>
        <p className="text-muted text-sm mb-8">{t('register.subtitle')}</p>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          {error && <div className="text-red-600 text-sm bg-red-50 p-3 rounded-xl">{error}</div>}
          <input type="text" placeholder={t('register.username')} value={username} onChange={(e) => setUsername(e.target.value)}
            className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none" required minLength={3} />
          <input type="email" placeholder={t('register.email')} value={email} onChange={(e) => setEmail(e.target.value)}
            className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none" required />
          <input type="password" placeholder={t('register.password')} value={password} onChange={(e) => setPassword(e.target.value)}
            className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none" required minLength={8} />
          <button type="submit" disabled={register.isPending}
            className="w-full p-4 rounded-xl bg-forest-500 text-white font-bold text-base mt-2 disabled:opacity-50">
            {register.isPending ? t('register.creating') : t('register.createAccount')}
          </button>
        </form>

        <p className="text-center text-muted text-sm mt-6">
          {t('register.haveAccount')} <Link to="/login" className="text-forest-500 font-semibold">{t('register.signIn')}</Link>
        </p>
      </div>
    </div>
  );
}

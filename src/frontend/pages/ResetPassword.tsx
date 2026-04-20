import { useState } from 'react';
import { useSearchParams, Link } from 'react-router';
import { useI18n } from '../i18n/I18nContext';
import { api } from '../lib/api';
import PasswordInput from '../components/PasswordInput';

export default function ResetPassword() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') || '';
  const { t } = useI18n();

  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await api.resetPassword({ token, new_password: password });
      setSuccess(true);
    } catch (err: any) {
      setError(err.error || t('resetPassword.error'));
    } finally {
      setLoading(false);
    }
  }

  if (!token) {
    return (
      <div className="h-full bg-warm-50 flex flex-col items-center justify-center p-6">
        <div className="w-full max-w-sm text-center">
          <h1 className="text-3xl font-bold text-forest-500 mb-2">{t('resetPassword.invalidTitle')}</h1>
          <p className="text-muted text-sm mb-6">{t('resetPassword.invalidMessage')}</p>
          <Link to="/login" className="text-forest-500 font-semibold">{t('resetPassword.backToLogin')}</Link>
        </div>
      </div>
    );
  }

  if (success) {
    return (
      <div className="h-full bg-warm-50 flex flex-col items-center justify-center p-6">
        <div className="w-full max-w-sm text-center">
          <h1 className="text-3xl font-bold text-forest-500 mb-2">{t('resetPassword.successTitle')}</h1>
          <p className="text-muted text-sm mb-6">{t('resetPassword.successMessage')}</p>
          <Link to="/login" className="inline-block w-full p-4 rounded-xl bg-forest-500 text-white font-bold text-base text-center">
            {t('resetPassword.backToLogin')}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full bg-warm-50 flex flex-col items-center justify-center p-6">
      <div className="w-full max-w-sm">
        <h1 className="text-3xl font-bold text-forest-500 mb-1">{t('resetPassword.title')}</h1>
        <p className="text-muted text-sm mb-8">{t('resetPassword.subtitle')}</p>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          {error && <div className="text-red-600 text-sm bg-red-50 p-3 rounded-xl">{error}</div>}
          <PasswordInput placeholder={t('resetPassword.newPassword')} value={password}
            onChange={(e) => setPassword(e.target.value)} required minLength={8} />
          <button type="submit" disabled={loading || !password}
            className="w-full p-4 rounded-xl bg-forest-500 text-white font-bold text-base mt-2 disabled:opacity-50">
            {loading ? t('resetPassword.resetting') : t('resetPassword.resetButton')}
          </button>
        </form>

        <p className="text-center text-muted text-sm mt-6">
          <Link to="/login" className="text-forest-500 font-semibold">{t('resetPassword.backToLogin')}</Link>
        </p>
      </div>
    </div>
  );
}

import { useState } from 'react';
import { useSearchParams, Link } from 'react-router';
import { useI18n } from '../i18n/I18nContext';
import { api } from '../lib/api';
import PasswordInput from '../components/PasswordInput';
import AuthLayout from '../components/AuthLayout';
import { BasketShopping, ChevronLeft } from '../lib/ui-icons';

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
      <AuthLayout icon={BasketShopping} title={t('resetPassword.invalidTitle')} subtitle={t('resetPassword.invalidMessage')}>
        <Link to="/login" className="auth-link self-start"><ChevronLeft size={16} /> {t('resetPassword.backToLogin')}</Link>
      </AuthLayout>
    );
  }

  if (success) {
    return (
      <AuthLayout icon={BasketShopping} title={t('resetPassword.successTitle')} subtitle={t('resetPassword.successMessage')}>
        <Link to="/login" className="cta flex items-center justify-center">{t('resetPassword.backToLogin')}</Link>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout icon={BasketShopping} title={t('resetPassword.title')} subtitle={t('resetPassword.subtitle')}>
      <form onSubmit={handleSubmit} className="flex flex-col gap-3.5">
        {error && <div className="auth-error" role="alert">{error}</div>}
        <div className="grp">
          <div className="auth-field">
            <label htmlFor="reset-password">{t('resetPassword.newPassword')}</label>
            <PasswordInput id="reset-password" value={password} onChange={(e) => setPassword(e.target.value)}
              required minLength={8} autoComplete="new-password" className="pr-10" />
          </div>
        </div>
        <button type="submit" disabled={loading || !password} className="cta">
          {loading ? t('resetPassword.resetting') : t('resetPassword.resetButton')}
        </button>
      </form>
      <Link to="/login" className="auth-link self-start"><ChevronLeft size={16} /> {t('resetPassword.backToLogin')}</Link>
    </AuthLayout>
  );
}

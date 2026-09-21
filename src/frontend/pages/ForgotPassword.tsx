import { useState } from 'react';
import { Link } from 'react-router';
import { useI18n } from '../i18n/I18nContext';
import { api } from '../lib/api';
import AuthLayout from '../components/AuthLayout';
import { BasketShopping, ChevronLeft } from '../lib/ui-icons';

export default function ForgotPassword() {
  const { t } = useI18n();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await api.forgotPassword(email);
      setSent(true);
    } catch (err: any) {
      setError(err.error || t('forgotPassword.error'));
    } finally {
      setLoading(false);
    }
  }

  if (sent) {
    return (
      <AuthLayout icon={BasketShopping} title={t('forgotPassword.sentTitle')} subtitle={t('forgotPassword.sentMessage')}>
        <Link to="/login" className="auth-link self-start"><ChevronLeft size={16} /> {t('forgotPassword.backToLogin')}</Link>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout icon={BasketShopping} title={t('forgotPassword.title')} subtitle={t('forgotPassword.subtitle')}>
      <form onSubmit={handleSubmit} className="flex flex-col gap-3.5">
        {error && <div className="auth-error" role="alert">{error}</div>}
        <div className="grp">
          <div className="auth-field">
            <label htmlFor="forgot-email">{t('forgotPassword.email')}</label>
            <input id="forgot-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" autoFocus />
          </div>
        </div>
        <button type="submit" disabled={loading || !email} className="cta">
          {loading ? t('forgotPassword.sending') : t('forgotPassword.sendLink')}
        </button>
      </form>
      <Link to="/login" className="auth-link self-start"><ChevronLeft size={16} /> {t('forgotPassword.backToLogin')}</Link>
    </AuthLayout>
  );
}

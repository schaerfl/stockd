import { useState } from 'react';
import { Link } from 'react-router';
import { useI18n } from '../i18n/I18nContext';
import { api } from '../lib/api';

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
      <div className="h-full bg-warm-50 flex flex-col items-center justify-center p-6">
        <div className="w-full max-w-sm text-center">
          <h1 className="text-3xl font-bold text-forest-500 mb-2">{t('forgotPassword.sentTitle')}</h1>
          <p className="text-muted text-sm mb-6">{t('forgotPassword.sentMessage')}</p>
          <Link to="/login" className="text-forest-500 font-semibold">{t('forgotPassword.backToLogin')}</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full bg-warm-50 flex flex-col items-center justify-center p-6">
      <div className="w-full max-w-sm">
        <h1 className="text-3xl font-bold text-forest-500 mb-1">{t('forgotPassword.title')}</h1>
        <p className="text-muted text-sm mb-8">{t('forgotPassword.subtitle')}</p>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          {error && <div className="text-red-600 text-sm bg-red-50 p-3 rounded-xl">{error}</div>}
          <input type="email" placeholder={t('forgotPassword.email')} value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none"
            required />
          <button type="submit" disabled={loading || !email}
            className="w-full p-4 rounded-xl bg-forest-500 text-white font-bold text-base mt-2 disabled:opacity-50">
            {loading ? t('forgotPassword.sending') : t('forgotPassword.sendLink')}
          </button>
        </form>

        <p className="text-center text-muted text-sm mt-6">
          <Link to="/login" className="text-forest-500 font-semibold">{t('forgotPassword.backToLogin')}</Link>
        </p>
      </div>
    </div>
  );
}

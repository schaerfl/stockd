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
      <div className="h-full bg-warm-50 flex flex-col items-center justify-start px-6 pt-20 pb-8 overflow-y-auto">
        <div className="w-full max-w-sm text-center">
          <h1 className="wordmark mb-6">stock<span>'d</span></h1>
          <h2 className="text-2xl font-semibold tracking-tight mb-2">{t('forgotPassword.sentTitle')}</h2>
          <p className="text-muted text-sm mb-6">{t('forgotPassword.sentMessage')}</p>
          <Link to="/login" className="text-forest-500 text-[13px]">{t('forgotPassword.backToLogin')}</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full bg-warm-50 flex flex-col items-center justify-start px-6 pt-20 pb-8 overflow-y-auto">
      <div className="w-full max-w-sm">
        <div className="text-center mb-12">
          <h1 className="wordmark">stock<span>'d</span></h1>
          <p className="text-muted text-sm mt-3">{t('forgotPassword.subtitle')}</p>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          {error && <div className="text-red-600 text-sm bg-red-50 p-3 rounded-xl">{error}</div>}
          <div className="grp">
            <div className="field">
              <label>{t('forgotPassword.email')}</label>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" autoFocus />
            </div>
          </div>
          <button type="submit" disabled={loading || !email} className="cta mt-4">
            {loading ? t('forgotPassword.sending') : t('forgotPassword.sendLink')}
          </button>
        </form>

        <p className="text-center mt-5">
          <Link to="/login" className="text-forest-500 text-[13px]">{t('forgotPassword.backToLogin')}</Link>
        </p>
      </div>
    </div>
  );
}

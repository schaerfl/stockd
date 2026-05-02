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
      <div className="h-full bg-warm-50 flex flex-col items-center justify-start px-6 pt-20 pb-8 overflow-y-auto">
        <div className="w-full max-w-sm text-center">
          <h1 className="wordmark mb-6">stock<span>'d</span></h1>
          <h2 className="text-2xl font-semibold tracking-tight mb-2">{t('resetPassword.invalidTitle')}</h2>
          <p className="text-muted text-sm mb-6">{t('resetPassword.invalidMessage')}</p>
          <Link to="/login" className="text-forest-500 text-[13px]">{t('resetPassword.backToLogin')}</Link>
        </div>
      </div>
    );
  }

  if (success) {
    return (
      <div className="h-full bg-warm-50 flex flex-col items-center justify-start px-6 pt-20 pb-8 overflow-y-auto">
        <div className="w-full max-w-sm text-center">
          <h1 className="wordmark mb-6">stock<span>'d</span></h1>
          <h2 className="text-2xl font-semibold tracking-tight mb-2">{t('resetPassword.successTitle')}</h2>
          <p className="text-muted text-sm mb-6">{t('resetPassword.successMessage')}</p>
          <Link to="/login" className="cta inline-block text-center">{t('resetPassword.backToLogin')}</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full bg-warm-50 flex flex-col items-center justify-start px-6 pt-20 pb-8 overflow-y-auto">
      <div className="w-full max-w-sm">
        <div className="text-center mb-12">
          <h1 className="wordmark">stock<span>'d</span></h1>
          <p className="text-muted text-sm mt-3">{t('resetPassword.subtitle')}</p>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          {error && <div className="text-red-600 text-sm bg-red-50 p-3 rounded-xl">{error}</div>}
          <div className="grp">
            <div className="field">
              <label>{t('resetPassword.newPassword')}</label>
              <PasswordInput
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={8}
                className="w-full bg-transparent border-none outline-none p-0 pr-8 text-[15px]"
              />
            </div>
          </div>
          <button type="submit" disabled={loading || !password} className="cta mt-4">
            {loading ? t('resetPassword.resetting') : t('resetPassword.resetButton')}
          </button>
        </form>

        <p className="text-center mt-5">
          <Link to="/login" className="text-forest-500 text-[13px]">{t('resetPassword.backToLogin')}</Link>
        </p>
      </div>
    </div>
  );
}

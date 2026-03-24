import { useState } from 'react';
import { useAuth } from '../hooks/useAuth';
import { api } from '../lib/api';
import TabBar from '../components/TabBar';

export default function Account() {
  const { user, logout } = useAuth();
  const [showSetup2fa, setShowSetup2fa] = useState(false);
  const [totpUri, setTotpUri] = useState('');
  const [totpSecret, setTotpSecret] = useState('');
  const [verifyCode, setVerifyCode] = useState('');
  const [setupError, setSetupError] = useState('');
  const [setupLoading, setSetupLoading] = useState(false);

  async function handleSetup2fa() {
    setSetupLoading(true);
    setSetupError('');
    try {
      const result = await api.setup2fa();
      setTotpUri(result.uri);
      setTotpSecret(result.secret);
      setShowSetup2fa(true);
    } catch (err: any) {
      setSetupError(err.error || 'Failed to set up 2FA');
    } finally {
      setSetupLoading(false);
    }
  }

  async function handleConfirm2fa(e: React.FormEvent) {
    e.preventDefault();
    setSetupLoading(true);
    setSetupError('');
    try {
      await api.confirm2fa(verifyCode);
      setShowSetup2fa(false);
      setVerifyCode('');
      window.location.reload();
    } catch (err: any) {
      setSetupError(err.error || 'Invalid code');
    } finally {
      setSetupLoading(false);
    }
  }

  if (!user) return null;

  return (
    <div className="min-h-screen bg-warm-50 pb-24">
      <div className="px-5 pt-14 pb-4">
        <h1 className="text-[26px] font-semibold text-forest-500">Account</h1>
      </div>

      <div className="px-5 space-y-4">
        {/* Profile Card */}
        <div className="bg-white rounded-2xl p-4 border border-black/6">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-12 h-12 rounded-full bg-forest-500 text-white flex items-center justify-center font-semibold text-lg">
              {user.username[0].toUpperCase()}
            </div>
            <div>
              <div className="font-semibold text-forest-500">{user.username}</div>
              <div className="text-muted text-sm">{user.email}</div>
            </div>
          </div>
        </div>

        {/* Two-Factor Auth */}
        <div className="bg-white rounded-2xl p-4 border border-black/6">
          <h2 className="font-semibold text-forest-500 mb-3">Two-Factor Authentication</h2>

          {!showSetup2fa ? (
            <button
              onClick={handleSetup2fa}
              disabled={setupLoading}
              className="w-full p-3 rounded-xl bg-forest-50 text-forest-500 font-medium text-sm disabled:opacity-50"
            >
              {setupLoading ? 'Setting up...' : 'Enable 2FA'}
            </button>
          ) : (
            <form onSubmit={handleConfirm2fa} className="space-y-3">
              <p className="text-sm text-muted">
                Scan this QR code with your authenticator app, or enter the secret manually:
              </p>
              <div className="bg-warm-50 rounded-xl p-3 text-xs font-mono text-forest-500 break-all select-all">
                {totpSecret}
              </div>
              {setupError && <div className="text-red-600 text-sm bg-red-50 p-3 rounded-xl">{setupError}</div>}
              <input
                type="text"
                inputMode="numeric"
                pattern="\d{6}"
                maxLength={6}
                placeholder="Enter 6-digit code"
                value={verifyCode}
                onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 text-center text-lg font-semibold tracking-widest focus:border-forest-500 focus:bg-white outline-none"
              />
              <button
                type="submit"
                disabled={setupLoading || verifyCode.length !== 6}
                className="w-full p-3 rounded-xl bg-forest-500 text-white font-bold text-sm disabled:opacity-50"
              >
                {setupLoading ? 'Verifying...' : 'Confirm & Enable'}
              </button>
              <button
                type="button"
                onClick={() => { setShowSetup2fa(false); setVerifyCode(''); setSetupError(''); }}
                className="w-full text-center text-muted text-sm"
              >
                Cancel
              </button>
            </form>
          )}
        </div>

        {/* Sign Out */}
        <button
          onClick={() => logout.mutate()}
          className="w-full p-4 rounded-2xl bg-white border border-black/6 text-red-500 font-semibold text-base"
        >
          Sign Out
        </button>
      </div>

      <TabBar />
    </div>
  );
}

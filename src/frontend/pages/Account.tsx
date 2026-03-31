import { useState, useEffect } from 'react';
import { useAuth } from '../hooks/useAuth';
import { useDarkMode } from '../hooks/useDarkMode';
import { useI18n } from '../i18n/I18nContext';
import { api } from '../lib/api';
import TabBar from '../components/TabBar';
import { Moon, Shield, ShieldCheck, LogOut, ChevronRight, Globe, Grid3X3, Trash2 } from 'lucide-react';
import { useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';

export default function Account() {
  const { user, logout } = useAuth();
  const { isDark, toggle: toggleDark } = useDarkMode();
  const { t, locale, setLocale } = useI18n();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [showSetup2fa, setShowSetup2fa] = useState(false);
  const [showDisable2fa, setShowDisable2fa] = useState(false);
  const [totpUri, setTotpUri] = useState('');
  const [totpSecret, setTotpSecret] = useState('');
  const [verifyCode, setVerifyCode] = useState('');
  const [setupError, setSetupError] = useState('');
  const [setupLoading, setSetupLoading] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [disablePassword, setDisablePassword] = useState('');
  const [disableCode, setDisableCode] = useState('');
  const [disableError, setDisableError] = useState('');
  const [disableLoading, setDisableLoading] = useState(false);
  const [showDeleteAccount, setShowDeleteAccount] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteError, setDeleteError] = useState('');

  const deleteAccountMutation = useMutation({
    mutationFn: () => api.deleteAccount({ email: user?.email ?? '', password: deletePassword }),
    onSuccess: () => { window.location.href = '/login'; },
    onError: (err: any) => { setDeleteError(err.error || 'Failed to delete account'); },
  });

  // Generate QR code when totpUri changes
  useEffect(() => {
    if (totpUri) {
      QRCode.toDataURL(totpUri, {
        width: 200,
        margin: 2,
        color: { dark: '#14291a', light: '#ffffff' },
      }).then(setQrDataUrl).catch(() => setQrDataUrl(''));
    }
  }, [totpUri]);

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
      setTotpUri('');
      setTotpSecret('');
      setQrDataUrl('');
      await qc.invalidateQueries({ queryKey: ['auth'] });
    } catch (err: any) {
      setSetupError(err.error || 'Invalid code');
    } finally {
      setSetupLoading(false);
    }
  }

  async function handleDisable2fa(e: React.FormEvent) {
    e.preventDefault();
    setDisableLoading(true);
    setDisableError('');
    try {
      await api.disable2fa({ password: disablePassword, code: disableCode });
      setShowDisable2fa(false);
      setDisablePassword('');
      setDisableCode('');
      await qc.invalidateQueries({ queryKey: ['auth'] });
    } catch (err: any) {
      setDisableError(err.error || 'Failed to disable 2FA');
    } finally {
      setDisableLoading(false);
    }
  }

  if (!user) return null;

  return (
    <div className="flex flex-col h-dvh bg-warm-50">
      {/* Header */}
      <div className="bg-forest-500 px-4 pb-4" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
        <h1 className="text-xl font-bold text-white">{t('account.title')}</h1>
      </div>

      <div className="flex-1 overflow-y-auto px-3.5 pt-3 pb-3">
        {/* Profile Card */}
        <div className="bg-white rounded-2xl p-3.5 border border-black/6 mb-2.5">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-full bg-forest-500 text-white flex items-center justify-center font-bold text-lg">
              {user.username[0].toUpperCase()}
            </div>
            <div className="flex-1">
              <div className="font-bold text-forest-500 text-[15px]">{user.username}</div>
              <div className="text-muted text-xs mt-0.5">{user.email}</div>
            </div>
          </div>
        </div>

        {/* Settings sections */}
        <p className="text-[11px] font-bold tracking-wider uppercase text-muted mt-4 mb-2">{t('account.preferences')}</p>
        <div className="bg-white rounded-2xl border border-black/6 overflow-hidden mb-2.5">
          {/* Dark Mode */}
          <div className="flex items-center gap-3 px-3.5 py-3 cursor-pointer" onClick={toggleDark}>
            <div className="w-8 h-8 rounded-lg bg-forest-50 flex items-center justify-center">
              <Moon size={16} className="text-forest-500" />
            </div>
            <div className="flex-1">
              <div className="text-[15px] font-semibold text-forest-500">{t('account.darkMode')}</div>
            </div>
            <div className={`toggle-track ${isDark ? 'active' : ''}`}>
              <div className="toggle-knob" />
            </div>
          </div>
          {/* Language */}
          <div className="flex items-center gap-3 px-3.5 py-3 border-t border-forest-500/7">
            <div className="w-8 h-8 rounded-lg bg-forest-50 flex items-center justify-center">
              <Globe size={16} className="text-forest-500" />
            </div>
            <div className="flex-1">
              <div className="text-[15px] font-semibold text-forest-500">{t('account.language')}</div>
            </div>
            <select value={locale} onChange={(e) => setLocale(e.target.value)}
              className="bg-warm-100 rounded-xl px-3 py-1.5 text-sm font-semibold text-forest-500 outline-none border-1.5 border-transparent focus:border-forest-500">
              <option value="en">English</option>
              <option value="de">Deutsch</option>
            </select>
          </div>
          {/* Categories */}
          <div className="flex items-center gap-3 px-3.5 py-3 border-t border-forest-500/7 cursor-pointer" onClick={() => navigate('/setup/categories')}>
            <div className="w-8 h-8 rounded-lg bg-forest-50 flex items-center justify-center">
              <Grid3X3 size={16} className="text-forest-500" />
            </div>
            <div className="flex-1">
              <div className="text-[15px] font-semibold text-forest-500">{t('account.categories')}</div>
            </div>
            <ChevronRight size={16} className="text-muted" />
          </div>
        </div>

        <p className="text-[11px] font-bold tracking-wider uppercase text-muted mt-4 mb-2">{t('account.security')}</p>
        <div className="bg-white rounded-2xl border border-black/6 overflow-hidden mb-2.5">
          {user.totp_enabled ? (
            <>
              <div className="flex items-center gap-3 px-3.5 py-3">
                <div className="w-8 h-8 rounded-lg bg-forest-50 flex items-center justify-center">
                  <ShieldCheck size={16} className="text-forest-500" />
                </div>
                <div className="flex-1">
                  <div className="text-[15px] font-semibold text-forest-500">{t('account.twoFactor')}</div>
                  <div className="text-xs text-forest-500 font-medium mt-0.5">{t('account.twoFactorEnabled')}</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => { setShowDisable2fa(true); setDisableError(''); }}
                className="w-full flex items-center gap-3 px-3.5 py-3 border-t border-forest-500/7 text-left"
              >
                <div className="w-8 h-8 rounded-lg bg-red-50 flex items-center justify-center">
                  <Shield size={16} className="text-red-400" />
                </div>
                <div className="flex-1">
                  <div className="text-[15px] font-semibold text-red-400">{t('account.disable2fa')}</div>
                </div>
                <ChevronRight size={16} className="text-muted" />
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={handleSetup2fa}
              disabled={setupLoading}
              className="w-full flex items-center gap-3 px-3.5 py-3 cursor-pointer text-left disabled:opacity-50"
            >
              <div className="w-8 h-8 rounded-lg bg-forest-50 flex items-center justify-center">
                <Shield size={16} className="text-forest-500" />
              </div>
              <div className="flex-1">
                <div className="text-[15px] font-semibold text-forest-500">
                  {setupLoading ? t('account.settingUp') : t('account.twoFactor')}
                </div>
                <div className="text-xs text-muted mt-0.5">{t('account.twoFactorDesc')}</div>
              </div>
              <ChevronRight size={16} className="text-muted" />
            </button>
          )}
        </div>

        {/* 2FA Setup Modal */}
        {showSetup2fa && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 modal-backdrop" onClick={() => { setShowSetup2fa(false); setVerifyCode(''); setSetupError(''); }}>
            <div className="bg-white rounded-2xl p-5 mx-6 w-full max-w-sm modal-panel" onClick={(e) => e.stopPropagation()}>
              <h3 className="text-lg font-bold text-forest-500 mb-1">{t('account.setup2fa')}</h3>
              <p className="text-sm text-muted mb-3">
                {t('account.scanQr')}
              </p>

              {/* QR Code */}
              {qrDataUrl && (
                <div className="flex justify-center mb-3">
                  <img src={qrDataUrl} alt="TOTP QR Code" className="w-48 h-48 rounded-xl" />
                </div>
              )}

              {/* Manual secret */}
              <p className="text-xs text-muted mb-1">{t('account.manualSecret')}</p>
              <div className="bg-warm-50 rounded-xl p-2.5 text-xs font-mono text-forest-500 break-all select-all mb-3">
                {totpSecret}
              </div>

              {setupError && <div className="text-red-500 text-sm bg-red-50 p-2.5 rounded-xl mb-3">{setupError}</div>}

              <form onSubmit={handleConfirm2fa} className="space-y-2.5">
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="\d{6}"
                  maxLength={6}
                  placeholder={t('account.codePlaceholder')}
                  value={verifyCode}
                  onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 text-center text-lg font-semibold tracking-widest focus:border-forest-500 focus:bg-white outline-none"
                />
                <button
                  type="submit"
                  disabled={setupLoading || verifyCode.length !== 6}
                  className="w-full p-3 rounded-xl bg-forest-500 text-white font-bold text-sm disabled:opacity-50"
                >
                  {setupLoading ? t('account.verifying') : t('account.confirmEnable')}
                </button>
                <button
                  type="button"
                  onClick={() => { setShowSetup2fa(false); setVerifyCode(''); setSetupError(''); }}
                  className="w-full text-center text-muted text-sm py-1"
                >
                  {t('account.cancel')}
                </button>
              </form>
            </div>
          </div>
        )}

        {/* Disable 2FA Modal */}
        {showDisable2fa && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 modal-backdrop" onClick={() => { setShowDisable2fa(false); setDisablePassword(''); setDisableCode(''); setDisableError(''); }}>
            <div className="bg-white rounded-2xl p-5 mx-6 w-full max-w-sm modal-panel" onClick={(e) => e.stopPropagation()}>
              <h3 className="text-lg font-bold text-red-500 mb-1">{t('account.disable2faTitle')}</h3>
              <p className="text-sm text-muted mb-3">{t('account.disable2faDesc')}</p>

              {disableError && <div className="text-red-500 text-sm bg-red-50 p-2.5 rounded-xl mb-3">{disableError}</div>}

              <form onSubmit={handleDisable2fa} className="space-y-2.5">
                <input
                  type="password"
                  placeholder={t('account.password')}
                  value={disablePassword}
                  onChange={(e) => setDisablePassword(e.target.value)}
                  className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none"
                />
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="\d{6}"
                  maxLength={6}
                  placeholder={t('account.codePlaceholder')}
                  value={disableCode}
                  onChange={(e) => setDisableCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 text-center text-lg font-semibold tracking-widest focus:border-forest-500 focus:bg-white outline-none"
                />
                <button
                  type="submit"
                  disabled={disableLoading || !disablePassword || disableCode.length !== 6}
                  className="w-full p-3 rounded-xl bg-red-500 text-white font-bold text-sm disabled:opacity-50"
                >
                  {disableLoading ? t('account.disabling') : t('account.disable')}
                </button>
                <button
                  type="button"
                  onClick={() => { setShowDisable2fa(false); setDisablePassword(''); setDisableCode(''); setDisableError(''); }}
                  className="w-full text-center text-muted text-sm py-1"
                >
                  {t('account.cancel')}
                </button>
              </form>
            </div>
          </div>
        )}

        {/* Sign Out & Delete */}
        <div className="mt-6 space-y-2.5">
          <button
            onClick={() => logout.mutate()}
            className="w-full bg-white rounded-2xl border border-black/6 overflow-hidden"
          >
            <div className="flex items-center gap-3 px-3.5 py-3">
              <div className="w-8 h-8 rounded-lg bg-red-50 flex items-center justify-center">
                <LogOut size={16} className="text-red-500" />
              </div>
              <span className="text-[15px] font-semibold text-red-500">{t('account.signOut')}</span>
            </div>
          </button>
          <button
            onClick={() => setShowDeleteAccount(true)}
            className="w-full bg-white rounded-2xl border border-black/6 overflow-hidden"
          >
            <div className="flex items-center gap-3 px-3.5 py-3">
              <div className="w-8 h-8 rounded-lg bg-red-50 flex items-center justify-center">
                <Trash2 size={16} className="text-red-500" />
              </div>
              <span className="text-[15px] font-semibold text-red-500">{t('account.deleteAccount')}</span>
            </div>
          </button>
        </div>

        {/* Delete Account Modal */}
        {showDeleteAccount && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 modal-backdrop" onClick={() => { setShowDeleteAccount(false); setDeletePassword(''); setDeleteError(''); }}>
            <div className="bg-white rounded-2xl p-5 mx-6 w-full max-w-sm modal-panel" onClick={(e) => e.stopPropagation()}>
              <h3 className="text-lg font-bold text-red-500 mb-1">{t('account.deleteAccountTitle')}</h3>
              <p className="text-sm text-muted mb-3">{t('account.deleteAccountMessage')}</p>
              {deleteError && <div className="text-red-500 text-sm bg-red-50 p-2.5 rounded-xl mb-3">{deleteError}</div>}
              <input
                type="password"
                placeholder={t('account.password')}
                value={deletePassword}
                onChange={(e) => setDeletePassword(e.target.value)}
                className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none mb-3"
              />
              <div className="flex gap-2">
                <button onClick={() => { setShowDeleteAccount(false); setDeletePassword(''); setDeleteError(''); }}
                  className="flex-1 p-3 rounded-xl bg-warm-100 text-forest-500 font-semibold text-sm">
                  {t('account.cancel')}
                </button>
                <button
                  onClick={() => deleteAccountMutation.mutate()}
                  disabled={!deletePassword || deleteAccountMutation.isPending}
                  className="flex-1 p-3 rounded-xl bg-red-500 text-white font-bold text-sm disabled:opacity-50">
                  {deleteAccountMutation.isPending ? t('account.deleting') : t('account.deleteAccountConfirm')}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      <TabBar />
    </div>
  );
}

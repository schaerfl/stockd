import { useState, useEffect, useRef } from 'react';
import { useAuth } from '../hooks/useAuth';
import { useDarkMode } from '../hooks/useDarkMode';
import { useI18n } from '../i18n/I18nContext';
import { api } from '../lib/api';
import TabBar from '../components/TabBar';
import PasswordInput from '../components/PasswordInput';
import { Moon, Shield, ShieldCheck, LogOut, ChevronRight, Globe, Grid3X3, Trash2, Camera, KeyRound, UserPen } from 'lucide-react';
import { useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';

export default function Account() {
  const { user, logout } = useAuth();
  const { isDark, toggle: toggleDark } = useDarkMode();
  const { t, locale, setLocale } = useI18n();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 2FA setup state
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

  // Delete account state
  const [showDeleteAccount, setShowDeleteAccount] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteError, setDeleteError] = useState('');

  // Edit profile state
  const [showEditProfile, setShowEditProfile] = useState(false);
  const [editUsername, setEditUsername] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [profileError, setProfileError] = useState('');

  // Change password state
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [passwordSuccess, setPasswordSuccess] = useState(false);

  const deleteAccountMutation = useMutation({
    mutationFn: () => api.deleteAccount(deletePassword),
    onSuccess: () => { window.location.href = '/login'; },
    onError: (err: any) => { setDeleteError(err.error || 'Failed to delete account'); },
  });

  const updateProfileMutation = useMutation({
    mutationFn: (data: { username?: string; email?: string }) => api.updateProfile(data),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['auth'] });
      setShowEditProfile(false);
      setProfileError('');
    },
    onError: (err: any) => { setProfileError(err.error || 'Failed to update profile'); },
  });

  const changePasswordMutation = useMutation({
    mutationFn: () => api.changePassword({ current_password: currentPassword, new_password: newPassword }),
    onSuccess: () => {
      setPasswordSuccess(true);
      setCurrentPassword('');
      setNewPassword('');
      setTimeout(() => { setShowChangePassword(false); setPasswordSuccess(false); }, 1500);
    },
    onError: (err: any) => { setPasswordError(err.error || 'Failed to change password'); },
  });

  const uploadAvatarMutation = useMutation({
    mutationFn: (file: File) => api.uploadAvatar(file),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['auth'] }),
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

  function handleAvatarClick() {
    fileInputRef.current?.click();
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) uploadAvatarMutation.mutate(file);
  }

  function openEditProfile() {
    setEditUsername(user?.username ?? '');
    setEditEmail(user?.email ?? '');
    setProfileError('');
    setShowEditProfile(true);
  }

  if (!user) return null;

  return (
    <div className="has-tab-bar flex flex-col h-lvh bg-warm-50">
      {/* Sign out lives in the Account group at the bottom — a second copy up
          here was two controls for one action. */}
      <div style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }} />

      <div className="lt-block">
        <h1>{t('account.title')}</h1>
      </div>

      <div className="flex-1 overflow-y-auto px-3.5 pt-2 pb-3 scroll-container">
        {/* Profile Card */}
        <div className="grp mb-3">
          <div className="row" style={{ padding: '14px' }}>
            <button onClick={handleAvatarClick} className="relative shrink-0">
              {user.avatar_url ? (
                <img src={user.avatar_url} alt={user.username} className="w-[52px] h-[52px] rounded-full object-cover" />
              ) : (
                <div className="w-[52px] h-[52px] rounded-full bg-forest-500 text-white flex items-center justify-center font-semibold text-xl">
                  {user.username[0].toUpperCase()}
                </div>
              )}
              <div className="absolute -bottom-0.5 -right-0.5 w-5 h-5 rounded-full bg-forest-500 flex items-center justify-center border-2 border-white">
                <Camera size={10} className="text-white" />
              </div>
              <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={handleFileChange} />
            </button>
            <div className="nm">
              <div className="t" style={{ fontSize: 18, fontWeight: 700 }}>{user.username}</div>
              <div className="s">{user.email}</div>
              {/* Role badge — mirrors the household role shown in Family */}
              {user.household_role && (
                <span className="role-badge mt-1.5">
                  {t(user.household_role === 'admin' ? 'family.admin' : 'family.member')}
                </span>
              )}
            </div>
            <button onClick={openEditProfile} className="hbtn shrink-0">
              <UserPen size={14} strokeWidth={1.7} />
            </button>
          </div>
        </div>

        {/* Preferences */}
        <p className="sh">{t('account.preferences')}</p>
        <div className="grp">
          <div className="row" onClick={toggleDark}>
            <div className="ic ic-tile fill"><Moon size={14} strokeWidth={1.7} /></div>
            <div className="nm"><div className="t">{t('account.darkMode')}</div></div>
            <div className={`toggle-track ${isDark ? 'active' : ''}`}><div className="toggle-knob" /></div>
          </div>
          <div className="row">
            <div className="ic ic-tile fill"><Globe size={14} strokeWidth={1.7} /></div>
            <div className="nm"><div className="t">{t('account.language')}</div></div>
            {/* The select's own caret is the affordance here — a ChevronRight
                as well read as two competing controls in one row. */}
            <select value={locale} onChange={(e) => setLocale(e.target.value)} aria-label={t('account.language')}>
              <option value="en">English</option>
              <option value="de">Deutsch</option>
            </select>
          </div>
          <div className="row" onClick={() => navigate('/setup/categories')}>
            <div className="ic ic-tile fill"><Grid3X3 size={14} strokeWidth={1.7} /></div>
            <div className="nm"><div className="t">{t('account.categories')}</div></div>
            <ChevronRight size={14} className="text-[var(--color-label-3)] shrink-0" strokeWidth={2.2} />
          </div>
        </div>

        <p className="sh">{t('account.security')}</p>
        <div className="grp">
          <button type="button" onClick={() => { setShowChangePassword(true); setPasswordError(''); setPasswordSuccess(false); }}
            className="row w-full text-left">
            <div className="ic ic-tile fill"><KeyRound size={14} strokeWidth={1.7} /></div>
            <div className="nm"><div className="t">{t('account.changePassword')}</div></div>
            <ChevronRight size={14} className="text-[var(--color-label-3)] shrink-0" strokeWidth={2.2} />
          </button>

          {user.totp_enabled ? (
            <>
              <div className="row">
                <div className="ic ic-tile fill"><ShieldCheck size={14} strokeWidth={1.7} /></div>
                <div className="nm"><div className="t">{t('account.twoFactor')}</div></div>
                <span className="text-forest-500 text-[14px]">{t('account.twoFactorEnabled')}</span>
              </div>
              <button type="button" onClick={() => { setShowDisable2fa(true); setDisableError(''); }}
                className="row w-full text-left">
                <div className="ic ic-tile warn"><Shield size={14} strokeWidth={1.7} /></div>
                <div className="nm"><div className="t" style={{ color: 'var(--color-warn)' }}>{t('account.disable2fa')}</div></div>
                <ChevronRight size={14} className="text-[var(--color-label-3)] shrink-0" strokeWidth={2.2} />
              </button>
            </>
          ) : (
            <button type="button" onClick={handleSetup2fa} disabled={setupLoading}
              className="row w-full text-left disabled:opacity-50">
              <div className="ic ic-tile fill"><Shield size={14} strokeWidth={1.7} /></div>
              <div className="nm">
                <div className="t">{setupLoading ? t('account.settingUp') : t('account.twoFactor')}</div>
                <div className="s">{t('account.twoFactorDesc')}</div>
              </div>
              <ChevronRight size={14} className="text-[var(--color-label-3)] shrink-0" strokeWidth={2.2} />
            </button>
          )}
        </div>

        {/* 2FA Setup Modal */}
        {showSetup2fa && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 modal-backdrop" onClick={() => { setShowSetup2fa(false); setVerifyCode(''); setSetupError(''); }}>
            <div className="bg-white rounded-2xl p-5 mx-6 w-full max-w-sm modal-panel" onClick={(e) => e.stopPropagation()}>
              <h3 className="text-lg font-bold text-forest-500 mb-1">{t('account.setup2fa')}</h3>
              <p className="text-sm text-muted mb-3">{t('account.scanQr')}</p>
              {qrDataUrl && (
                <div className="flex justify-center mb-3">
                  <img src={qrDataUrl} alt="TOTP QR Code" className="w-48 h-48 rounded-xl" />
                </div>
              )}
              <p className="text-xs text-muted mb-1">{t('account.manualSecret')}</p>
              <div className="bg-warm-50 rounded-xl p-2.5 text-xs font-mono text-forest-500 break-all select-all mb-3">
                {totpSecret}
              </div>
              {setupError && <div className="text-red-500 text-sm bg-red-50 p-2.5 rounded-xl mb-3">{setupError}</div>}
              <form onSubmit={handleConfirm2fa} className="space-y-2.5">
                <input
                  type="text" inputMode="numeric" pattern="\d{6}" maxLength={6}
                  placeholder={t('account.codePlaceholder')} value={verifyCode}
                  onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 text-center text-lg font-semibold tracking-widest focus:border-forest-500 focus:bg-white outline-none"
                />
                <button type="submit" disabled={setupLoading || verifyCode.length !== 6}
                  className="w-full p-3 rounded-xl bg-forest-500 text-white font-bold text-sm disabled:opacity-50">
                  {setupLoading ? t('account.verifying') : t('account.confirmEnable')}
                </button>
                <button type="button" onClick={() => { setShowSetup2fa(false); setVerifyCode(''); setSetupError(''); }}
                  className="w-full text-center text-muted text-sm py-1">{t('account.cancel')}</button>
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
                <PasswordInput placeholder={t('account.password')} value={disablePassword}
                  onChange={(e) => setDisablePassword(e.target.value)} />
                <input type="text" inputMode="numeric" pattern="\d{6}" maxLength={6}
                  placeholder={t('account.codePlaceholder')} value={disableCode}
                  onChange={(e) => setDisableCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 text-center text-lg font-semibold tracking-widest focus:border-forest-500 focus:bg-white outline-none"
                />
                <button type="submit" disabled={disableLoading || !disablePassword || disableCode.length !== 6}
                  className="w-full p-3 rounded-xl bg-red-500 text-white font-bold text-sm disabled:opacity-50">
                  {disableLoading ? t('account.disabling') : t('account.disable')}
                </button>
                <button type="button" onClick={() => { setShowDisable2fa(false); setDisablePassword(''); setDisableCode(''); setDisableError(''); }}
                  className="w-full text-center text-muted text-sm py-1">{t('account.cancel')}</button>
              </form>
            </div>
          </div>
        )}

        {/* Edit Profile Modal */}
        {showEditProfile && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 modal-backdrop" onClick={() => setShowEditProfile(false)}>
            <div className="bg-white rounded-2xl p-5 mx-6 w-full max-w-sm modal-panel" onClick={(e) => e.stopPropagation()}>
              <h3 className="text-lg font-bold text-forest-500 mb-3">{t('account.editProfile')}</h3>
              {profileError && <div className="text-red-500 text-sm bg-red-50 p-2.5 rounded-xl mb-3">{profileError}</div>}
              <form onSubmit={(e) => {
                e.preventDefault();
                const updates: { username?: string; email?: string } = {};
                if (editUsername !== user.username) updates.username = editUsername;
                if (editEmail !== user.email) updates.email = editEmail;
                if (Object.keys(updates).length > 0) updateProfileMutation.mutate(updates);
                else setShowEditProfile(false);
              }} className="space-y-2.5">
                <div>
                  <label className="text-xs font-semibold text-muted mb-1 block">{t('account.username')}</label>
                  <input type="text" value={editUsername} onChange={(e) => setEditUsername(e.target.value)}
                    className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none"
                    required minLength={3} maxLength={32} />
                </div>
                <div>
                  <label className="text-xs font-semibold text-muted mb-1 block">{t('account.emailLabel')}</label>
                  <input type="email" value={editEmail} onChange={(e) => setEditEmail(e.target.value)}
                    className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none"
                    required />
                </div>
                <button type="submit" disabled={updateProfileMutation.isPending}
                  className="w-full p-3 rounded-xl bg-forest-500 text-white font-bold text-sm disabled:opacity-50">
                  {updateProfileMutation.isPending ? t('account.saving') : t('account.save')}
                </button>
                <button type="button" onClick={() => setShowEditProfile(false)}
                  className="w-full text-center text-muted text-sm py-1">{t('account.cancel')}</button>
              </form>
            </div>
          </div>
        )}

        {/* Change Password Modal */}
        {showChangePassword && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 modal-backdrop" onClick={() => { setShowChangePassword(false); setCurrentPassword(''); setNewPassword(''); }}>
            <div className="bg-white rounded-2xl p-5 mx-6 w-full max-w-sm modal-panel" onClick={(e) => e.stopPropagation()}>
              <h3 className="text-lg font-bold text-forest-500 mb-3">{t('account.changePassword')}</h3>
              {passwordError && <div className="text-red-500 text-sm bg-red-50 p-2.5 rounded-xl mb-3">{passwordError}</div>}
              {passwordSuccess && <div className="text-forest-500 text-sm bg-forest-50 p-2.5 rounded-xl mb-3">{t('account.passwordChanged')}</div>}
              <form onSubmit={(e) => { e.preventDefault(); changePasswordMutation.mutate(); }} className="space-y-2.5">
                <div>
                  <PasswordInput placeholder={t('account.currentPassword')} value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)} required />
                  <button type="button" onClick={() => { setShowChangePassword(false); navigate('/forgot-password'); }}
                    className="text-forest-500 text-xs font-semibold mt-1.5">{t('account.forgotPassword')}</button>
                </div>
                <PasswordInput placeholder={t('account.newPassword')} value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)} required minLength={8} />
                <button type="submit" disabled={changePasswordMutation.isPending || !currentPassword || !newPassword}
                  className="w-full p-3 rounded-xl bg-forest-500 text-white font-bold text-sm disabled:opacity-50">
                  {changePasswordMutation.isPending ? t('account.saving') : t('account.changePassword')}
                </button>
                <button type="button" onClick={() => { setShowChangePassword(false); setCurrentPassword(''); setNewPassword(''); }}
                  className="w-full text-center text-muted text-sm py-1">{t('account.cancel')}</button>
              </form>
            </div>
          </div>
        )}

        {/* Sign Out & Delete */}
        <p className="sh">{t('account.title')}</p>
        <div className="grp">
          <div className="row" onClick={() => logout.mutate()}>
            <div className="ic ic-tile"><LogOut size={16} strokeWidth={1.8} /></div>
            <div className="nm"><div className="t">{t('account.signOut')}</div></div>
          </div>
          <div className="row" onClick={() => setShowDeleteAccount(true)}>
            <div className="ic ic-tile warn"><Trash2 size={16} strokeWidth={1.8} /></div>
            <div className="nm"><div className="t" style={{ color: 'var(--color-warn)' }}>{t('account.deleteAccount')}</div></div>
          </div>
        </div>

        <p className="text-center text-[10.5px] text-[var(--color-label-3)] mt-6">
          {t('account.version', { version: __APP_VERSION__ })}
        </p>

        {/* Delete Account Modal */}
        {showDeleteAccount && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 modal-backdrop" onClick={() => { setShowDeleteAccount(false); setDeletePassword(''); setDeleteError(''); }}>
            <div className="bg-white rounded-2xl p-5 mx-6 w-full max-w-sm modal-panel" onClick={(e) => e.stopPropagation()}>
              <h3 className="text-lg font-bold text-red-500 mb-1">{t('account.deleteAccountTitle')}</h3>
              <p className="text-sm text-muted mb-3">{t('account.deleteAccountMessage')}</p>
              {deleteError && <div className="text-red-500 text-sm bg-red-50 p-2.5 rounded-xl mb-3">{deleteError}</div>}
              <PasswordInput placeholder={t('account.password')} value={deletePassword}
                onChange={(e) => setDeletePassword(e.target.value)}
                className="w-full p-3 pr-12 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none mb-3" />
              <div className="flex gap-2">
                <button onClick={() => { setShowDeleteAccount(false); setDeletePassword(''); setDeleteError(''); }}
                  className="flex-1 p-3 rounded-xl bg-warm-100 text-forest-500 font-semibold text-sm">
                  {t('account.cancel')}
                </button>
                <button onClick={() => deleteAccountMutation.mutate()}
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

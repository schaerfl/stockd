import { useState, useEffect, useRef } from 'react';
import { useAuth } from '../hooks/useAuth';
import { useDarkMode } from '../hooks/useDarkMode';
import { useI18n } from '../i18n/I18nContext';
import { api } from '../lib/api';
import TabBar from '../components/TabBar';
import PasswordInput from '../components/PasswordInput';
import PageHeader from '../components/PageHeader';
import Modal from '../components/Modal';
import { pressable } from '../lib/a11y';
import { DarkLight, ShieldCheck, ArrowDoorOut3, ChevronRight, Language, Tags, Trash, Camera, Lock } from '../lib/ui-icons';
import Toggle from '../components/Toggle';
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
  const [signOutOthers, setSignOutOthers] = useState(true);
  const [passwordError, setPasswordError] = useState('');
  const [passwordSuccess, setPasswordSuccess] = useState(false);

  const deleteAccountMutation = useMutation({
    mutationFn: () => api.deleteAccount(deletePassword),
    onSuccess: () => { window.location.href = '/login'; },
    onError: (err: any) => { setDeleteError(err.error || t('errors.deleteAccount')); },
  });

  const updateProfileMutation = useMutation({
    mutationFn: (data: { username?: string; email?: string }) => api.updateProfile(data),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['auth'] });
      setShowEditProfile(false);
      setProfileError('');
    },
    onError: (err: any) => { setProfileError(err.error || t('errors.updateProfile')); },
  });

  const changePasswordMutation = useMutation({
    mutationFn: () => api.changePassword({ current_password: currentPassword, new_password: newPassword, sign_out_other_sessions: signOutOthers }),
    onSuccess: () => {
      setPasswordSuccess(true);
      setCurrentPassword('');
      setNewPassword('');
      setSignOutOthers(true);
      setTimeout(() => { setShowChangePassword(false); setPasswordSuccess(false); }, 1500);
    },
    onError: (err: any) => { setPasswordError(err.error || t('errors.changePassword')); },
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
      setSetupError(err.error || t('errors.setup2fa'));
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
      setSetupError(err.error || t('errors.invalidCode'));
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
      setDisableError(err.error || t('errors.disable2fa'));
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
    <div className="flex flex-col h-lvh bg-warm-50">
      {/* Sign out lives in the Account group at the bottom — a second copy up
          here was two controls for one action. */}
      <PageHeader
        title={t('account.title')}
        tag={user.household_role ? t(user.household_role === 'admin' ? 'family.admin' : 'family.member') : undefined}
      />

      <div className="flex-1 overflow-y-auto px-4 pt-1 pb-tabbar scroll-container flex flex-col gap-3">
        {/* Profile Card */}
        <div className="grp">
          <div className="flex items-center gap-3.5 p-4">
            <button onClick={handleAvatarClick} className="relative shrink-0" aria-label={t('account.editProfile')}>
              {user.avatar_url ? (
                <img src={user.avatar_url} alt={user.username} className="w-14 h-14 rounded-full object-cover" />
              ) : (
                <div className="w-14 h-14 rounded-full bg-[var(--color-brand)] text-[var(--color-on-brand)] flex items-center justify-center font-extrabold text-[20px]">
                  {user.username[0].toUpperCase()}
                </div>
              )}
              <div className="absolute -bottom-0.5 -right-0.5 w-5 h-5 rounded-full bg-[var(--color-brand)] flex items-center justify-center border-2 border-[var(--color-warm-100)]">
                <Camera size={10} className="text-white" />
              </div>
              <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={handleFileChange} />
            </button>
            <div className="flex-1 min-w-0">
              <div className="text-[18px] font-extrabold tracking-[-0.02em] truncate">{user.username}</div>
              <div className="text-[13px] text-[var(--color-label-2)] truncate">{user.email}</div>
            </div>
            <button onClick={openEditProfile}
              className="h-9 px-3.5 rounded-[12px] bg-[var(--color-warm-100)] border border-[var(--color-separator)] text-[14px] font-semibold shrink-0">
              {t('account.edit')}
            </button>
          </div>
        </div>

        {/* Preferences */}
        <p className="sh">{t('account.preferences')}</p>
        <div className="grp">
          <div className="row">
            <DarkLight size={18} className="text-[var(--color-label-2)] shrink-0" />
            <div className="nm"><div className="t">{t('account.darkMode')}</div></div>
            <Toggle on={isDark} onChange={() => toggleDark()} label={t('account.darkMode')} />
          </div>
          <div className="row">
            <Language size={18} className="text-[var(--color-label-2)] shrink-0" />
            <div className="nm"><div className="t">{t('account.language')}</div></div>
            {/* The select's own caret is the affordance here — a ChevronRight
                as well read as two competing controls in one row. */}
            <select value={locale} onChange={(e) => setLocale(e.target.value)} aria-label={t('account.language')}>
              <option value="en">English</option>
              <option value="de">Deutsch</option>
            </select>
          </div>
          <div className="row" {...pressable(() => navigate('/setup/categories'))}>
            <Tags size={18} className="text-[var(--color-label-2)] shrink-0" />
            <div className="nm"><div className="t">{t('account.categories')}</div></div>
            <ChevronRight size={16} className="text-[var(--color-label-2)] shrink-0" />
          </div>
        </div>

        <p className="sh">{t('account.security')}</p>
        <div className="grp">
          <button type="button" onClick={() => { setShowChangePassword(true); setPasswordError(''); setPasswordSuccess(false); }}
            className="row w-full text-left">
            <Lock size={18} className="text-[var(--color-label-2)] shrink-0" />
            <div className="nm"><div className="t">{t('account.changePassword')}</div></div>
            <ChevronRight size={16} className="text-[var(--color-label-2)] shrink-0" />
          </button>

          {user.totp_enabled ? (
            <>
              <div className="row">
                <ShieldCheck size={18} className="text-[var(--color-label-2)] shrink-0" />
                <div className="nm"><div className="t">{t('account.twoFactor')}</div></div>
                <span className="text-[var(--color-tint)] text-[14px] font-semibold">{t('account.twoFactorEnabled')}</span>
              </div>
              <button type="button" onClick={() => { setShowDisable2fa(true); setDisableError(''); }}
                className="row w-full text-left">
                <ShieldCheck size={18} className="text-[var(--color-warn)] shrink-0" />
                <div className="nm"><div className="t" style={{ color: 'var(--color-warn)' }}>{t('account.disable2fa')}</div></div>
                <ChevronRight size={16} className="text-[var(--color-label-2)] shrink-0" />
              </button>
            </>
          ) : (
            <button type="button" onClick={handleSetup2fa} disabled={setupLoading}
              className="row w-full text-left disabled:opacity-50">
              <ShieldCheck size={18} className="text-[var(--color-label-2)] shrink-0" />
              <div className="nm">
                <div className="t">{setupLoading ? t('account.settingUp') : t('account.twoFactor')}</div>
                <div className="s">{t('account.twoFactorDesc')}</div>
              </div>
              <ChevronRight size={16} className="text-[var(--color-label-2)] shrink-0" />
            </button>
          )}
        </div>

        {/* 2FA Setup Modal */}
        {showSetup2fa && (
          <Modal align="end" onClose={() => { setShowSetup2fa(false); setVerifyCode(''); setSetupError(''); }}
            className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet max-h-[92lvh] overflow-y-auto"
            style={{ paddingBottom: 'max(20px, env(safe-area-inset-bottom))' }}>
              <div className="sheet-grabber" />
              <h3 className="text-[20px] font-extrabold tracking-[-0.02em] mb-1">{t('account.setup2fa')}</h3>
              <p className="text-[15px] text-[var(--color-label-2)] mb-4">{t('account.scanQr')}</p>
              {qrDataUrl && (
                <div className="flex justify-center mb-3">
                  <img src={qrDataUrl} alt={t('account.qrAlt')} className="w-48 h-48 rounded-xl" />
                </div>
              )}
              <p className="lbl">{t('account.manualSecret')}</p>
              <div className="bg-[var(--color-fill)] rounded-[12px] p-3 text-[13px] tabular-nums break-all select-all mb-3">
                {totpSecret}
              </div>
              {setupError && <div className="text-[14px] text-[var(--color-warn)] mb-3" role="alert">{setupError}</div>}
              <form onSubmit={handleConfirm2fa} className="flex flex-col gap-2.5">
                <input
                  type="text" inputMode="numeric" pattern="\d{6}" maxLength={6}
                  placeholder={t('account.codePlaceholder')} value={verifyCode}
                  onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  className="input text-center text-lg font-semibold tracking-widest"
                />
                <button type="submit" disabled={setupLoading || verifyCode.length !== 6}
                  className="cta">
                  {setupLoading ? t('account.verifying') : t('account.confirmEnable')}
                </button>
                <button type="button" onClick={() => { setShowSetup2fa(false); setVerifyCode(''); setSetupError(''); }}
                  className="w-full text-center text-[var(--color-label-2)] text-[15px] font-semibold py-2">{t('account.cancel')}</button>
              </form>
          </Modal>
        )}

        {/* Disable 2FA Modal */}
        {showDisable2fa && (
          <Modal align="end" onClose={() => { setShowDisable2fa(false); setDisablePassword(''); setDisableCode(''); setDisableError(''); }}
            className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet max-h-[92lvh] overflow-y-auto"
            style={{ paddingBottom: 'max(20px, env(safe-area-inset-bottom))' }}>
              <div className="sheet-grabber" />
              <h3 className="text-[20px] font-extrabold tracking-[-0.02em] mb-1">{t('account.disable2faTitle')}</h3>
              <p className="text-[15px] text-[var(--color-label-2)] mb-4">{t('account.disable2faDesc')}</p>
              {disableError && <div className="text-[14px] text-[var(--color-warn)] mb-3" role="alert">{disableError}</div>}
              <form onSubmit={handleDisable2fa} className="flex flex-col gap-2.5">
                <PasswordInput placeholder={t('account.password')} value={disablePassword}
                  onChange={(e) => setDisablePassword(e.target.value)} />
                <input type="text" inputMode="numeric" pattern="\d{6}" maxLength={6}
                  placeholder={t('account.codePlaceholder')} value={disableCode}
                  onChange={(e) => setDisableCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  className="input text-center text-lg font-semibold tracking-widest"
                />
                <button type="submit" disabled={disableLoading || !disablePassword || disableCode.length !== 6}
                  className="cta" style={{ background: 'var(--color-warn)' }}>
                  {disableLoading ? t('account.disabling') : t('account.disable')}
                </button>
                <button type="button" onClick={() => { setShowDisable2fa(false); setDisablePassword(''); setDisableCode(''); setDisableError(''); }}
                  className="w-full text-center text-[var(--color-label-2)] text-[15px] font-semibold py-2">{t('account.cancel')}</button>
              </form>
          </Modal>
        )}

        {/* Edit Profile Modal */}
        {showEditProfile && (
          <Modal align="end" onClose={() => setShowEditProfile(false)}
            className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet max-h-[92lvh] overflow-y-auto"
            style={{ paddingBottom: 'max(20px, env(safe-area-inset-bottom))' }}>
              <div className="sheet-grabber" />
              <h3 className="text-[20px] font-extrabold tracking-[-0.02em] mb-3">{t('account.editProfile')}</h3>
              {profileError && <div className="text-[14px] text-[var(--color-warn)] mb-3" role="alert">{profileError}</div>}
              <form onSubmit={(e) => {
                e.preventDefault();
                const updates: { username?: string; email?: string } = {};
                if (editUsername !== user.username) updates.username = editUsername;
                if (editEmail !== user.email) updates.email = editEmail;
                if (Object.keys(updates).length > 0) updateProfileMutation.mutate(updates);
                else setShowEditProfile(false);
              }} className="flex flex-col gap-2.5">
                <div>
                  <label className="lbl">{t('account.username')}</label>
                  <input type="text" value={editUsername} onChange={(e) => setEditUsername(e.target.value)}
                    className="input"
                    required minLength={3} maxLength={32} />
                </div>
                <div>
                  <label className="lbl">{t('account.emailLabel')}</label>
                  <input type="email" value={editEmail} onChange={(e) => setEditEmail(e.target.value)}
                    className="input"
                    required />
                </div>
                <button type="submit" disabled={updateProfileMutation.isPending}
                  className="cta">
                  {updateProfileMutation.isPending ? t('account.saving') : t('account.save')}
                </button>
                <button type="button" onClick={() => setShowEditProfile(false)}
                  className="w-full text-center text-[var(--color-label-2)] text-[15px] font-semibold py-2">{t('account.cancel')}</button>
              </form>
          </Modal>
        )}

        {/* Change Password Modal */}
        {showChangePassword && (
          <Modal align="end" onClose={() => { setShowChangePassword(false); setCurrentPassword(''); setNewPassword(''); }}
            className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet max-h-[92lvh] overflow-y-auto"
            style={{ paddingBottom: 'max(20px, env(safe-area-inset-bottom))' }}>
              <div className="sheet-grabber" />
              <h3 className="text-[20px] font-extrabold tracking-[-0.02em] mb-3">{t('account.changePassword')}</h3>
              {passwordError && <div className="text-[14px] text-[var(--color-warn)] mb-3" role="alert">{passwordError}</div>}
              {passwordSuccess && <div className="text-[14px] text-[var(--color-tint)] font-semibold mb-3" role="status">{t('account.passwordChanged')}</div>}
              <form onSubmit={(e) => { e.preventDefault(); changePasswordMutation.mutate(); }} className="flex flex-col gap-2.5">
                <div>
                  <PasswordInput placeholder={t('account.currentPassword')} value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)} required />
                  <button type="button" onClick={() => { setShowChangePassword(false); navigate('/forgot-password'); }}
                    className="text-[var(--color-tint)] text-[13px] font-semibold mt-2 px-1">{t('account.forgotPassword')}</button>
                </div>
                <PasswordInput placeholder={t('account.newPassword')} value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)} required minLength={8} />
                <div className="grp">
                  <div className="row" {...pressable(() => setSignOutOthers(!signOutOthers))}>
                    <div className="nm">
                      <div className="t">{t('account.signOutOthers')}</div>
                      <div className="s">{t('account.signOutOthersHint')}</div>
                    </div>
                    <Toggle on={signOutOthers} onChange={setSignOutOthers} label={t('account.signOutOthers')} />
                  </div>
                </div>
                <button type="submit" disabled={changePasswordMutation.isPending || !currentPassword || !newPassword}
                  className="cta">
                  {changePasswordMutation.isPending ? t('account.saving') : t('account.changePassword')}
                </button>
                <button type="button" onClick={() => { setShowChangePassword(false); setCurrentPassword(''); setNewPassword(''); setSignOutOthers(true); }}
                  className="w-full text-center text-[var(--color-label-2)] text-[15px] font-semibold py-2">{t('account.cancel')}</button>
              </form>
          </Modal>
        )}

        {/* Sign Out & Delete */}
        <div className="grp">
          <div className="row" {...pressable(() => logout.mutate())}>
            <ArrowDoorOut3 size={18} className="text-[var(--color-label-2)] shrink-0" />
            <div className="nm"><div className="t">{t('account.signOut')}</div></div>
          </div>
          <div className="row" {...pressable(() => setShowDeleteAccount(true))}>
            <Trash size={18} className="text-[var(--color-warn)] shrink-0" />
            <div className="nm"><div className="t" style={{ color: 'var(--color-warn)' }}>{t('account.deleteAccount')}</div></div>
          </div>
        </div>

        <p className="text-center text-[12px] text-[var(--color-label-2)] pt-1">
          {t('account.version', { version: __APP_VERSION__ })}
        </p>

        {/* Delete Account Modal */}
        {showDeleteAccount && (
          <Modal align="end" onClose={() => { setShowDeleteAccount(false); setDeletePassword(''); setDeleteError(''); }}
            className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet max-h-[92lvh] overflow-y-auto"
            style={{ paddingBottom: 'max(20px, env(safe-area-inset-bottom))' }}>
              <div className="sheet-grabber" />
              <h3 className="text-[20px] font-extrabold tracking-[-0.02em] mb-1">{t('account.deleteAccountTitle')}</h3>
              <p className="text-[15px] text-[var(--color-label-2)] mb-4">{t('account.deleteAccountMessage')}</p>
              {deleteError && <div className="text-[14px] text-[var(--color-warn)] mb-3" role="alert">{deleteError}</div>}
              <PasswordInput placeholder={t('account.password')} value={deletePassword}
                onChange={(e) => setDeletePassword(e.target.value)}
                className="input pr-12 mb-3" />
              <div className="flex gap-2">
                <button onClick={() => { setShowDeleteAccount(false); setDeletePassword(''); setDeleteError(''); }}
                  className="gbtn flex-1">
                  {t('account.cancel')}
                </button>
                <button onClick={() => deleteAccountMutation.mutate()}
                  disabled={!deletePassword || deleteAccountMutation.isPending}
                  className="cta flex-1" style={{ background: 'var(--color-warn)' }}>
                  {deleteAccountMutation.isPending ? t('account.deleting') : t('account.deleteAccountConfirm')}
                </button>
              </div>
          </Modal>
        )}
      </div>

      <TabBar />
    </div>
  );
}

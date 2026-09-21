import { useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useAuth } from '../hooks/useAuth';
import { useI18n } from '../i18n/I18nContext';
import AuthLayout from '../components/AuthLayout';
import { Gift, Users, ArrowDoorIn } from '../lib/ui-icons';

export default function InviteLanding() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const { isAuthenticated, user } = useAuth();
  const { t } = useI18n();
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState('');
  const [joined, setJoined] = useState(false);

  const { data: invite, isLoading, isError } = useQuery({
    queryKey: ['invite-link', token],
    queryFn: () => api.resolveInviteLink(token!),
    enabled: !!token,
  });

  async function handleJoin() {
    if (!invite) return;
    setJoining(true);
    setError('');
    try {
      await api.joinHousehold(invite.invite_code);
      setJoined(true);
      setTimeout(() => navigate('/'), 1500);
    } catch (err: any) {
      setError(err.error || t('errors.join'));
    } finally {
      setJoining(false);
    }
  }

  if (isLoading) {
    return (
      <div className="h-lvh bg-[var(--color-warm-50)] flex items-center justify-center">
        <div className="text-[14px] text-[var(--color-label-2)]">{t('invite.loading')}</div>
      </div>
    );
  }

  if (isError || !invite) {
    return (
      <AuthLayout icon={Gift} title={t('invite.expiredTitle')} subtitle={t('invite.expiredMessage')}>
        <Link to="/login" className="cta flex items-center justify-center">{t('invite.goToLogin')}</Link>
      </AuthLayout>
    );
  }

  if (joined) {
    return (
      <AuthLayout icon={Gift} title={t('invite.welcomeTitle')}
        subtitle={t('invite.joinedMessage', { name: invite.household_name })}>
        {null}
      </AuthLayout>
    );
  }

  return (
    <AuthLayout icon={Gift} title={t('invite.invitedTitle')} subtitle={t('invite.joinMessage', { name: invite.household_name })}>
      <div className="grp p-4 flex items-center gap-3">
        <span className="ic-tile w-11 h-11 rounded-[14px]"><Users size={20} /></span>
        <div className="flex-1 min-w-0">
          <div className="text-[17px] font-bold tracking-[-0.015em] truncate">{invite.household_name}</div>
          <div className="text-[13px] text-[var(--color-label-2)] tabular-nums">
            {t('invite.inviteCodeLabel')} · {invite.invite_code}
          </div>
        </div>
      </div>

      {error && <div className="auth-error" role="alert">{error}</div>}

      {isAuthenticated ? (
        user?.household_id ? (
          <p className="text-[15px] text-[var(--color-label-2)] text-center">{t('invite.alreadyHousehold')}</p>
        ) : (
          <button onClick={handleJoin} disabled={joining} className="cta">
            {joining ? t('invite.joining') : t('invite.joinButton', { name: invite.household_name })}
          </button>
        )
      ) : (
        <>
          <Link to={`/register?invite=${token}`} className="cta flex items-center justify-center">
            {t('invite.createAndJoin')}
          </Link>
          <Link to={`/login?invite=${token}`} className="gbtn flex items-center justify-center gap-2">
            <ArrowDoorIn size={18} /> {t('invite.signInAndJoin')}
          </Link>
        </>
      )}
    </AuthLayout>
  );
}

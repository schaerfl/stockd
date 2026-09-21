import { useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useAuth } from '../hooks/useAuth';
import { useI18n } from '../i18n/I18nContext';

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
      <div className="h-full bg-warm-50 flex items-center justify-center">
        <div className="text-muted text-sm">{t('invite.loading')}</div>
      </div>
    );
  }

  if (isError || !invite) {
    return (
      <div className="h-full bg-warm-50 flex flex-col items-center justify-start px-6 pt-20 pb-8 overflow-y-auto">
        <div className="w-full max-w-sm text-center">
          <h1 className="wordmark mb-6">stock<span>'d</span></h1>
          <div className="text-4xl mb-3">😕</div>
          <h2 className="text-2xl font-semibold tracking-tight mb-2">{t('invite.expiredTitle')}</h2>
          <p className="text-muted text-sm mb-8">{t('invite.expiredMessage')}</p>
          <Link to="/login" className="cta inline-block text-center">{t('invite.goToLogin')}</Link>
        </div>
      </div>
    );
  }

  if (joined) {
    return (
      <div className="h-full bg-warm-50 flex flex-col items-center justify-center p-6">
        <div className="text-4xl mb-3">🎉</div>
        <h1 className="text-2xl font-semibold tracking-tight mb-2">{t('invite.welcomeTitle')}</h1>
        <p className="text-muted text-sm">{t('invite.joinedMessage', { name: invite.household_name })}</p>
      </div>
    );
  }

  return (
    <div className="h-full bg-warm-50 flex flex-col items-center justify-start px-6 pt-20 pb-8 overflow-y-auto">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <h1 className="wordmark">stock<span>'d</span></h1>
          <p className="text-muted text-sm mt-3">{t('invite.invitedTitle')}</p>
        </div>

        <div className="inv mb-6">
          <div className="lbl">{t('invite.inviteCodeLabel')}</div>
          <div className="code">{invite.invite_code}</div>
          <div className="hint">{t('invite.joinMessage', { name: invite.household_name })}</div>
        </div>

        {error && <div className="text-red-500 text-sm bg-red-50 p-3 rounded-xl mb-3">{error}</div>}

        {isAuthenticated ? (
          user?.household_id ? (
            <p className="text-muted text-sm text-center">{t('invite.alreadyHousehold')}</p>
          ) : (
            <button onClick={handleJoin} disabled={joining} className="cta">
              {joining ? t('invite.joining') : t('invite.joinButton', { name: invite.household_name })}
            </button>
          )
        ) : (
          <div className="space-y-2.5">
            <Link to={`/register?invite=${token}`} className="cta inline-block text-center">
              {t('invite.createAndJoin')}
            </Link>
            <Link to={`/login?invite=${token}`} className="gbtn inline-block text-center">
              {t('invite.signInAndJoin')}
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}

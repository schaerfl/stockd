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
      setError(err.error || 'Failed to join');
    } finally {
      setJoining(false);
    }
  }

  if (isLoading) {
    return (
      <div className="min-h-screen bg-warm-50 flex items-center justify-center">
        <div className="text-forest-500 font-bold text-xl">{t('invite.loading')}</div>
      </div>
    );
  }

  if (isError || !invite) {
    return (
      <div className="min-h-screen bg-warm-50 flex flex-col items-center justify-center p-6">
        <div className="w-full max-w-sm text-center">
          <div className="text-4xl mb-4">😕</div>
          <h1 className="text-2xl font-bold text-forest-500 mb-2">{t('invite.expiredTitle')}</h1>
          <p className="text-muted text-sm mb-8">{t('invite.expiredMessage')}</p>
          <Link to="/login" className="w-full block p-4 rounded-xl bg-forest-500 text-white font-bold text-base text-center">
            {t('invite.goToLogin')}
          </Link>
        </div>
      </div>
    );
  }

  if (joined) {
    return (
      <div className="min-h-screen bg-warm-50 flex flex-col items-center justify-center p-6">
        <div className="text-4xl mb-4">🎉</div>
        <h1 className="text-2xl font-bold text-forest-500 mb-2">{t('invite.welcomeTitle')}</h1>
        <p className="text-muted text-sm">{t('invite.joinedMessage', { name: invite.household_name })}</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-warm-50 flex flex-col items-center justify-center p-6">
      <div className="w-full max-w-sm text-center">
        <div className="text-4xl mb-3">🏠</div>
        <h1 className="text-2xl font-bold text-forest-500 mb-1">{t('invite.invitedTitle')}</h1>
        <p className="text-muted text-sm mb-6">{t('invite.joinMessage', { name: invite.household_name })}</p>

        <div className="bg-white rounded-2xl border border-black/6 p-5 mb-6">
          <p className="text-[11px] font-bold tracking-wider uppercase text-muted mb-2">{t('invite.inviteCodeLabel')}</p>
          <p className="text-2xl font-bold text-forest-500 font-mono tracking-[6px]">{invite.invite_code}</p>
        </div>

        {error && <div className="text-red-500 text-sm bg-red-50 p-3 rounded-xl mb-3">{error}</div>}

        {isAuthenticated ? (
          user?.household_id ? (
            <p className="text-muted text-sm">{t('invite.alreadyHousehold')}</p>
          ) : (
            <button onClick={handleJoin} disabled={joining}
              className="w-full p-4 rounded-xl bg-forest-500 text-white font-bold text-base disabled:opacity-50">
              {joining ? t('invite.joining') : t('invite.joinButton', { name: invite.household_name })}
            </button>
          )
        ) : (
          <div className="space-y-3">
            <Link to={`/register?invite=${token}`}
              className="w-full block p-4 rounded-xl bg-forest-500 text-white font-bold text-base text-center">
              {t('invite.createAndJoin')}
            </Link>
            <Link to={`/login?invite=${token}`}
              className="w-full block p-4 rounded-xl bg-white border border-forest-500/15 text-forest-500 font-bold text-base text-center">
              {t('invite.signInAndJoin')}
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}

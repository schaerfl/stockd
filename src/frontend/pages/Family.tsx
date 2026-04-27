import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Share2, Check, Loader2, LogOut, Shield, UserMinus, Settings } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../hooks/useAuth';
import { useI18n } from '../i18n/I18nContext';
import Avatar from '../components/Avatar';
import TabBar from '../components/TabBar';

export default function Family() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { t } = useI18n();
  const { data: household, isLoading } = useQuery({ queryKey: ['household'], queryFn: api.getHousehold });
  const { data: lists = [] } = useQuery({ queryKey: ['lists'], queryFn: api.getLists });
  const qc = useQueryClient();
  const [copied, setCopied] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [showLeaveConfirm, setShowLeaveConfirm] = useState(false);
  const [kickTarget, setKickTarget] = useState<{ id: string; username: string } | null>(null);
  const [listMode, setListMode] = useState<string>('rotating');
  const [archiveDays, setArchiveDays] = useState<number>(30);
  const [householdName, setHouseholdName] = useState('');
  const [settingsSaved, setSettingsSaved] = useState(false);

  const isAdmin = user?.household_role === 'admin';

  useEffect(() => {
    if (household) {
      setListMode(household.list_mode ?? 'rotating');
      setArchiveDays(household.archive_days ?? 30);
      setHouseholdName(household.name ?? '');
    }
  }, [household]);

  const leaveMutation = useMutation({
    mutationFn: () => api.leaveHousehold(),
    onSuccess: () => { window.location.reload(); },
  });

  const kickMutation = useMutation({
    mutationFn: (userId: string) => api.kickMember(userId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['household'] });
      setKickTarget(null);
    },
  });

  const roleMutation = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: 'admin' | 'member' }) =>
      api.updateMemberRole(userId, role),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['household'] }); },
  });

  const settingsMutation = useMutation({
    mutationFn: () => api.updateHouseholdSettings({ list_mode: listMode, archive_days: archiveDays, name: householdName }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['household'] });
      setSettingsSaved(true);
      setTimeout(() => setSettingsSaved(false), 2000);
    },
  });

  async function handleShare() {
    if (sharing) return;
    setSharing(true);
    try {
      // Generate a shareable invite link
      const { link_id } = await api.createInviteLink();
      const url = `${window.location.origin}/invite/${link_id}`;

      try {
        if (navigator.share) {
          await navigator.share({ title: 'Join my household on Stockd', url });
          setSharing(false);
          return;
        }
      } catch {}

      // Fallback: copy link to clipboard
      try {
        await navigator.clipboard.writeText(url);
      } catch {
        const ta = document.createElement('textarea');
        ta.value = url;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // If link creation fails, fall back to sharing the raw code
      const code = household?.invite_code;
      if (code) {
        try { await navigator.clipboard.writeText(code); } catch {}
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }
    } finally {
      setSharing(false);
    }
  }

  if (isLoading) {
    return <div className="flex items-center justify-center h-screen bg-warm-50 text-muted">{t('home.loading')}</div>;
  }

  return (
    <div className="has-tab-bar flex flex-col h-lvh bg-warm-50">
      {/* Header */}
      <div className="bg-forest-500 px-4 pb-4" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-xl font-bold text-white">{t('family.title')}</h1>
            <p className="text-white/45 text-xs mt-0.5">{household?.name}</p>
          </div>
          <button onClick={handleShare} disabled={sharing} className="w-9 h-9 rounded-full bg-white/15 flex items-center justify-center mt-0.5">
            {sharing ? <Loader2 size={15} className="text-white animate-spin" /> : copied ? <Check size={15} className="text-white" /> : <Share2 size={15} className="text-white" />}
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-3.5 pt-2 pb-3">
        {/* Invite Code */}
        {household?.invite_code && (
          <div className="bg-forest-500 rounded-2xl p-4 mb-3 text-center cursor-pointer" onClick={handleShare}>
            <p className="text-[11px] font-bold tracking-wider uppercase text-white/45">{t('family.inviteCode')}</p>
            <p className="text-3xl font-bold text-white font-mono tracking-[9px] my-1.5">{household.invite_code}</p>
            <p className="text-xs text-white/35">{copied ? t('family.linkCopied') : sharing ? t('family.generatingLink') : t('family.tapToShare')}</p>
          </div>
        )}

        {/* Members */}
        <p className="text-[11px] font-bold tracking-wider uppercase text-muted mt-4 mb-2">
          {t('family.members')} · {household?.members.length ?? 0}
        </p>
        {household?.members.map((m) => (
          <div key={m.id} className="bg-white rounded-2xl border border-forest-500/7 p-3 mb-1.5">
            <div className="flex items-center gap-3">
              <Avatar name={m.username} size={42} />
              <div className="flex-1">
                <div className="text-[15px] font-bold text-forest-500">
                  {m.username}{m.id === user?.id ? ` ${t('family.you')}` : ''}
                </div>
                <div className="text-xs text-muted mt-0.5">{m.role === 'admin' ? t('family.admin') : t('family.member')}</div>
              </div>
              <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full
                ${m.role === 'admin' ? 'bg-forest-50 text-forest-500' : 'bg-gray-100 text-gray-500'}`}>
                {m.role === 'admin' ? t('family.owner') : t('family.member')}
              </span>
            </div>
            {/* Admin actions for other members */}
            {isAdmin && m.id !== user?.id && (
              <div className="flex gap-2 mt-2.5 pt-2.5 border-t border-forest-500/7">
                <button
                  onClick={() => roleMutation.mutate({ userId: m.id, role: m.role === 'admin' ? 'member' : 'admin' })}
                  className="flex items-center gap-1 text-xs font-semibold text-forest-500 px-2.5 py-1.5 rounded-lg bg-forest-50">
                  <Shield size={11} />
                  {m.role === 'admin' ? t('family.makeMember') : t('family.makeAdmin')}
                </button>
                <button
                  onClick={() => setKickTarget({ id: m.id, username: m.username })}
                  className="flex items-center gap-1 text-xs font-semibold text-red-500 px-2.5 py-1.5 rounded-lg bg-red-50">
                  <UserMinus size={11} />
                  {t('family.kick')}
                </button>
              </div>
            )}
          </div>
        ))}

        {/* Shared Lists */}
        <p className="text-[11px] font-bold tracking-wider uppercase text-muted mt-5 mb-2">{t('family.sharedLists')}</p>
        {lists.map((list) => (
          <div key={list.id} onClick={() => navigate(`/lists/${list.id}`)}
            className="bg-white rounded-2xl border border-forest-500/7 mb-1.5 cursor-pointer">
            <div className="flex items-center gap-3 p-3.5">
              <div className="w-11 h-11 rounded-xl bg-forest-50 flex items-center justify-center text-xl">{list.emoji}</div>
              <div className="flex-1">
                <div className="text-[15px] font-bold text-forest-500">{list.name}</div>
                <div className="text-xs text-muted mt-0.5">
                  {list.members.length === 1 ? t('family.justYou') : t('family.allMembers', { count: list.members.length })}
                </div>
              </div>
            </div>
          </div>
        ))}

        {/* Household Settings (admin only) */}
        {isAdmin && (
          <>
            <p className="text-[11px] font-bold tracking-wider uppercase text-muted mt-5 mb-2">
              <Settings size={10} className="inline mr-1" />{t('family.householdSettings')}
            </p>
            <div className="bg-white rounded-2xl border border-forest-500/7 p-4 space-y-4">
              <div>
                <label className="text-xs font-semibold text-muted block mb-1">{t('family.householdName')}</label>
                <input type="text" value={householdName} onChange={(e) => setHouseholdName(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl bg-warm-50 border border-forest-500/10 text-[15px] text-forest-500" />
              </div>
              <div>
                <label className="text-xs font-semibold text-muted block mb-1.5">{t('family.listMode')}</label>
                <div className="flex gap-2">
                  <button onClick={() => setListMode('static')}
                    className={`flex-1 py-2.5 rounded-xl font-semibold text-sm transition-all ${listMode === 'static' ? 'bg-forest-500 text-white' : 'bg-warm-50 text-forest-500 border border-forest-500/10'}`}>
                    {t('family.listModeStatic')}
                  </button>
                  <button onClick={() => setListMode('rotating')}
                    className={`flex-1 py-2.5 rounded-xl font-semibold text-sm transition-all ${listMode === 'rotating' ? 'bg-forest-500 text-white' : 'bg-warm-50 text-forest-500 border border-forest-500/10'}`}>
                    {t('family.listModeRotating')}
                  </button>
                </div>
                <p className="text-xs text-muted mt-1.5">{t('family.listModeDesc')}</p>
              </div>
              {listMode === 'static' && (
                <div>
                  <label className="text-xs font-semibold text-muted block mb-1">{t('family.archiveDays')}</label>
                  <input type="number" min={1} max={365} value={archiveDays}
                    onChange={(e) => setArchiveDays(Math.max(1, Math.min(365, Number(e.target.value))))}
                    className="w-full px-3 py-2.5 rounded-xl bg-warm-50 border border-forest-500/10 text-[15px] text-forest-500" />
                </div>
              )}
              <button onClick={() => settingsMutation.mutate()} disabled={settingsMutation.isPending}
                className="w-full py-3 rounded-xl bg-forest-500 text-white font-bold text-sm disabled:opacity-50">
                {settingsSaved ? t('family.settingsSaved') : t('family.saveSettings')}
              </button>
            </div>
          </>
        )}

        {/* Leave Household */}
        <div className="mt-6">
          <button onClick={() => setShowLeaveConfirm(true)}
            className="w-full bg-white rounded-2xl border border-black/6 overflow-hidden">
            <div className="flex items-center gap-3 px-3.5 py-3">
              <div className="w-8 h-8 rounded-lg bg-red-50 flex items-center justify-center">
                <LogOut size={16} className="text-red-500" />
              </div>
              <span className="text-[15px] font-semibold text-red-500">{t('family.leaveHousehold')}</span>
            </div>
          </button>
        </div>
      </div>

      {/* Leave confirmation */}
      {showLeaveConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 modal-backdrop" onClick={() => setShowLeaveConfirm(false)}>
          <div className="bg-white rounded-2xl p-5 mx-6 w-full max-w-sm modal-panel" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold text-forest-500 mb-1">{t('family.leaveTitle')}</h3>
            <p className="text-sm text-muted mb-4">{t('family.leaveMessage')}</p>
            <div className="flex gap-2">
              <button onClick={() => setShowLeaveConfirm(false)}
                className="flex-1 p-3 rounded-xl bg-warm-100 text-forest-500 font-semibold text-sm">
                {t('common.cancel')}
              </button>
              <button onClick={() => leaveMutation.mutate()} disabled={leaveMutation.isPending}
                className="flex-1 p-3 rounded-xl bg-red-500 text-white font-bold text-sm disabled:opacity-50">
                {t('family.leave')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Kick confirmation */}
      {kickTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 modal-backdrop" onClick={() => setKickTarget(null)}>
          <div className="bg-white rounded-2xl p-5 mx-6 w-full max-w-sm modal-panel" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold text-forest-500 mb-1">{t('family.kickTitle')}</h3>
            <p className="text-sm text-muted mb-4">{t('family.kickMessage', { name: kickTarget.username })}</p>
            <div className="flex gap-2">
              <button onClick={() => setKickTarget(null)}
                className="flex-1 p-3 rounded-xl bg-warm-100 text-forest-500 font-semibold text-sm">
                {t('common.cancel')}
              </button>
              <button onClick={() => kickMutation.mutate(kickTarget.id)} disabled={kickMutation.isPending}
                className="flex-1 p-3 rounded-xl bg-red-500 text-white font-bold text-sm disabled:opacity-50">
                {t('family.kick')}
              </button>
            </div>
          </div>
        </div>
      )}

      <TabBar />
    </div>
  );
}

import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Share2, Check, Loader2, LogOut, Shield, UserMinus, Settings, Coins, Copy, ListPlus } from 'lucide-react';
import { api } from '../lib/api';
import { IconTile } from '../lib/icons';
import { SUPPORTED_CURRENCIES, CURRENCY_SYMBOL, DEFAULT_CURRENCY, type Currency } from '../../shared/currency';
import { useAuth } from '../hooks/useAuth';
import { useI18n } from '../i18n/I18nContext';
import Avatar from '../components/Avatar';
import TabBar from '../components/TabBar';
import PageHeader from '../components/PageHeader';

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
  const [currency, setCurrency] = useState<string>(DEFAULT_CURRENCY);
  const [replenishListId, setReplenishListId] = useState<string>('');
  const [settingsSaved, setSettingsSaved] = useState(false);

  const isAdmin = user?.household_role === 'admin';

  useEffect(() => {
    if (household) {
      setListMode(household.list_mode ?? 'rotating');
      setArchiveDays(household.archive_days ?? 30);
      setHouseholdName(household.name ?? '');
      setCurrency(household.currency ?? DEFAULT_CURRENCY);
      setReplenishListId(household.replenish_list_id ?? '');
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
    mutationFn: () => api.updateHouseholdSettings({ list_mode: listMode, archive_days: archiveDays, name: householdName, currency, replenish_list_id: replenishListId || null }),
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
      <PageHeader
        title={t('family.title')}
        sub={t('family.memberCount', { name: household?.name ?? '', count: household?.members.length ?? 0 })}
        actions={
          <button onClick={handleShare} disabled={sharing} className="hbtn">
            {sharing ? <Loader2 size={15} className="animate-spin" /> : copied ? <Check size={15} /> : <Share2 size={15} strokeWidth={2} />}
          </button>
        }
      />

      <div className="flex-1 overflow-y-auto px-3.5 pt-2 pb-3 scroll-container">
        {/* Invite Code */}
        {household?.invite_code && (
          <div className="inv mb-2">
            <div className="lbl">{t('family.inviteCode')}</div>
            <div className="code">{household.invite_code}</div>
            <div className="hint mb-3">
              {copied ? t('family.linkCopied') : sharing ? t('family.generatingLink') : t('family.tapToShare')}
            </div>
            {/* Explicit actions rather than a whole-card tap: the mockup gives
                copy and share separate affordances. */}
            <div className="flex gap-2 justify-center">
              <button onClick={handleShare} disabled={sharing} className="inv-btn primary">
                {copied ? <Check size={16} strokeWidth={2.2} /> : <Copy size={16} strokeWidth={2} />}
                {copied ? t('family.linkCopied') : t('family.copyLink')}
              </button>
              <button onClick={handleShare} disabled={sharing} className="inv-btn">
                {sharing ? <Loader2 size={16} className="animate-spin" /> : <Share2 size={16} strokeWidth={2} />}
                {t('family.share')}
              </button>
            </div>
          </div>
        )}

        {/* Members */}
        <p className="sh">{t('family.members')}</p>
        <div className="grp">
          {household?.members.map((m) => (
            <div key={m.id} className="row">
              <Avatar name={m.username} size={30} />
              <div className="nm">
                {/* Role lives in the badge on the right — no second copy here. */}
                <div className="t">{m.username}{m.id === user?.id ? ` ${t('family.you')}` : ''}</div>
              </div>
              <span className={`role-badge ${m.role === 'admin' ? '' : 'muted'}`}>
                {m.role === 'admin' ? t('family.adminBadge') : t('family.member')}
              </span>
              {isAdmin && m.id !== user?.id && (
                <div className="flex gap-1 ml-2" onClick={(e) => e.stopPropagation()}>
                  <button
                    onClick={() => roleMutation.mutate({ userId: m.id, role: m.role === 'admin' ? 'member' : 'admin' })}
                    className="hbtn" title={m.role === 'admin' ? t('family.makeMember') : t('family.makeAdmin')}>
                    <Shield size={13} strokeWidth={1.7} />
                  </button>
                  <button
                    onClick={() => setKickTarget({ id: m.id, username: m.username })}
                    className="hbtn" style={{ color: 'var(--color-warn)' }}>
                    <UserMinus size={13} strokeWidth={1.7} />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>

        {/* Shared Lists */}
        {lists.length > 0 && (
          <>
            <p className="sh">{t('family.sharedLists')}</p>
            <div className="grp">
              {lists.map((list) => (
                <div key={list.id} onClick={() => navigate(`/lists/${list.id}`)} className="row">
                  <IconTile emoji={list.emoji} name={list.name} size={40} />
                  <div className="nm">
                    <div className="t">{list.name}</div>
                    <div className="s">{list.members.length === 1 ? t('family.justYou') : t('family.allMembers', { count: list.members.length })}</div>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        {/* Household Settings */}
        {isAdmin && (
          <>
            <p className="sh"><Settings size={10} className="inline mr-1" />{t('family.householdSettings')}</p>
            <div className="grp">
              <div className="field">
                <label>{t('family.householdName')}</label>
                <input type="text" value={householdName} onChange={(e) => setHouseholdName(e.target.value)} />
              </div>
            </div>
            <div className="px-1.5 mt-3 mb-2 text-[11px] uppercase tracking-wider text-[var(--color-label-2)] font-medium">{t('family.listMode')}</div>
            <div className="seg mb-1.5">
              <button className={listMode === 'static' ? 'on' : ''} onClick={() => setListMode('static')}>{t('family.listModeStatic')}</button>
              <button className={listMode === 'rotating' ? 'on' : ''} onClick={() => setListMode('rotating')}>{t('family.listModeRotating')}</button>
            </div>
            <p className="text-xs text-[var(--color-label-2)] px-1.5 mb-3">{t('family.listModeDesc')}</p>
            {listMode === 'static' && (
              <div className="grp mb-3">
                <div className="field">
                  <label>{t('family.archiveDays')}</label>
                  <input type="number" min={1} max={365} value={archiveDays}
                    onChange={(e) => setArchiveDays(Math.max(1, Math.min(365, Number(e.target.value))))} />
                </div>
              </div>
            )}
            {/* Currency is household-wide: the same basket must not render in
                two different currencies for two members. */}
            <div className="grp mb-3">
              <div className="row">
                <div className="ic ic-tile"><Coins size={16} strokeWidth={1.8} /></div>
                <div className="nm"><div className="t">{t('family.currency')}</div></div>
                <select value={currency} onChange={(e) => setCurrency(e.target.value)} aria-label={t('family.currency')}>
                  {SUPPORTED_CURRENCIES.map((c) => (
                    <option key={c} value={c}>{c} {CURRENCY_SYMBOL[c as Currency]}</option>
                  ))}
                </select>
              </div>
              <div className="h-px bg-[var(--color-separator)] mx-3.5" />
              <div className="row">
                <div className="ic ic-tile"><ListPlus size={16} strokeWidth={1.8} /></div>
                <div className="nm"><div className="t">{t('family.replenishList')}</div></div>
                <select value={replenishListId} onChange={(e) => setReplenishListId(e.target.value)} aria-label={t('family.replenishList')}>
                  <option value="">{t('stock.noReplenishList')}</option>
                  {lists.map((l) => (
                    <option key={l.id} value={l.id}>{l.name}</option>
                  ))}
                </select>
              </div>
            </div>
            <button onClick={() => settingsMutation.mutate()} disabled={settingsMutation.isPending} className="cta">
              {settingsSaved ? t('family.settingsSaved') : t('family.saveSettings')}
            </button>
          </>
        )}

        {/* Manage */}
        <p className="sh">{t('family.manage')}</p>
        <div className="grp mb-3">
          <div className="row" onClick={() => setShowLeaveConfirm(true)}>
            <div className="ic ic-tile warn">
              <LogOut size={14} strokeWidth={1.7} />
            </div>
            <div className="nm">
              <div className="t" style={{ color: 'var(--color-warn)' }}>{t('family.leaveHousehold')}</div>
            </div>
          </div>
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

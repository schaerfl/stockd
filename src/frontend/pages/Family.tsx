import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PaperPlane2, Check, Loader, ArrowDoorOut3, ShieldCheck, User, LinkIcon, ChevronRight, House2, Wallet2, Refresh2, BoxArchive, BoltLightning } from '../lib/ui-icons';
import { api } from '../lib/api';
import { IconTile } from '../lib/icons';
import { SUPPORTED_CURRENCIES, CURRENCY_SYMBOL, DEFAULT_CURRENCY, type Currency } from '../../shared/currency';
import { useAuth } from '../hooks/useAuth';
import { useI18n } from '../i18n/I18nContext';
import Avatar from '../components/Avatar';
import TabBar from '../components/TabBar';
import PageHeader from '../components/PageHeader';
import Modal from '../components/Modal';
import { pressable } from '../lib/a11y';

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
          await navigator.share({ title: t('family.shareTitle'), url });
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

  const memberCount = household?.members.length ?? 0;

  return (
    <div className="flex flex-col h-lvh bg-warm-50">
      <PageHeader
        title={t('family.title')}
        tag={t(memberCount === 1 ? 'family.membersTagOne' : 'family.membersTag', { count: String(memberCount) })}
      />

      <div className="flex-1 overflow-y-auto px-4 pt-1 pb-tabbar scroll-container flex flex-col gap-3">
        {/* Invite code, with copy and share as separate affordances. */}
        {household?.invite_code && (
          <div className="inv p-4 flex items-center gap-3">
            <div className="flex-1 min-w-0">
              <div className="lbl m-0">{t('family.inviteCode')}</div>
              <div className="code m-0 mt-1 !text-[22px] tabular-nums break-all">{household.invite_code}</div>
              <div className="text-[12.5px] text-[var(--color-label-2)] mt-0.5" aria-live="polite">
                {copied ? t('family.linkCopied') : sharing ? t('family.generatingLink') : t('family.tapToShare')}
              </div>
            </div>
            <button onClick={handleShare} disabled={sharing} className="hbtn shrink-0" aria-label={t('family.copyLink')}>
              {copied ? <Check size={18} /> : <LinkIcon size={18} />}
            </button>
            <button onClick={handleShare} disabled={sharing} className="tpl-use shrink-0 h-11">
              {sharing ? <Loader size={16} className="animate-spin" /> : <PaperPlane2 size={16} />}
              {t('family.share')}
            </button>
          </div>
        )}

        {/* Members */}
        <p className="sh">{t('family.members')}</p>
        <div className="grp">
          {household?.members.map((m) => (
            <div key={m.id} className="row">
              <Avatar name={m.username} size={36} />
              <div className="nm">
                <div className="t">{m.username}{m.id === user?.id ? t('family.you') : ''}</div>
              </div>
              {/* Only elevated roles get a label; members are the default. */}
              {m.role === 'admin' && <span className="tag">{t('family.adminBadge')}</span>}
              {isAdmin && m.id !== user?.id && (
                <div className="flex gap-1.5 ml-1" onClick={(e) => e.stopPropagation()}>
                  <button
                    onClick={() => roleMutation.mutate({ userId: m.id, role: m.role === 'admin' ? 'member' : 'admin' })}
                    className="hbtn !w-9 !h-9 !rounded-[12px]"
                    aria-label={m.role === 'admin' ? t('family.makeMember') : t('family.makeAdmin')}
                    title={m.role === 'admin' ? t('family.makeMember') : t('family.makeAdmin')}>
                    <ShieldCheck size={16} />
                  </button>
                  <button
                    onClick={() => setKickTarget({ id: m.id, username: m.username })}
                    className="hbtn !w-9 !h-9 !rounded-[12px]" style={{ color: 'var(--color-warn)' }}
                    aria-label={t('family.kick')}>
                    <User size={16} />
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
                <div key={list.id} {...pressable(() => navigate(`/lists/${list.id}`))} className="row">
                  <IconTile emoji={list.emoji} name={list.name} size={32} />
                  <div className="nm">
                    <div className="t">{list.name}</div>
                    <div className="s">{list.members.length === 1 ? t('family.justYou') : t('family.allMembers', { count: list.members.length })}</div>
                  </div>
                  <ChevronRight size={16} className="text-[var(--color-label-2)] shrink-0" />
                </div>
              ))}
            </div>
          </>
        )}

        {/* Household Settings */}
        {isAdmin && (
          <>
            <p className="sh">{t('family.householdSettings')}</p>
            <div className="grp">
              <label className="row cursor-text">
                <House2 size={18} className="text-[var(--color-label-2)] shrink-0" />
                <span className="nm"><span className="t block">{t('family.householdName')}</span></span>
                <input type="text" value={householdName} onChange={(e) => setHouseholdName(e.target.value)}
                  className="w-[45%] text-right bg-transparent outline-none text-[15px] font-medium text-[var(--color-label-2)]" />
              </label>
              {/* Currency is household-wide: the same basket must not render in
                  two different currencies for two members. */}
              <div className="row">
                <Wallet2 size={18} className="text-[var(--color-label-2)] shrink-0" />
                <div className="nm"><div className="t">{t('family.currency')}</div></div>
                <select value={currency} onChange={(e) => setCurrency(e.target.value)} aria-label={t('family.currency')}>
                  {SUPPORTED_CURRENCIES.map((c) => (
                    <option key={c} value={c}>{c} {CURRENCY_SYMBOL[c as Currency]}</option>
                  ))}
                </select>
              </div>
              <div className="row">
                <Refresh2 size={18} className="text-[var(--color-label-2)] shrink-0" />
                <div className="nm"><div className="t">{t('family.listMode')}</div></div>
                <select value={listMode} onChange={(e) => setListMode(e.target.value)} aria-label={t('family.listMode')}>
                  <option value="static">{t('family.listModeStatic')}</option>
                  <option value="rotating">{t('family.listModeRotating')}</option>
                </select>
              </div>
              {listMode === 'static' && (
                <label className="row cursor-text">
                  <BoxArchive size={18} className="text-[var(--color-label-2)] shrink-0" />
                  <span className="nm"><span className="t block">{t('family.archiveDays')}</span></span>
                  <input type="number" min={1} max={365} value={archiveDays}
                    onChange={(e) => setArchiveDays(Math.max(1, Math.min(365, Number(e.target.value))))}
                    className="w-16 text-right bg-transparent outline-none text-[15px] font-medium text-[var(--color-label-2)] tabular-nums" />
                </label>
              )}
              <div className="row">
                <BoltLightning size={18} className="text-[var(--color-label-2)] shrink-0" />
                <div className="nm"><div className="t">{t('family.replenishList')}</div></div>
                <select value={replenishListId} onChange={(e) => setReplenishListId(e.target.value)} aria-label={t('family.replenishList')}>
                  <option value="">{t('stock.noReplenishList')}</option>
                  {lists.map((l) => (
                    <option key={l.id} value={l.id}>{l.name}</option>
                  ))}
                </select>
              </div>
            </div>
            <p className="text-[12.5px] text-[var(--color-label-2)] px-1 -mt-1">{t('family.listModeDesc')}</p>
            <button onClick={() => settingsMutation.mutate()} disabled={settingsMutation.isPending} className="cta">
              {settingsSaved ? t('family.settingsSaved') : t('family.saveSettings')}
            </button>
          </>
        )}

        {/* Manage */}
        <p className="sh">{t('family.manage')}</p>
        <div className="grp">
          <button className="row w-full text-left text-[var(--color-warn)]" onClick={() => setShowLeaveConfirm(true)}>
            <ArrowDoorOut3 size={18} className="shrink-0" />
            <span className="text-[16px] font-semibold">{t('family.leaveHousehold')}</span>
          </button>
        </div>
      </div>

      {/* Leave confirmation */}
      {showLeaveConfirm && (
        <Modal align="end" onClose={() => setShowLeaveConfirm(false)} className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet"
          style={{ paddingBottom: 'max(20px, env(safe-area-inset-bottom))' }}>
            <div className="sheet-grabber" />
            <h3 className="text-[20px] font-extrabold tracking-[-0.02em] mb-1">{t('family.leaveTitle')}</h3>
            <p className="text-[15px] text-[var(--color-label-2)] mb-5">{t('family.leaveMessage')}</p>
            <div className="flex gap-2">
              <button onClick={() => setShowLeaveConfirm(false)}
                className="gbtn flex-1">
                {t('common.cancel')}
              </button>
              <button onClick={() => leaveMutation.mutate()} disabled={leaveMutation.isPending}
                className="cta flex-1" style={{ background: 'var(--color-warn)' }}>
                {t('family.leave')}
              </button>
            </div>
        </Modal>
      )}

      {/* Kick confirmation */}
      {kickTarget && (
        <Modal align="end" onClose={() => setKickTarget(null)} className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet"
          style={{ paddingBottom: 'max(20px, env(safe-area-inset-bottom))' }}>
            <div className="sheet-grabber" />
            <h3 className="text-[20px] font-extrabold tracking-[-0.02em] mb-1">{t('family.kickTitle')}</h3>
            <p className="text-[15px] text-[var(--color-label-2)] mb-5">{t('family.kickMessage', { name: kickTarget.username })}</p>
            <div className="flex gap-2">
              <button onClick={() => setKickTarget(null)}
                className="gbtn flex-1">
                {t('common.cancel')}
              </button>
              <button onClick={() => kickMutation.mutate(kickTarget.id)} disabled={kickMutation.isPending}
                className="cta flex-1" style={{ background: 'var(--color-warn)' }}>
                {t('family.kick')}
              </button>
            </div>
        </Modal>
      )}

      <TabBar />
    </div>
  );
}

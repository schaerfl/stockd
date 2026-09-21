import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Users, Archive, FileText, ChevronRight, AlertTriangle, X, type LucideIcon } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../hooks/useAuth';
import { useI18n } from '../i18n/I18nContext';
import TabBar from '../components/TabBar';
import Fab from '../components/Fab';
import Avatar from '../components/Avatar';
import SwipeToDelete from '../components/SwipeToDelete';
import Reorderable from '../components/Reorderable';
import { useUndo } from '../components/UndoToast';
import { IconTile, CategoryGlyph } from '../lib/icons';
import ProgressRing from '../components/ProgressRing';
import { usePullToRefresh } from '../hooks/usePullToRefresh';
import { useOfflineQueue } from '../hooks/useOfflineQueue';

const LOW_THRESHOLD = 1;

function StatTile({ tone, icon: Icon, value, label, onClick }: {
  tone: 'meat' | 'dairy' | 'pantry';
  icon: LucideIcon; value: number; label: string; onClick: () => void;
}) {
  return (
    <button onClick={onClick}
      className={`tile-${tone} rounded-[24px] p-3.5 text-left flex flex-col gap-1 transition-transform active:scale-[0.97]`}>
      <Icon size={17} strokeWidth={1.9} />
      <span className="text-[24px] font-bold leading-none tabular-nums mt-1">{value}</span>
      <span className="text-[10.5px] font-medium opacity-80 leading-tight">{label}</span>
    </button>
  );
}

export default function Home() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { user } = useAuth();
  const { t } = useI18n();
  const { deleteWithUndo, isPendingDelete } = useUndo();
  const { data: lists = [], isLoading } = useQuery({ queryKey: ['lists'], queryFn: api.getLists });
  const { data: history = [] } = useQuery({ queryKey: ['history'], queryFn: () => api.getHistory() });
  const { data: archivedLists = [] } = useQuery({ queryKey: ['archivedLists'], queryFn: api.getArchivedLists });
  const { data: templates = [] } = useQuery({ queryKey: ['templates'], queryFn: api.getTemplates });
  const scrollRef = useRef<HTMLDivElement>(null);
  const { pendingCount } = useOfflineQueue();
  const [showArchived, setShowArchived] = useState(false);
  const [quickAddItem, setQuickAddItem] = useState<(typeof history)[number] | null>(null);

  const deleteListMutation = useMutation({
    mutationFn: (listId: string) => api.deleteList(listId),
    onMutate: async (listId) => {
      await qc.cancelQueries({ queryKey: ['lists'] });
      const previous = qc.getQueryData(['lists']);
      qc.setQueryData(['lists'], (old: typeof lists | undefined) =>
        old ? old.filter((l) => l.id !== listId) : old
      );
      return { previous };
    },
    onError: (_err, _listId, context) => {
      if (context?.previous) qc.setQueryData(['lists'], context.previous);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['lists'] }),
  });

  // Optimistic: the drop already shows the new order, so only roll back on error.
  const reorderListsMutation = useMutation({
    mutationFn: (ids: string[]) => api.reorderLists(ids),
    onMutate: async (ids) => {
      await qc.cancelQueries({ queryKey: ['lists'] });
      const previous = qc.getQueryData<typeof lists>(['lists']);
      qc.setQueryData(['lists'], (old: typeof lists | undefined) => {
        if (!old) return old;
        const byId = new Map(old.map((l) => [l.id, l]));
        const moved = ids.map((listId) => byId.get(listId)).filter((l) => l !== undefined);
        return [...moved, ...old.filter((l) => !ids.includes(l.id))];
      });
      return { previous };
    },
    onError: (_err, _ids, context) => {
      if (context?.previous) qc.setQueryData(['lists'], context.previous);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['lists'] }),
  });

  const quickAddMutation = useMutation({
    mutationFn: ({ listId, item }: { listId: string; item: (typeof history)[number] }) =>
      api.addItem(listId, {
        name: item.name,
        quantity: item.quantity || 1,
        unit: item.unit ?? undefined,
        category_id: item.category_id ?? undefined,
      }),
    onSuccess: (_res, { listId }) => {
      setQuickAddItem(null);
      qc.invalidateQueries({ queryKey: ['lists'] });
      qc.invalidateQueries({ queryKey: ['items', listId] });
    },
  });

  const unarchiveMutation = useMutation({
    mutationFn: (listId: string) => api.updateList(listId, { is_archived: false }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['lists'] });
      qc.invalidateQueries({ queryKey: ['archivedLists'] });
    },
  });

  const { pullDistance, refreshing } = usePullToRefresh({
    containerRef: scrollRef,
    onRefresh: async () => {
      await qc.invalidateQueries({ queryKey: ['lists'] });
      await qc.invalidateQueries({ queryKey: ['history'] });
    },
  });

  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

  // Hero + stat tile figures, derived from what the page already loads.
  const { data: stock = [] } = useQuery({ queryKey: ['stock'], queryFn: api.getStock });
  const totalItems = lists.reduce((n, l) => n + l.total_items, 0);
  const checkedItems = lists.reduce((n, l) => n + l.checked_items, 0);
  const remaining = totalItems - checkedItems;
  const overallPct = totalItems > 0 ? Math.round((checkedItems / totalItems) * 100) : 0;
  const storeCount = new Set(lists.flatMap((l) => l.stores?.map((s) => s.id) ?? [])).size;
  const peopleCount = new Set(lists.flatMap((l) => l.members.map((m) => m.id))).size;
  const lowStockCount = stock.filter((s) => s.quantity <= LOW_THRESHOLD).length;

  return (
    <div className="has-tab-bar flex flex-col h-lvh bg-warm-50 relative">
      {/* Greeting + avatar, matching the mockup header */}
      <div className="px-6 pb-1" style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[12px] text-[var(--color-label-3)]">{today}</p>
            <h1 className="text-[30px] font-bold tracking-[-0.022em] leading-tight mt-0.5 truncate">
              {t('home.greeting', { name: user?.username ?? '' })}
            </h1>
          </div>
          <button onClick={() => navigate('/account')}
            className="w-12 h-12 rounded-full shrink-0 bg-[var(--color-tint-soft)] text-forest-500 font-bold text-[15px] flex items-center justify-center">
            {(user?.username ?? '?').slice(0, 2).toUpperCase()}
          </button>
        </div>
      </div>

      {/* Hero: outstanding items + completion ring */}
      <div className="px-6 pt-3">
        <div className="feat flex items-center gap-4">
          <div className="flex-1 min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-[var(--color-label-3)]">
              {t('home.stillToBuy')}
            </p>
            <p className="mt-1 flex items-baseline gap-2">
              <span className="text-[50px] font-bold leading-none tracking-[-0.03em] tabular-nums">{remaining}</span>
              <span className="text-[14px] text-muted">{t('home.itemsWord')}</span>
            </p>
            <p className="text-[12px] text-muted mt-2 truncate">
              {t('home.heroMeta', {
                lists: String(lists.length),
                stores: String(storeCount),
                people: String(peopleCount),
              })}
            </p>
          </div>
          <ProgressRing pct={overallPct} />
        </div>
      </div>

      {/* Pastel stat tiles */}
      <div className="px-6 pt-3 grid grid-cols-3 gap-2.5">
        <StatTile tone="meat"   icon={AlertTriangle} value={lowStockCount}    label={t('home.statLow')}       onClick={() => navigate('/stock')} />
        <StatTile tone="dairy"  icon={Users}         value={peopleCount}      label={t('home.statShared')}    onClick={() => navigate('/family')} />
        <StatTile tone="pantry" icon={FileText}      value={templates.length} label={t('home.statTemplates')} onClick={() => navigate('/templates')} />
      </div>

      {/* Offline queue badge */}
      {pendingCount > 0 && (
        <div className="mx-3.5 mt-2 px-3.5 py-2 bg-amber-50 border border-amber-200 rounded-xl text-amber-700 text-xs font-medium">
          {t('home.pendingChanges', { count: pendingCount, type: pendingCount === 1 ? t('home.pendingChange') : t('home.pendingChanges.plural') })}
        </div>
      )}

      {/* Pull to refresh indicator */}
      {pullDistance > 0 && (
        <div className="flex items-center justify-center py-2 text-muted text-xs">
          {refreshing ? t('home.pullLoading') : pullDistance >= 60 ? t('home.pullReady') : t('home.pullPulling')}
        </div>
      )}

      {/* Content */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-3.5 pb-32 scroll-container">
        <p className="sh">{t('home.activeLists')}</p>

        {isLoading && <div className="text-center text-muted py-8 text-sm">{t('home.loading')}</div>}

        {lists.length > 0 && (
          <Reorderable
            className="grp"
            items={lists.filter((l) => !isPendingDelete(l.id))}
            getId={(l) => l.id}
            onReorder={(ids) => reorderListsMutation.mutate(ids)}>
            {(list) => {
              const left = list.total_items - list.checked_items;
              const subtitle = list.stores && list.stores.length > 0
                ? `${list.stores.map((s) => s.name).join(', ')} · ${list.checked_items}/${list.total_items}`
                : list.members.length === 1 ? t('home.member') : t('home.members', { count: list.members.length });
              return (
                <SwipeToDelete onDelete={() => deleteWithUndo({ id: list.id, message: t('undo.listDeleted', { name: list.name }), onCommit: () => deleteListMutation.mutate(list.id) })}>
                  <div onClick={() => navigate(`/lists/${list.id}`)} className="row">
                    <IconTile emoji={list.emoji} name={list.name} size={40} />
                    <div className="nm">
                      <div className="t">{list.name}</div>
                      <div className="s flex items-center gap-1.5">
                        <span className="flex -space-x-1.5">
                          {list.members.slice(0, 3).map((m) => (
                            <Avatar key={m.id} name={m.username} size={16} />
                          ))}
                        </span>
                        <span className="truncate">{subtitle}</span>
                      </div>
                      {/* Completion bar — the mockup's per-list progress cue */}
                      <div className="pbar mt-2 max-w-[150px]">
                        <i style={{ width: `${list.total_items > 0 ? (list.checked_items / list.total_items) * 100 : 0}%` }} />
                      </div>
                    </div>
                    <div className="flex flex-col items-end shrink-0">
                      <span className="ac leading-none">
                        {left > 0 ? left : <span className="text-forest-500">✓</span>}
                      </span>
                      {left > 0 && (
                        <span className="text-[10.5px] text-[var(--color-label-3)] mt-1">{t('home.left')}</span>
                      )}
                    </div>
                    <ChevronRight size={16} className="text-[var(--color-label-3)] shrink-0" strokeWidth={2.2} />
                  </div>
                </SwipeToDelete>
              );
            }}
          </Reorderable>
        )}

        {!isLoading && lists.length === 0 && (
          <div className="grp">
            <div className="row" onClick={() => navigate('/lists/new')}>
              <div className="ic ic-tile tint">
                <Plus size={16} strokeWidth={2.4} />
              </div>
              <div className="nm">
                <div className="t">{t('home.createFirstList')}</div>
                <div className="s">{t('home.noLists')}</div>
              </div>
              <ChevronRight size={14} className="text-[var(--color-label-3)] shrink-0" strokeWidth={2.2} />
            </div>
          </div>
        )}

        {/* Templates */}
        {templates.length > 0 && (
          <>
            <p className="sh">{t('home.templates')}</p>
            <div className="flex gap-2 overflow-x-auto no-scrollbar pb-1 -mx-6 px-6">
              {templates.map((tpl) => (
                <button key={tpl.id} onClick={() => navigate(`/templates/${tpl.id}`)} className="chip flex-shrink-0">
                  <CategoryGlyph emoji={tpl.emoji} name={tpl.name} size={14} />
                  <span className="whitespace-nowrap">{tpl.name}</span>
                </button>
              ))}
              <button onClick={() => navigate('/templates')}
                className="chip flex-shrink-0"
                style={{ background: 'transparent', border: '1px dashed var(--color-label-3)', color: 'var(--color-label-2)' }}>
                <Plus size={12} />
                <span className="whitespace-nowrap">{t('home.newTemplate')}</span>
              </button>
            </div>
          </>
        )}
        {templates.length === 0 && (
          <button onClick={() => navigate('/templates')} className="grp w-full text-left mt-4">
            <div className="row">
              <div className="ic">
                <FileText size={15} className="text-forest-500" strokeWidth={1.8} />
              </div>
              <div className="nm">
                <div className="t">{t('home.templatesTitle')}</div>
                <div className="s">{t('home.templatesHint')}</div>
              </div>
              <ChevronRight size={14} className="text-[var(--color-label-3)] shrink-0" strokeWidth={2.2} />
            </div>
          </button>
        )}

        {/* Quick Add */}
        {history.length > 0 && (
          <>
            <p className="sh">{t('home.quickAdd')}</p>
            <div className="flex flex-wrap gap-2">
              {history.slice(0, 6).map((item) => (
                <button key={item.id} className="chip" disabled={lists.length === 0}
                  onClick={() => setQuickAddItem(item)}>
                  <CategoryGlyph emoji={item.category_emoji} size={14} />
                  <span>{item.name}</span>
                </button>
              ))}
            </div>
          </>
        )}

        {/* Archived */}
        {archivedLists.length > 0 && (
          <>
            <button onClick={() => setShowArchived(!showArchived)} className="flex items-center gap-2 mt-5 mb-1.5">
              <Archive size={11} className="text-muted" />
              <p className="sh m-0">{t('home.archivedLists')} ({archivedLists.length})</p>
            </button>
            {showArchived && (
              <div className="grp opacity-80">
                {archivedLists.map((list) => (
                  <SwipeToDelete key={list.id} onDelete={() => unarchiveMutation.mutate(list.id)} label={t('home.unarchive')} bgColor="bg-forest-500">
                    <div onClick={() => navigate(`/lists/${list.id}`)} className="row">
                      <IconTile emoji={list.emoji} name={list.name} size={40} />
                      <div className="nm">
                        <div className="t">{list.name}</div>
                        <div className="s">
                          {list.checked_items}/{list.total_items}
                          {list.archived_at && new Date(list.archived_at).getFullYear() > 2000
                            ? ` · ${new Date(list.archived_at).toLocaleDateString()}`
                            : ''}
                        </div>
                      </div>
                      <Archive size={14} className="text-muted shrink-0" />
                    </div>
                  </SwipeToDelete>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {/* Quick add: pick the list a frequently bought item goes on */}
      {quickAddItem && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 modal-backdrop"
          onClick={() => setQuickAddItem(null)}>
          <div className="bg-white rounded-t-3xl p-5 w-full max-w-lg modal-sheet"
            style={{ paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))' }}
            onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-1">
              <h3 className="text-lg font-semibold text-forest-500">
                {t('home.quickAddTo', { name: quickAddItem.name })}
              </h3>
              <button onClick={() => setQuickAddItem(null)} aria-label={t('common.cancel')}>
                <X size={20} className="text-muted" />
              </button>
            </div>
            <p className="text-sm text-muted mb-3">{t('home.quickAddHint')}</p>
            <div className="grp">
              {lists.map((list) => (
                <button key={list.id} className="row w-full text-left"
                  disabled={quickAddMutation.isPending}
                  onClick={() => quickAddMutation.mutate({ listId: list.id, item: quickAddItem })}>
                  <IconTile emoji={list.emoji} name={list.name} size={36} />
                  <div className="nm"><div className="t">{list.name}</div></div>
                  <Plus size={16} className="text-forest-500 shrink-0" strokeWidth={2.2} />
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* FAB */}
      <Fab onClick={() => navigate('/lists/new')} label={t('fab.newList')} />

      <TabBar />
    </div>
  );
}

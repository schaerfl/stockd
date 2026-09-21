import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, BoxArchive, FileContent, ChevronRight, TriangleWarning, Xmark } from '../lib/ui-icons';
import { api } from '../lib/api';
import { useAuth } from '../hooks/useAuth';
import { useI18n } from '../i18n/I18nContext';
import TabBar from '../components/TabBar';
import Fab from '../components/Fab';
import SwipeToDelete from '../components/SwipeToDelete';
import Reorderable from '../components/Reorderable';
import { useUndo } from '../components/UndoToast';
import { IconTile, CategoryGlyph } from '../lib/icons';
import PageHeader from '../components/PageHeader';
import SummaryCard from '../components/SummaryCard';
import Modal from '../components/Modal';
import { LOW_STOCK_THRESHOLD } from '../lib/constants';
import { pressable } from '../lib/a11y';
import { usePullToRefresh } from '../hooks/usePullToRefresh';

export default function Home() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { user } = useAuth();
  const { t, locale } = useI18n();
  const { deleteWithUndo, isPendingDelete } = useUndo();
  const { data: lists = [], isLoading } = useQuery({ queryKey: ['lists'], queryFn: api.getLists });
  const { data: history = [] } = useQuery({ queryKey: ['history'], queryFn: () => api.getHistory() });
  const { data: archivedLists = [] } = useQuery({ queryKey: ['archivedLists'], queryFn: api.getArchivedLists });
  const { data: templates = [] } = useQuery({ queryKey: ['templates'], queryFn: api.getTemplates });
  const scrollRef = useRef<HTMLDivElement>(null);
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

  // Summary card + stat tile figures, derived from what the page already loads.
  const { data: stock = [] } = useQuery({ queryKey: ['stock'], queryFn: api.getStock });
  const totalItems = lists.reduce((n, l) => n + l.total_items, 0);
  const checkedItems = lists.reduce((n, l) => n + l.checked_items, 0);
  const remaining = totalItems - checkedItems;
  const overallPct = totalItems > 0 ? Math.round((checkedItems / totalItems) * 100) : 0;
  const storeCount = new Set(lists.flatMap((l) => l.stores?.map((s) => s.id) ?? [])).size;
  const peopleCount = new Set(lists.flatMap((l) => l.members.map((m) => m.id))).size;
  const lowStockCount = stock.filter((s) => s.quantity <= LOW_STOCK_THRESHOLD).length;

  return (
    <div className="flex flex-col h-lvh bg-warm-50 relative">
      <PageHeader
        title={t('home.greeting', { name: user?.username ?? '' })}
        tag={new Date().toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' })}
        actions={
          <button onClick={() => navigate('/account')} aria-label={t('tabBar.account')}
            className="w-11 h-11 rounded-full shrink-0 bg-[var(--color-brand)] text-[var(--color-on-brand)] text-[13px] font-extrabold flex items-center justify-center">
            {(user?.username ?? '?').slice(0, 2).toUpperCase()}
          </button>
        }
      />

      {/* Pull to refresh indicator */}
      {pullDistance > 0 && (
        <div className="flex items-center justify-center py-2 text-muted text-xs">
          {refreshing ? t('home.pullLoading') : pullDistance >= 60 ? t('home.pullReady') : t('home.pullPulling')}
        </div>
      )}

      {/* Everything below the header scrolls */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 pb-tabbar scroll-container flex flex-col gap-3">
        <SummaryCard
          label={t('home.stillToBuy')}
          value={remaining}
          unit={t('home.itemsWord')}
          tags={[
            t(lists.length === 1 ? 'home.metaList' : 'home.metaLists', { count: String(lists.length) }),
            t(storeCount === 1 ? 'home.metaStore' : 'home.metaStores', { count: String(storeCount) }),
            t(peopleCount === 1 ? 'home.metaPerson' : 'home.metaPeople', { count: String(peopleCount) }),
          ]}
          pct={overallPct}
          caption={t('home.ofTotal', { done: checkedItems, total: totalItems })}
        />

        {/* Low stock + Templates shortcuts */}
        <div className="flex gap-2">
          <button onClick={() => navigate('/stock')}
            className="flex-1 flex items-center gap-3 bg-[var(--color-warm-100)] border border-[var(--color-separator)] rounded-[18px] px-3.5 py-3 text-left">
            <span className="w-9 h-9 rounded-[12px] bg-[var(--color-fill)] flex items-center justify-center shrink-0 text-[var(--color-low)]">
              <TriangleWarning size={17} />
            </span>
            <span className="flex flex-col gap-0.5 min-w-0">
              <span className="text-[20px] font-extrabold leading-none tracking-[-0.03em] text-[var(--color-low)]">{lowStockCount}</span>
              <span className="text-[12px] text-[var(--color-label-2)]">{t('home.statLow')}</span>
            </span>
          </button>
          <button onClick={() => navigate('/templates')}
            className="flex-1 flex items-center gap-3 bg-[var(--color-warm-100)] border border-[var(--color-separator)] rounded-[18px] px-3.5 py-3 text-left">
            <span className="w-9 h-9 rounded-[12px] bg-[var(--color-fill)] flex items-center justify-center shrink-0 text-[var(--color-label)]">
              <FileContent size={17} />
            </span>
            <span className="flex flex-col gap-0.5 min-w-0">
              <span className="text-[20px] font-extrabold leading-none tracking-[-0.03em]">{templates.length}</span>
              <span className="text-[12px] text-[var(--color-label-2)]">{t('home.statTemplates')}</span>
            </span>
          </button>
        </div>

        <p className="sh">{t('home.activeLists')}</p>

        {isLoading && <div className="text-center text-muted py-8 text-sm">{t('home.loading')}</div>}

        {lists.length > 0 && (
          <Reorderable
            className="flex flex-col gap-2"
            items={lists.filter((l) => !isPendingDelete(l.id))}
            getId={(l) => l.id}
            onReorder={(ids) => reorderListsMutation.mutate(ids)}>
            {(list) => {
              const left = list.total_items - list.checked_items;
              const subtitle = list.stores && list.stores.length > 0
                ? list.stores.map((s) => s.name).join(', ')
                : list.members.length === 1 ? t('home.member') : t('home.members', { count: list.members.length });
              return (
                <SwipeToDelete onDelete={() => deleteWithUndo({ id: list.id, message: t('undo.listDeleted', { name: list.name }), onCommit: () => deleteListMutation.mutate(list.id) })}>
                  <div {...pressable(() => navigate(`/lists/${list.id}`))}
                    className="flex items-center gap-3.5 bg-[var(--color-warm-100)] border border-[var(--color-separator)] rounded-[20px] p-3.5">
                    <IconTile emoji={list.emoji} name={list.name} size={44} />
                    <div className="flex-1 min-w-0 flex flex-col gap-2">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[17px] font-bold tracking-[-0.015em] truncate">{list.name}</span>
                        <span className="text-[13.5px] font-semibold text-[var(--color-tint)] shrink-0">
                          {left > 0 ? t('home.leftCount', { count: left }) : t('home.done')}
                        </span>
                      </div>
                      <div className="pbar">
                        <i style={{ width: `${list.total_items > 0 ? (list.checked_items / list.total_items) * 100 : 0}%` }} />
                      </div>
                      <span className="text-[12.5px] text-[var(--color-label-2)] truncate">{subtitle}</span>
                    </div>
                  </div>
                </SwipeToDelete>
              );
            }}
          </Reorderable>
        )}

        {!isLoading && lists.length === 0 && (
          <div className="grp">
            <div className="row" {...pressable(() => navigate('/lists/new'))}>
              <div className="ic ic-tile tint">
                <Plus size={16} />
              </div>
              <div className="nm">
                <div className="t">{t('home.createFirstList')}</div>
                <div className="s">{t('home.noLists')}</div>
              </div>
              <ChevronRight size={14} className="text-[var(--color-label-3)] shrink-0" />
            </div>
          </div>
        )}

        {/* Templates */}
        {templates.length > 0 && (
          <>
            <p className="sh">{t('home.templates')}</p>
            <div className="flex gap-2 overflow-x-auto no-scrollbar pb-1 -mx-4 px-4">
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
          <button onClick={() => navigate('/templates')} className="grp w-full text-left">
            <div className="row">
              <div className="ic">
                <FileContent size={15} className="text-forest-500" />
              </div>
              <div className="nm">
                <div className="t">{t('home.templatesTitle')}</div>
                <div className="s">{t('home.templatesHint')}</div>
              </div>
              <ChevronRight size={14} className="text-[var(--color-label-3)] shrink-0" />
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
            <button onClick={() => setShowArchived(!showArchived)} className="flex items-center gap-2 mt-2">
              <BoxArchive size={11} className="text-muted" />
              <p className="sh m-0">{t('home.archivedLists')} ({archivedLists.length})</p>
            </button>
            {showArchived && (
              <div className="grp opacity-80">
                {archivedLists.map((list) => (
                  <SwipeToDelete key={list.id} onDelete={() => unarchiveMutation.mutate(list.id)} label={t('home.unarchive')} bgColor="bg-[var(--color-brand)]">
                    <div {...pressable(() => navigate(`/lists/${list.id}`))} className="row">
                      <IconTile emoji={list.emoji} name={list.name} size={40} />
                      <div className="nm">
                        <div className="t">{list.name}</div>
                        <div className="s">
                          {list.checked_items}/{list.total_items}
                          {list.archived_at && new Date(list.archived_at).getFullYear() > 2000
                            ? ` · ${new Date(list.archived_at).toLocaleDateString(locale)}`
                            : ''}
                        </div>
                      </div>
                      <BoxArchive size={14} className="text-muted shrink-0" />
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
        <Modal align="end" onClose={() => setQuickAddItem(null)}
          className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet"
          style={{ paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))' }}>
            <div className="sheet-grabber" />
            <div className="flex items-center justify-between mb-1">
              <h3 className="text-lg font-semibold text-forest-500">
                {t('home.quickAddTo', { name: quickAddItem.name })}
              </h3>
              <button onClick={() => setQuickAddItem(null)} aria-label={t('common.cancel')} className="hbtn">
                <Xmark size={16} />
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
                  <Plus size={16} className="text-forest-500 shrink-0" />
                </button>
              ))}
            </div>
        </Modal>
      )}

      {/* FAB */}
      <Fab onClick={() => navigate('/lists/new')} label={t('fab.newList')} />

      <TabBar />
    </div>
  );
}

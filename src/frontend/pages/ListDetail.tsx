import { useEffect, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, Pen3, BoxArchive, Refresh2, FileContent, Camera, ImageIcon, Route, Shop } from '../lib/ui-icons';
import { api } from '../lib/api';
import SwipeToDelete from '../components/SwipeToDelete';
import Reorderable from '../components/Reorderable';
import { useUndo } from '../components/UndoToast';
import TabBar from '../components/TabBar';
import Fab from '../components/Fab';
import PageHeader from '../components/PageHeader';
import SummaryCard from '../components/SummaryCard';
import Stepper from '../components/Stepper';
import { usePullToRefresh } from '../hooks/usePullToRefresh';
import { useI18n } from '../i18n/I18nContext';
import { translateCategoryName } from '../lib/categoryNames';
import { CategoryGlyph, resolveTone } from '../lib/icons';
import Modal from '../components/Modal';
import AisleSheet from '../components/AisleSheet';
import { sortByAisle } from '../lib/aisles';
import { UNITS } from '../lib/constants';
import { useCurrency } from '../hooks/useCurrency';

export default function ListDetail() {
  const { t } = useI18n();
  const { deleteWithUndo, isPendingDelete } = useUndo();
  const { money } = useCurrency();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [showCompletionPopup, setShowCompletionPopup] = useState(false);
  const [completionStep, setCompletionStep] = useState<'main' | 'receipt' | 'template'>('main');
  const [receiptPreview, setReceiptPreview] = useState<string | null>(null);
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [receiptAttaching, setReceiptAttaching] = useState(false);
  const [receiptAttached, setReceiptAttached] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [templateSaved, setTemplateSaved] = useState(false);
  const [editingQty, setEditingQty] = useState<string | null>(null);
  const [editQtyVal, setEditQtyVal] = useState('');
  const [editingUnit, setEditingUnit] = useState<string | null>(null);
  const [grouping, setGrouping] = useState<'category' | 'store'>(() =>
    localStorage.getItem('listGrouping') === 'store' ? 'store' : 'category'
  );
  // The store the list is being shopped in, for lists with several stores.
  const [pickedStore, setPickedStore] = useState<string | null>(() => localStorage.getItem(`listStore:${id}`));
  const [aislesFor, setAislesFor] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const prevAllChecked = useRef<boolean | null>(null);

  const { data: household } = useQuery({ queryKey: ['household'], queryFn: api.getHousehold });
  const { data: lists = [], isLoading: listsLoading } = useQuery({ queryKey: ['lists'], queryFn: api.getLists });
  const list = lists.find((l) => l.id === id);

  useEffect(() => {
    if (!listsLoading && lists.length > 0 && !list) {
      navigate('/', { replace: true });
    }
  }, [listsLoading, lists, list, navigate]);

  const { data: groups = [], isLoading } = useQuery({
    queryKey: ['items', id],
    queryFn: () => api.getItems(id!),
    enabled: !!id,
  });

  const { data: stores = [] } = useQuery({ queryKey: ['stores'], queryFn: api.getStores });
  const listStores = list?.stores ?? [];
  const activeStore = listStores.length === 1 ? listStores[0] : listStores.find((s) => s.id === pickedStore);
  const aislesOf = (storeId: string | null | undefined) => stores.find((s) => s.id === storeId)?.category_order;
  const categoryId = (g: (typeof groups)[number]) => g.category.id;

  const toggleMutation = useMutation({
    mutationFn: ({ itemId, checked }: { itemId: string; checked: boolean }) =>
      api.updateItem(id!, itemId, { is_checked: checked }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['items', id] });
      qc.invalidateQueries({ queryKey: ['lists'] });
      // Ticking an item moves it into the household stock and unticking takes
      // it back out, so the Vorrat page is stale the moment this succeeds.
      qc.invalidateQueries({ queryKey: ['stock'] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (itemId: string) => api.deleteItem(id!, itemId),
    // onSettled, not onSuccess: a 404 means someone else already deleted it,
    // so refetch either way instead of leaving the stale row on screen.
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['items', id] });
      qc.invalidateQueries({ queryKey: ['lists'] });
    },
  });

  // Reorders one category group. Optimistic, rolled back on error.
  const reorderMutation = useMutation({
    mutationFn: (ids: string[]) => api.reorderItems(id!, ids),
    onMutate: async (ids) => {
      await qc.cancelQueries({ queryKey: ['items', id] });
      const previous = qc.getQueryData<typeof groups>(['items', id]);
      qc.setQueryData(['items', id], (old: typeof groups | undefined) =>
        old?.map((g) => {
          if (!g.items.some((i) => ids.includes(i.id))) return g;
          const byId = new Map(g.items.map((i) => [i.id, i]));
          const moved = ids.map((itemId) => byId.get(itemId)).filter((i) => i !== undefined);
          return { ...g, items: [...moved, ...g.items.filter((i) => !ids.includes(i.id))] };
        })
      );
      return { previous };
    },
    onError: (_err, _ids, context) => {
      if (context?.previous) qc.setQueryData(['items', id], context.previous);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['items', id] }),
  });

  const updateQtyMutation = useMutation({
    mutationFn: ({ itemId, quantity, unit }: { itemId: string; quantity?: number; unit?: string }) =>
      api.updateItem(id!, itemId, { ...(quantity !== undefined && { quantity }), ...(unit !== undefined && { unit }) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['items', id] });
      qc.invalidateQueries({ queryKey: ['lists'] });
    },
  });

  const archiveMutation = useMutation({
    mutationFn: () => api.archiveList(id!),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['lists'] });
      navigate('/');
    },
  });

  const clearMutation = useMutation({
    mutationFn: () => api.clearList(id!),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['items', id] });
      qc.invalidateQueries({ queryKey: ['lists'] });
      setShowCompletionPopup(false);
    },
  });

  const saveTemplateMutation = useMutation({
    mutationFn: () => {
      const items = groups.flatMap((g) =>
        g.items.map((i) => ({ name: i.name, quantity: i.quantity, unit: i.unit ?? undefined, category_id: g.category.id }))
      );
      return api.createTemplate({ name: templateName || list?.name || 'Template', emoji: list?.emoji || '📋', items });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['templates'] });
      setTemplateSaved(true);
    },
  });

  const { pullDistance, refreshing } = usePullToRefresh({
    containerRef: scrollRef,
    onRefresh: async () => {
      await qc.invalidateQueries({ queryKey: ['items', id] });
      await qc.invalidateQueries({ queryKey: ['lists'] });
    },
  });

  const totalItems = groups.reduce((sum, g) => sum + g.items.length, 0);
  const checkedItems = groups.reduce((sum, g) => sum + g.items.filter((i) => i.is_checked).length, 0);
  const progress = totalItems > 0 ? Math.round((checkedItems / totalItems) * 100) : 0;
  const totalPrice = groups.reduce((sum, g) => sum + g.items.reduce((s, i) => s + i.price * i.quantity, 0), 0);
  const allChecked = totalItems > 0 && checkedItems === totalItems;
  const listMode = household?.list_mode ?? 'rotating';

  useEffect(() => {
    if (isLoading) return;
    // null until the items have loaded once: a list that is already complete
    // when opened must not greet the user with "All done!".
    if (allChecked && prevAllChecked.current === false) {
      setShowCompletionPopup(true);
    }
    prevAllChecked.current = allChecked;
  }, [allChecked, isLoading]);

  const changeGrouping = (mode: 'category' | 'store') => {
    setGrouping(mode);
    localStorage.setItem('listGrouping', mode);
  };

  const pickStore = (storeId: string) => {
    const next = storeId === pickedStore ? null : storeId;
    setPickedStore(next);
    if (next) localStorage.setItem(`listStore:${id}`, next);
    else localStorage.removeItem(`listStore:${id}`);
  };

  type ListItem = (typeof groups)[number]['items'][number];

  // Store grouping — a pure re-grouping of the already loaded items.
  // Stores sorted alphabetically, items without a store ("No store") last;
  // within a store the items follow its aisles.
  const storeGroups: { key: string; name: string | null; items: ListItem[] }[] = [];
  if (grouping === 'store') {
    const byStore = new Map<string, { key: string; name: string | null; items: ListItem[] }>();
    for (const group of groups) {
      for (const item of group.items) {
        const key = item.store_id ?? 'none';
        let sg = byStore.get(key);
        if (!sg) {
          sg = { key, name: item.store_id ? item.store_name : null, items: [] };
          byStore.set(key, sg);
        }
        sg.items.push(item);
      }
    }
    for (const [key, sg] of byStore) sg.items = sortByAisle(groups, aislesOf(key), categoryId).flatMap((g) => g.items.filter((i) => (i.store_id ?? 'none') === key));
    storeGroups.push(...[...byStore.values()].sort((a, b) => {
      if (a.name === null) return 1;
      if (b.name === null) return -1;
      return a.name.localeCompare(b.name);
    }));
  }

  // Single item row — shared by both groupings so checkbox, qty stepper,
  // unit picker and swipe-to-delete behave identically either way.
  const renderItem = (item: ListItem) => (
    <SwipeToDelete onDelete={() => deleteWithUndo({ id: item.id, message: t('undo.itemDeleted', { name: item.name }), onCommit: () => deleteMutation.mutate(item.id) })}>
      <div className="row" style={{ padding: '0 8px 0 4px', cursor: 'default' }}>
        <button
          onClick={() => toggleMutation.mutate({ itemId: item.id, checked: !item.is_checked })}
          aria-label={item.name}
          className="w-11 h-11 flex items-center justify-center shrink-0">
          <span className={`cbx ${item.is_checked ? 'on' : ''}`}>
            <svg viewBox="0 0 24 24"><path d="M5 12l5 5L20 7" /></svg>
          </span>
        </button>
        <div className="flex-1 min-w-0 flex flex-col gap-0.5">
          <span className={`text-[16px] font-semibold truncate ${item.is_checked ? 'line-through text-[var(--color-label-2)]' : ''}`}>
            {item.name}
          </span>
          {item.price > 0 && (
            <span className="text-[12px] text-[var(--color-label-2)]">{money(item.price)}</span>
          )}
        </div>
        {!item.is_checked && (
          editingQty === item.id ? (
            <input
              type="number"
              value={editQtyVal}
              onChange={(e) => setEditQtyVal(e.target.value)}
              onBlur={() => {
                const val = Math.max(1, Number(editQtyVal) || 1);
                updateQtyMutation.mutate({ itemId: item.id, quantity: val });
                setEditingQty(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  const val = Math.max(1, Number(editQtyVal) || 1);
                  updateQtyMutation.mutate({ itemId: item.id, quantity: val });
                  setEditingQty(null);
                }
              }}
              className="w-12 text-center text-[15px] font-bold text-[var(--color-tint)] bg-[var(--color-fill)] rounded-lg py-1 outline-none"
              autoFocus
            />
          ) : (
            <Stepper
              value={
                <button type="button"
                  onClick={() => { setEditingQty(item.id); setEditQtyVal(String(item.quantity)); }}
                  aria-label={t('common.edit')}
                  className="text-[15px] font-bold tabular-nums">
                  {item.quantity}
                </button>
              }
              unit={editingUnit === item.id ? (
                <select
                  value={item.unit || 'pcs'}
                  onChange={(e) => {
                    updateQtyMutation.mutate({ itemId: item.id, unit: e.target.value });
                    setEditingUnit(null);
                  }}
                  onBlur={() => setEditingUnit(null)}
                  autoFocus
                  className="text-[12.5px] text-[var(--color-tint)] bg-[var(--color-fill)] rounded-md py-0.5 px-1 outline-none font-sans">
                  {/* Keep a unit that isn't in the preset list (e.g. "Stk") selectable
                      instead of the select silently showing the first option. */}
                  {[...new Set([item.unit || 'pcs', ...UNITS])].map((u) => <option key={u} value={u}>{u}</option>)}
                </select>
              ) : (
                <button type="button" onClick={() => setEditingUnit(item.id)}
                  className="text-[12.5px] font-medium text-[var(--color-label-2)]">
                  {item.unit || 'pcs'}
                </button>
              )}
              onDec={() => { if (item.quantity > 1) updateQtyMutation.mutate({ itemId: item.id, quantity: item.quantity - 1 }); }}
              onInc={() => updateQtyMutation.mutate({ itemId: item.id, quantity: item.quantity + 1 })}
              decLabel={t('common.decrease')}
              incLabel={t('common.increase')}
            />
          )
        )}
      </div>
    </SwipeToDelete>
  );

  return (
    <div className="flex flex-col h-lvh bg-warm-50 relative">
      <PageHeader
        title={list?.name ?? ''}
        back={{ label: t('listDetail.back'), onClick: () => navigate('/') }}
        actions={
          <>
            <button onClick={() => navigate(`/receipt?list=${id}`)} className="hbtn" aria-label={t('receipt.title')}>
              <Camera size={18} />
            </button>
            <button onClick={() => navigate(`/lists/${id}/edit`)} className="hbtn" aria-label={t('common.edit')}>
              <Pen3 size={18} />
            </button>
          </>
        }
      />

      {/* Pull to refresh indicator */}
      {pullDistance > 0 && (
        <div className="flex items-center justify-center py-2 text-muted text-xs">
          {refreshing ? t('listDetail.pullLoading') : pullDistance >= 60 ? t('listDetail.pullReady') : t('listDetail.pullPulling')}
        </div>
      )}

      {/* Summary, grouping chips and items all scroll together */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 pb-tabbar scroll-container flex flex-col gap-3">
        <SummaryCard
          label={t('listDetail.stillToGet')}
          value={totalItems - checkedItems}
          unit={t('home.itemsWord')}
          tags={[
            ...(totalPrice > 0 ? [t('listDetail.spent', { amount: money(totalPrice) })] : []),
            ...(list?.stores && list.stores.length > 0 ? [list.stores.map((s) => s.name).join(' · ')] : []),
          ]}
          pct={progress}
          caption={t('home.ofTotal', { done: checkedItems, total: totalItems })}
        />

        {/* Grouping toggle — category (default) or store */}
        <div className="flex gap-1.5">
          <button className={`chip ${grouping === 'category' ? 'on' : ''}`} onClick={() => changeGrouping('category')}>
            {t('listDetail.groupByCategory')}
          </button>
          <button className={`chip ${grouping === 'store' ? 'on' : ''}`} onClick={() => changeGrouping('store')}>
            {t('listDetail.groupByStore')}
          </button>
        </div>

        {/* Whose aisles the categories follow. With one store there is nothing to pick. */}
        {grouping === 'category' && listStores.length > 0 && groups.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {listStores.length > 1 && listStores.map((s) => (
              <button key={s.id} className={`chip ${s.id === activeStore?.id ? 'on' : ''}`} aria-pressed={s.id === activeStore?.id} onClick={() => pickStore(s.id)}>
                <Shop size={14} /> {s.name}
              </button>
            ))}
            {activeStore && (
              <button className="chip" aria-label={t('aisles.arrangeIn', { store: activeStore.name })} onClick={() => setAislesFor(activeStore.id)}>
                <Route size={14} /> {listStores.length > 1 ? t('aisles.arrange') : t('aisles.arrangeIn', { store: activeStore.name })}
              </button>
            )}
          </div>
        )}

        {isLoading && <div className="text-center text-muted py-8">{t('home.loading')}</div>}

        {grouping === 'category'
          ? sortByAisle(groups, aislesOf(activeStore?.id), categoryId).map((group) => (
            <div key={group.category.id}>
              {/* Tone-coloured group heading, matched to the item tiles */}
              <div className="flex items-center gap-2 px-1 pt-1.5 pb-2 text-[13.5px] font-bold"
                style={{ color: `var(--cat-${resolveTone(group.category.emoji, group.category.name)}-fg)` }}>
                <CategoryGlyph emoji={group.category.emoji} name={group.category.name} size={15} />
                {translateCategoryName(group.category.name, t)}
              </div>
              <Reorderable
                className="grp"
                items={group.items.filter((i) => !isPendingDelete(i.id))}
                getId={(i) => i.id}
                onReorder={(ids) => reorderMutation.mutate(ids)}>
                {renderItem}
              </Reorderable>
            </div>
          ))
          : storeGroups.map((sg) => (
            <div key={sg.key}>
              <div className="flex items-center gap-2 px-1 pt-1.5 pb-2 text-[13.5px] font-bold text-[var(--color-label-2)]">
                <Shop size={15} />
                {sg.name ?? t('listDetail.noStore')}
                {sg.name !== null && (
                  <button onClick={() => setAislesFor(sg.key)} aria-label={t('aisles.arrangeIn', { store: sg.name })}
                    className="ml-auto -my-3 w-11 h-11 flex items-center justify-center text-[var(--color-tint)]">
                    <Route size={18} />
                  </button>
                )}
              </div>
              <div className="grp">
                {sg.items.filter((i) => !isPendingDelete(i.id)).map((item) => (
                  <div key={item.id}>{renderItem(item)}</div>
                ))}
              </div>
            </div>
          ))}

        {!isLoading && groups.length === 0 && (
          <div className="text-center py-12">
            <p className="text-muted text-sm mb-4">{t('listDetail.noItems')}</p>
            <button onClick={() => navigate(`/lists/${id}/items/new?new=1`)} className="cta max-w-[16rem] mx-auto">
              {t('listDetail.addFirstItem')}
            </button>
          </div>
        )}
      </div>

      {groups.length > 0 && <Fab onClick={() => navigate(`/lists/${id}/items/new`)} label={t('fab.addItem')} />}

      {/* Hidden file input for receipt */}
      <input ref={fileInputRef} type="file" accept="image/*" capture="environment" className="hidden"
        onChange={(e) => { if (e.target.files?.[0]) {
          const file = e.target.files[0];
          setReceiptFile(file);
          setReceiptAttached(false);
          const reader = new FileReader();
          reader.onload = () => setReceiptPreview(reader.result as string);
          reader.readAsDataURL(file);
        }}} />

      {/* Completion popup — multi-step */}
      {showCompletionPopup && (
        <Modal align="end"
          onClose={() => { setShowCompletionPopup(false); setCompletionStep('main'); setReceiptPreview(null); setTemplateSaved(false); setTemplateName(''); }}
          className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet">
            <div className="sheet-grabber" />

            {/* Step: Main */}
            {completionStep === 'main' && (
              <>
                <h3 className="text-lg font-bold text-forest-500 mb-1">{t('listDetail.allDone')}</h3>
                <p className="text-sm text-muted mb-4">
                  {totalPrice > 0 && <span className="font-semibold">{t('listDetail.totalSpent', { amount: money(totalPrice) })} · </span>}
                  {listMode === 'static' ? t('listDetail.archivePrompt') : t('listDetail.clearPrompt')}
                </p>

                <div className="space-y-2 mb-4">
                  {listMode === 'static' && (
                    <button onClick={() => setCompletionStep('receipt')}
                      className="w-full p-3.5 rounded-2xl bg-[var(--color-fill)] flex items-center gap-3 text-left">
                      <FileContent size={18} className="text-forest-500 shrink-0" />
                      <div>
                        <div className="text-[14px] font-semibold text-forest-500">{t('listDetail.addReceipt')}</div>
                        <div className="text-xs text-muted">{t('listDetail.addReceiptHint')}</div>
                      </div>
                    </button>
                  )}
                  <button onClick={() => { setTemplateName(list?.name || ''); setCompletionStep('template'); }}
                    className="w-full p-3.5 rounded-2xl bg-[var(--color-fill)] flex items-center gap-3 text-left">
                    <FileContent size={18} className="text-forest-500 shrink-0" />
                    <div>
                      <div className="text-[14px] font-semibold text-forest-500">{t('listDetail.saveAsTemplate')}</div>
                      <div className="text-xs text-muted">{t('listDetail.saveAsTemplateHint')}</div>
                    </div>
                  </button>
                </div>

                <div className="flex gap-2">
                  <button onClick={() => { setShowCompletionPopup(false); setCompletionStep('main'); }}
                    className="gbtn flex-1">
                    {t('listDetail.keepOpen')}
                  </button>
                  {listMode === 'static' ? (
                    <button onClick={() => archiveMutation.mutate()}
                      className="cta flex-1 flex items-center justify-center gap-1.5">
                      <BoxArchive size={14} /> {t('listDetail.archive')}
                    </button>
                  ) : (
                    <button onClick={() => clearMutation.mutate()}
                      className="cta flex-1 flex items-center justify-center gap-1.5">
                      <Refresh2 size={14} /> {t('listDetail.clearItems')}
                    </button>
                  )}
                </div>
              </>
            )}

            {/* Step: Receipt */}
            {completionStep === 'receipt' && (
              <>
                <h3 className="text-lg font-bold text-forest-500 mb-3">{t('listDetail.addReceipt')}</h3>
                {!receiptPreview ? (
                  <div className="space-y-2 mb-4">
                    <button onClick={() => { fileInputRef.current?.setAttribute('capture', 'environment'); fileInputRef.current?.click(); }}
                      className="w-full p-3.5 rounded-2xl bg-[var(--color-fill)] flex items-center gap-3">
                      <Camera size={20} className="text-forest-500" />
                      <span className="text-[14px] font-semibold text-forest-500">{t('receipt.takePhoto')}</span>
                    </button>
                    <button onClick={() => { fileInputRef.current?.removeAttribute('capture'); fileInputRef.current?.click(); }}
                      className="w-full p-3.5 rounded-2xl bg-[var(--color-fill)] flex items-center gap-3">
                      <ImageIcon size={20} className="text-forest-500" />
                      <span className="text-[14px] font-semibold text-forest-500">{t('receipt.upload')}</span>
                    </button>
                  </div>
                ) : (
                  <div className="mb-4">
                    <img src={receiptPreview} alt={t('common.receiptPhotoAlt')} className="w-full rounded-xl max-h-48 object-cover mb-2" />
                    {receiptAttached ? (
                      <p className="text-xs text-forest-500 font-semibold text-center flex items-center justify-center gap-1">
                        <Check size={13} /> {t('receipt.attached')}
                      </p>
                    ) : (
                      <button
                        onClick={async () => {
                          if (!receiptFile || !id) return;
                          setReceiptAttaching(true);
                          try {
                            await api.uploadReceipt(receiptFile, { list_id: id });
                            setReceiptAttached(true);
                          } finally {
                            setReceiptAttaching(false);
                          }
                        }}
                        disabled={receiptAttaching}
                        className="cta">
                        {receiptAttaching ? t('common.loading') : t('receipt.attach')}
                      </button>
                    )}
                  </div>
                )}
                <button onClick={() => setCompletionStep('main')}
                  className="gbtn mt-2">
                  {t('listDetail.backToSummary')}
                </button>
              </>
            )}

            {/* Step: Save as template */}
            {completionStep === 'template' && (
              <>
                <h3 className="text-lg font-bold text-forest-500 mb-3">{t('listDetail.saveAsTemplate')}</h3>
                {!templateSaved ? (
                  <>
                    <p className="text-sm text-muted mb-3">{t(totalItems === 1 ? 'listDetail.templatePromptOne' : 'listDetail.templatePrompt', { count: String(totalItems) })}</p>
                    <input type="text" value={templateName} onChange={(e) => setTemplateName(e.target.value)}
                      placeholder={t('templates.namePlaceholder')}
                      className="input mb-3" />
                    <button onClick={() => saveTemplateMutation.mutate()}
                      disabled={!templateName.trim() || saveTemplateMutation.isPending}
                      className="cta mb-2">
                      {saveTemplateMutation.isPending ? t('common.loading') : t('listDetail.saveTemplate')}
                    </button>
                  </>
                ) : (
                  <div className="text-center py-4 mb-2">
                    <div className="text-3xl mb-2">✓</div>
                    <p className="text-sm font-semibold text-forest-500">{t('listDetail.templateSaved')}</p>
                  </div>
                )}
                <button onClick={() => setCompletionStep('main')}
                  className="gbtn">
                  {t('listDetail.backToSummary')}
                </button>
              </>
            )}
        </Modal>
      )}

      {aislesFor && <AisleSheet storeId={aislesFor} onClose={() => setAislesFor(null)} />}

      <TabBar />
    </div>
  );
}

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router';
import { Barcode, Plus, Xmark, Magnifier, Target, ChevronRight, Tags, BoltLightning } from '../lib/ui-icons';
import { api } from '../lib/api';
import TabBar from '../components/TabBar';
import Fab from '../components/Fab';
import SwipeToDelete from '../components/SwipeToDelete';
import { useUndo } from '../components/UndoToast';
import PageHeader from '../components/PageHeader';
import Stepper from '../components/Stepper';
import Toggle from '../components/Toggle';
import { useI18n } from '../i18n/I18nContext';
import { translateCategoryName } from '../lib/categoryNames';
import { IconTile, CategoryGlyph, resolveTone } from '../lib/icons';
import Modal from '../components/Modal';
import ScanSheet from '../components/ScanSheet';
import { isLowStock } from '../lib/constants';
import { expiringFirst, expiryLabel, isExpiring } from '../lib/expiry';
import { pressable } from '../lib/a11y';

type StockItem = {
  id: string;
  name: string;
  quantity: number;
  /** Household's "full" level for this item; null when unset. */
  target_quantity: number | null;
  /** Restock threshold; null disables the auto-replenish rule. */
  min_quantity: number | null;
  auto_replenish: boolean;
  /** Best-before date of the oldest pack, YYYY-MM-DD. */
  expires_on: string | null;
  unit: string | null;
  category_id: string | null;
  category_name: string | null;
  category_emoji: string | null;
};

export default function Stock() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { t, locale } = useI18n();
  const [params] = useSearchParams();
  const { deleteWithUndo, isPendingDelete } = useUndo();
  const [search, setSearch] = useState('');
  const [showSearch, setShowSearch] = useState(false);
  const [filter, setFilter] = useState<'all' | 'low' | 'expiring' | 'auto'>(params.get('show') === 'expiring' ? 'expiring' : 'all');
  const [view, setView] = useState<'list' | 'category'>('list');
  const [showAdd, setShowAdd] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [addTab, setAddTab] = useState<'existing' | 'new'>('existing');
  const [existingSearch, setExistingSearch] = useState('');
  const [newName, setNewName] = useState('');
  const [newQty, setNewQty] = useState('1');
  const [newUnit, setNewUnit] = useState('');
  const [newCategoryId, setNewCategoryId] = useState<string | null>(null);
  const [newExpiry, setNewExpiry] = useState('');
  const [editingQty, setEditingQty] = useState<string | null>(null);
  const [editQtyVal, setEditQtyVal] = useState('');
  const [targetFor, setTargetFor] = useState<StockItem | null>(null);
  const [targetVal, setTargetVal] = useState('');
  const [minVal, setMinVal] = useState('');
  const [expiryVal, setExpiryVal] = useState('');
  const [autoOn, setAutoOn] = useState(false);
  // Items waiting for a target list (one row's +, or "Add all").
  const [listPick, setListPick] = useState<StockItem[] | null>(null);
  const [pickListId, setPickListId] = useState<string | null>(null);

  const { data: stockItems = [], isLoading } = useQuery({ queryKey: ['stock'], queryFn: api.getStock });
  const { data: categories = [] } = useQuery({ queryKey: ['categories'], queryFn: api.getCategories });
  const { data: historyItems = [] } = useQuery({ queryKey: ['searchItems', ''], queryFn: () => api.searchItems({}) });
  const { data: household } = useQuery({ queryKey: ['household'], queryFn: api.getHousehold });
  const { data: lists = [] } = useQuery({ queryKey: ['lists'], queryFn: api.getLists });
  const replenishList = lists.find((l) => l.id === household?.replenish_list_id) ?? null;

  const updateMutation = useMutation({
    mutationFn: ({ id, quantity }: { id: string; quantity: number }) => api.updateStock(id, { quantity }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['stock'] }); },
  });

  const targetMutation = useMutation({
    mutationFn: ({ id, ...data }: { id: string; target_quantity: number | null; min_quantity: number | null; auto_replenish: boolean; expires_on: string | null }) =>
      api.updateStock(id, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['stock'] }); setTargetFor(null); },
  });

  function openTargetEditor(item: StockItem) {
    setTargetFor(item);
    setTargetVal(item.target_quantity !== null ? String(item.target_quantity) : '');
    setMinVal(item.min_quantity !== null ? String(item.min_quantity) : '');
    setAutoOn(item.auto_replenish);
    setExpiryVal(item.expires_on ?? '');
  }

  function commitTarget() {
    if (!targetFor) return;
    const val = targetVal.trim() === '' ? null : Math.max(0, Number(targetVal) || 0);
    const min = minVal.trim() === '' ? null : Math.max(0, Number(minVal) || 0);
    targetMutation.mutate({ id: targetFor.id, target_quantity: val, min_quantity: min, auto_replenish: autoOn, expires_on: expiryVal || null });
  }

  const addMutation = useMutation({
    mutationFn: () => api.addStock({
      name: newName.trim(),
      quantity: Math.max(1, Number(newQty) || 1),
      unit: newUnit || undefined,
      category_id: newCategoryId || undefined,
      expires_on: newExpiry || undefined,
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['stock'] });
      setShowAdd(false); setNewName(''); setNewQty('1'); setNewUnit(''); setNewCategoryId(null); setNewExpiry('');
    },
  });

  const addExistingMutation = useMutation({
    mutationFn: (item: { name: string; category_id?: string }) =>
      api.addStock({ name: item.name, quantity: 1, category_id: item.category_id }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['stock'] }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteStock(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['stock'] }),
  });

  // How much to put on the list: top up to the target when one is set,
  // otherwise one unit.
  const neededQty = (s: StockItem) =>
    s.target_quantity !== null && s.target_quantity > s.quantity
      ? Math.round((s.target_quantity - s.quantity) * 100) / 100  // 3 - 0.4 must read 2.6, not 2.5999…
      : 1;

  const addToListMutation = useMutation({
    mutationFn: async ({ listId, items }: { listId: string; items: StockItem[] }) => {
      for (const s of items) {
        await api.addItem(listId, {
          name: s.name,
          quantity: neededQty(s),
          unit: s.unit ?? undefined,
          category_id: s.category_id ?? undefined,
        });
      }
    },
    onSuccess: (_res, { listId }) => {
      qc.invalidateQueries({ queryKey: ['lists'] });
      qc.invalidateQueries({ queryKey: ['items', listId] });
      setListPick(null);
    },
  });

  function openListPick(items: StockItem[]) {
    setPickListId(replenishList?.id ?? lists[0]?.id ?? null);
    setListPick(items);
  }

  function commitQtyEdit(item: StockItem) {
    const val = Math.max(0, Number(editQtyVal) || 0);
    if (val !== item.quantity) updateMutation.mutate({ id: item.id, quantity: val });
    setEditingQty(null);
  }

  // Rows inside their undo window drop out here rather than at each render
  // site, so the sections, the category groups, the header count and the
  // auto-added banner all agree about what is on the shelf.
  const visible = stockItems.filter((s) => !isPendingDelete(s.id));
  const filtered = search
    ? visible.filter((s) => s.name.toLowerCase().includes(search.toLowerCase()))
    : visible;

  const isLow = (s: StockItem) => isLowStock(s);
  // Auto-enabled items currently at or below their minimum — the rule has
  // already put them on the replenish list.
  const isAutoAdded = (s: StockItem) => s.auto_replenish && s.min_quantity !== null && s.quantity <= s.min_quantity;

  const lowItems = filtered.filter(isLow);
  const wellItems = filtered.filter((s) => !isLow(s));
  const autoAddedItems = visible.filter(isAutoAdded);
  const expiringCount = visible.filter((s) => isExpiring(s)).length;

  // The chip filter is a pure client-side slice of the same stock list.
  const chipItems = filter === 'low' ? filtered.filter(isLow)
    : filter === 'expiring' ? expiringFirst(filtered)
    : filter === 'auto' ? filtered.filter(isAutoAdded)
    : filtered;
  const chipLow = chipItems.filter(isLow);
  const chipWell = chipItems.filter((s) => !isLow(s));

  const grouped: Record<string, { category: { id: string; name: string; emoji: string }; items: StockItem[] }> = {};
  for (const item of chipItems) {
    const catKey = item.category_id ?? 'uncategorized';
    if (!grouped[catKey]) {
      grouped[catKey] = {
        category: { id: catKey, name: item.category_name ?? t('stock.other'), emoji: item.category_emoji ?? '🛒' },
        items: [],
      };
    }
    grouped[catKey].items.push(item);
  }

  function nameCell(item: StockItem) {
    return (
      <div className="nm">
        <div className="t">{item.name}</div>
        {item.expires_on && item.quantity > 0 && (
          <div className="s" style={isExpiring(item) ? { color: 'var(--color-low)', fontWeight: 600 } : undefined}>
            {expiryLabel(item.expires_on, t, locale)}
          </div>
        )}
      </div>
    );
  }

  // Rows are render helpers called as functions, not components defined in the
  // page: those would be a new type every render and remount every row.
  // Running-low row: name, amber amount and + to put it on a shopping list.
  // Row tap opens the target editor.
  function lowRow(item: StockItem) {
    return (
      <SwipeToDelete key={item.id} onDelete={() => deleteWithUndo({ id: item.id, message: t('undo.stockDeleted', { name: item.name }), onCommit: () => deleteMutation.mutate(item.id) })}>
        <div className="row" {...pressable(() => openTargetEditor(item))}>
          <IconTile emoji={item.category_emoji} name={item.category_name} size={32} />
          {nameCell(item)}
          {item.auto_replenish && <BoltLightning size={13} className="text-[var(--color-label-2)] shrink-0" />}
          <span className="text-[14px] font-semibold text-[var(--color-low)] whitespace-nowrap shrink-0">
            {item.quantity} {item.unit || 'pcs'}
          </span>
          <button
            onClick={(e) => { e.stopPropagation(); openListPick([item]); }}
            aria-label={t('stock.addItemToList', { name: item.name })}
            className="w-10 h-10 rounded-[12px] bg-[var(--color-fill)] text-[var(--color-tint)] flex items-center justify-center shrink-0">
            <Plus size={15} />
          </button>
        </div>
      </SwipeToDelete>
    );
  }

  function stockRow(item: StockItem) {
    return (
      <SwipeToDelete key={item.id} onDelete={() => deleteWithUndo({ id: item.id, message: t('undo.stockDeleted', { name: item.name }), onCommit: () => deleteMutation.mutate(item.id) })}>
        <div className="row" {...pressable(() => openTargetEditor(item))}>
          <IconTile emoji={item.category_emoji} name={item.category_name} size={32} />
          {nameCell(item)}
          {item.auto_replenish && <BoltLightning size={13} className="text-[var(--color-label-2)] shrink-0" />}
          {editingQty === item.id ? (
            <input
              type="number" value={editQtyVal}
              onChange={(e) => setEditQtyVal(e.target.value)}
              onBlur={() => commitQtyEdit(item)}
              onKeyDown={(e) => { if (e.key === 'Enter') commitQtyEdit(item); }}
              className="w-14 text-center text-[15px] font-bold text-[var(--color-tint)] bg-[var(--color-fill)] rounded-lg py-1 outline-none shrink-0"
              autoFocus
              onClick={(e) => e.stopPropagation()}
            />
          ) : (
            <Stepper
              value={
                <button type="button"
                  onClick={(e) => { e.stopPropagation(); setEditingQty(item.id); setEditQtyVal(String(item.quantity)); }}
                  className="text-[15px] font-bold tabular-nums">
                  {item.quantity}
                </button>
              }
              unit={item.unit || 'pcs'}
              onDec={() => updateMutation.mutate({ id: item.id, quantity: Math.max(0, item.quantity - 1) })}
              onInc={() => updateMutation.mutate({ id: item.id, quantity: item.quantity + 1 })}
              decLabel={t('common.decrease')}
              incLabel={t('common.increase')}
            />
          )}
        </div>
      </SwipeToDelete>
    );
  }

  return (
    <div className="flex flex-col h-lvh bg-warm-50 relative">
      <PageHeader
        title={t('stock.title')}
        tag={lowItems.length > 0 ? t('stock.lowTag', { count: String(lowItems.length) }) : undefined}
        tagTone="amber"
        actions={
          <>
            <button onClick={() => setShowSearch(!showSearch)} className="hbtn" aria-label={t('stock.searchPlaceholder')}>
              <Magnifier size={18} />
            </button>
            <button onClick={() => setView(view === 'category' ? 'list' : 'category')}
              className="hbtn" aria-pressed={view === 'category'} aria-label={t('stock.viewByCategory')}>
              <Tags size={18} />
            </button>
          </>
        }
      />

      <div className="px-4 pt-2 flex flex-col gap-2">
        {(showSearch || search !== '') && (
          <div className="search-pill">
            <Magnifier size={16} className="text-[var(--color-label-3)]" />
            <input type="text" placeholder={t('stock.searchPlaceholder')} value={search} autoFocus
              onChange={(e) => setSearch(e.target.value)} />
          </div>
        )}

        {/* Client-side filter chips over the same stock list */}
        <div className="flex gap-1.5 -mx-4 px-4 overflow-x-auto [scrollbar-width:none] [&>.chip]:shrink-0">
          <button className={`chip ${filter === 'all' ? 'on' : ''}`} onClick={() => setFilter('all')}>{t('stock.filterAll')}</button>
          <button className={`chip ${filter === 'low' ? 'on' : ''}`} onClick={() => setFilter('low')}>{t('stock.filterLow')}</button>
          <button className={`chip ${filter === 'expiring' ? 'on' : ''}`} onClick={() => setFilter('expiring')}>
            {t('stock.filterExpiring')}{expiringCount > 0 && ` · ${expiringCount}`}
          </button>
          <button className={`chip ${filter === 'auto' ? 'on' : ''}`} onClick={() => setFilter('auto')}>{t('stock.filterAuto')}</button>
        </div>

        {/* Auto-added banner — a result, not a warning, hence the forest tint */}
        {autoAddedItems.length > 0 && (
          <div className="lowbar ok">
            <span className="lowbar-ic"><Target size={18} /></span>
            <div className="min-w-0 flex-1">
              <p className="lowbar-t">{t('stock.autoAddedTitle', { count: String(autoAddedItems.length) })}</p>
              <p className="lowbar-s">{autoAddedItems.slice(0, 4).map((i) => i.name).join(' · ')}{replenishList ? ` → ${replenishList.name}` : ''}</p>
            </div>
            <button className="lowbar-btn" onClick={() => replenishList ? navigate(`/lists/${replenishList.id}`) : navigate('/family')}>{t('stock.autoAddedAction')}</button>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-4 pt-1 pb-tabbar scroll-container">
        {isLoading && <div className="text-center text-muted py-8 text-sm">{t('common.loading')}</div>}

        {/* What to use first: by date, not split into low and well stocked */}
        {view === 'list' && filter === 'expiring' && chipItems.length > 0 && (
          <>
            <p className="sh">{t('stock.expiringTitle')}</p>
            <div className="grp">{chipItems.map((item) => isLow(item) ? lowRow(item) : stockRow(item))}</div>
          </>
        )}

        {/* List view */}
        {view === 'list' && filter !== 'expiring' && chipItems.length > 0 && (
          <>
            {chipLow.length > 0 && (
              <>
                <div className="flex items-center justify-between">
                  <p className="sh">{t('stock.runningLow')}</p>
                  <button onClick={() => openListPick(chipLow)}
                    className="text-[13px] font-semibold text-[var(--color-tint)] h-8">
                    {t('stock.addAll')}
                  </button>
                </div>
                <div className="grp mb-3">
                  {chipLow.map(lowRow)}
                </div>
              </>
            )}
            {chipWell.length > 0 && (
              <>
                <p className="sh">{t('stock.inStockTitle')}</p>
                <div className="grp">
                  {chipWell.map(stockRow)}
                </div>
              </>
            )}
          </>
        )}

        {/* Category view */}
        {view === 'category' && Object.values(grouped).map((group) => (
          <div key={group.category.id}>
            <div className="flex items-center gap-2 px-1 pt-3 pb-2 text-[13.5px] font-bold"
              style={{ color: `var(--cat-${resolveTone(group.category.emoji, group.category.name)}-fg)` }}>
              <CategoryGlyph emoji={group.category.emoji} name={group.category.name} size={15} />
              {translateCategoryName(group.category.name, t)}
            </div>
            <div className="grp">
              {group.items.map((item) => isLow(item) ? lowRow(item) : stockRow(item))}
            </div>
          </div>
        ))}

        {!isLoading && filter === 'expiring' && chipItems.length === 0 && (
          <p className="text-muted text-sm text-center py-12">{t('stock.expiringNone')}</p>
        )}
        {!isLoading && filter !== 'expiring' && chipItems.length === 0 && !showAdd && (
          <div className="text-center py-12">
            <p className="text-muted text-sm">{t('stock.empty')}</p>
            <p className="text-[var(--color-label-3)] text-xs mt-1 mb-4">{t('stock.emptyHint')}</p>
            <button onClick={() => setShowAdd(true)} className="cta max-w-[16rem] mx-auto">
              {t('stock.addManual')}
            </button>
          </div>
        )}
      </div>

      <Fab onClick={() => setShowAdd(true)} label={t('fab.addStock')} />
      {/* Too many buttons for the header, where the title needs the room. */}
      <button onClick={() => setScanning(true)} aria-label={t('scan.open')} title={t('scan.open')}
        className="fab absolute right-[23px] z-20"
        style={{ width: 52, height: 52, bottom: 'calc(178px + env(safe-area-inset-bottom))', background: 'var(--color-warm-100)', color: 'var(--color-label)', border: '1px solid var(--color-separator)' }}>
        <Barcode size={24} />
      </button>

      {scanning && <ScanSheet onClose={() => setScanning(false)} />}

      {/* Pick the shopping list low items go on */}
      {listPick && (
        <Modal align="end" onClose={() => setListPick(null)}
          className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet max-h-[85lvh] overflow-y-auto"
          style={{ paddingBottom: 'max(20px, env(safe-area-inset-bottom))' }}>
          <div className="sheet-grabber" />
          <div className="flex items-center justify-between mb-1">
            <h3 className="text-[20px] font-extrabold tracking-[-0.02em]">{t('search.addToListTitle')}</h3>
            <button onClick={() => setListPick(null)} className="hbtn" aria-label={t('common.close')}><Xmark size={16} /></button>
          </div>
          <p className="text-[14px] text-[var(--color-label-2)] mb-4">
            {listPick.map((s) => `${s.name} · ${neededQty(s)} ${s.unit || 'pcs'}`).join(', ')}
          </p>
          {lists.length === 0 ? (
            <p className="text-[14px] text-[var(--color-label-2)] py-4 text-center">{t('search.noLists')}</p>
          ) : (
            <>
              <span className="lbl">{t('search.selectList')}</span>
              <div className="grp mb-4">
                {lists.map((list) => {
                  const on = pickListId === list.id;
                  return (
                    <button key={list.id} onClick={() => setPickListId(list.id)} aria-pressed={on}
                      className="row w-full text-left">
                      <IconTile emoji={list.emoji} name={list.name} size={32} />
                      <span className="nm"><span className="t block">{list.name}</span></span>
                      <span className={`cbx ${on ? 'on' : ''}`}>
                        <svg viewBox="0 0 24 24"><path d="M5 12l5 5L20 7" /></svg>
                      </span>
                    </button>
                  );
                })}
              </div>
              <button className="cta"
                disabled={!pickListId || addToListMutation.isPending}
                onClick={() => { if (pickListId) addToListMutation.mutate({ listId: pickListId, items: listPick }); }}>
                {addToListMutation.isPending ? t('search.adding') : t('search.confirm')}
              </button>
            </>
          )}
        </Modal>
      )}

      {/* Target quantity editor — the "full" level the item is measured against */}
      {targetFor && (
        <Modal align="end" onClose={() => setTargetFor(null)}
          className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet max-h-[85lvh] overflow-y-auto"
          style={{ paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))' }}>
            <div className="sheet-grabber" />
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-semibold text-forest-500">
                {t('stock.targetTitle', { name: targetFor.name })}
              </h3>
              <button onClick={() => setTargetFor(null)} aria-label={t('common.cancel')} className="hbtn">
                <Xmark size={16} />
              </button>
            </div>
            <p className="text-sm text-muted mb-3">{t('stock.targetHint')}</p>
            <div className="grp mb-3">
              <div className="field">
                <label>{t('stock.fullAt')}{targetFor.unit ? ` (${targetFor.unit})` : ''}</label>
                <input type="number" value={targetVal} onChange={(e) => setTargetVal(e.target.value)}
                  min={0} step="any" autoFocus
                  onKeyDown={(e) => { if (e.key === 'Enter') commitTarget(); }} />
              </div>
              <div className="h-px bg-[var(--color-separator)] mx-3.5" />
              <div className="field">
                <label>{t('stock.restockBelow')}{targetFor.unit ? ` (${targetFor.unit})` : ''}</label>
                <input type="number" value={minVal} onChange={(e) => setMinVal(e.target.value)}
                  min={0} step="any"
                  onKeyDown={(e) => { if (e.key === 'Enter') commitTarget(); }} />
              </div>
            </div>
            <div className="grp mb-3">
              <div className="field relative">
                <label htmlFor="stock-expiry">{t('stock.expiryDate')}</label>
                <input id="stock-expiry" type="date" value={expiryVal} onChange={(e) => setExpiryVal(e.target.value)} />
                {expiryVal !== '' && (
                  <button type="button" onClick={() => setExpiryVal('')} aria-label={t('stock.clearDate')}
                    className="hbtn absolute right-2 top-1/2 -translate-y-1/2">
                    <Xmark size={14} />
                  </button>
                )}
              </div>
            </div>
            {/* Auto rule and its destination are separate cards in the mockup. */}
            <div className="grp mb-3">
              <div className="row">
                <div className="nm"><div className="t">{t('stock.autoAdd')}</div></div>
                <Toggle on={autoOn} onChange={setAutoOn} label={t('stock.autoAdd')} />
              </div>
            </div>
            <div className="grp mb-3">
              <div className="row" onClick={() => navigate('/family')}>
                {/* Regular weight here — the mockup lets the list name, not the label, carry the emphasis. */}
                <div className="nm"><div className="t font-normal">{t('stock.addTo')}</div></div>
                <span className="text-[15px] font-bold text-forest-500">
                  {replenishList ? replenishList.name : t('stock.noReplenishList')}
                </span>
                <ChevronRight size={16} className="text-[var(--color-label-3)]" />
              </div>
            </div>
            {/* The rule in words, before it acts on the list. */}
            {autoOn && minVal.trim() !== '' && replenishList && (() => {
              const min = Math.max(0, Number(minVal) || 0);
              const full = targetVal.trim() !== '' ? Math.max(0, Number(targetVal) || 0) : min;
              const add = Math.max(1, Math.ceil(full - targetFor.quantity));
              return (
                <div className="rounded-2xl bg-[var(--color-tint-soft)] text-[var(--color-tint)] text-[11.5px] px-3.5 py-3 mb-3">
                  {t('stock.replenishPreview', { qty: String(targetFor.quantity), min: String(min), add: String(add), list: replenishList.name })}
                </div>
              );
            })()}
            <div className="flex gap-2">
              <button onClick={() => { setTargetVal(''); setMinVal(''); setAutoOn(false); targetMutation.mutate({ id: targetFor.id, target_quantity: null, min_quantity: null, auto_replenish: false, expires_on: expiryVal || null }); }}
                disabled={targetMutation.isPending}
                className="gbtn flex-1">
                {t('stock.noTarget')}
              </button>
              <button onClick={commitTarget} disabled={targetMutation.isPending} className="cta flex-1">
                {t('common.save')}
              </button>
            </div>
        </Modal>
      )}

      {/* Add stock modal */}
      {showAdd && (
        <Modal align="end" onClose={() => { setShowAdd(false); setExistingSearch(''); setAddTab('existing'); }}
          className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg max-h-[80vh] flex flex-col modal-sheet"
          style={{ paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))' }}>
            <div className="sheet-grabber" />
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-semibold text-forest-500">{t('stock.addTitle')}</h3>
              <button onClick={() => { setShowAdd(false); setExistingSearch(''); setAddTab('existing'); }} aria-label={t('common.close')} className="hbtn">
                <Xmark size={16} />
              </button>
            </div>

            <div className="seg mb-3">
              <button className={addTab === 'existing' ? 'on' : ''} onClick={() => setAddTab('existing')}>{t('stock.tabExisting')}</button>
              <button className={addTab === 'new' ? 'on' : ''} onClick={() => setAddTab('new')}>{t('stock.tabNew')}</button>
            </div>

            {addTab === 'existing' ? (
              <div className="flex-1 overflow-y-auto min-h-0">
                <div className="search-pill mb-2">
                  <Magnifier size={14} className="text-[var(--color-label-2)]" />
                  <input type="text" value={existingSearch} onChange={(e) => setExistingSearch(e.target.value)}
                    placeholder={t('stock.searchExisting')} autoFocus />
                </div>
                <div className="grp">
                  {(() => {
                    const stockNames = new Set(stockItems.map((s) => s.name.toLowerCase()));
                    const available = historyItems.filter((item) => {
                      if (stockNames.has(item.name.toLowerCase())) return false;
                      if (existingSearch && !item.name.toLowerCase().includes(existingSearch.toLowerCase())) return false;
                      return true;
                    });
                    return available.length > 0 ? available.map((item) => (
                      <div key={item.name} className="row" {...pressable(() => addExistingMutation.mutate({ name: item.name, category_id: item.category_id ?? undefined }))}>
                        <IconTile emoji={item.category_emoji} size={40} />
                        <div className="nm"><div className="t">{item.name}</div></div>
                        <Plus size={16} className="text-forest-500" />
                      </div>
                    )) : (
                      <p className="text-center text-muted text-sm py-6 px-4">{t('stock.noExisting')}</p>
                    );
                  })()}
                </div>
              </div>
            ) : (
              <div className="space-y-3 flex-1 overflow-y-auto min-h-0">
                <div className="grp">
                  <div className="field">
                    <label>{t('stock.namePlaceholder')}</label>
                    <input type="text" value={newName} onChange={(e) => setNewName(e.target.value)} autoFocus />
                  </div>
                  <div className="h-px bg-[var(--color-separator)] mx-3.5" />
                  <div className="flex">
                    <div className="field flex-1">
                      <label>{t('addItem.qty')}</label>
                      <input type="number" value={newQty} onChange={(e) => setNewQty(e.target.value)} min={1} />
                    </div>
                    <div className="w-px bg-[var(--color-separator)] my-3" />
                    <div className="field flex-1">
                      <label>{t('addItem.unit')}</label>
                      <input type="text" value={newUnit} onChange={(e) => setNewUnit(e.target.value)} placeholder={t('stock.unitPlaceholder')} />
                    </div>
                  </div>
                  <div className="h-px bg-[var(--color-separator)] mx-3.5" />
                  <div className="field">
                    <label htmlFor="new-expiry">{t('stock.expiryDate')}</label>
                    <input id="new-expiry" type="date" value={newExpiry} onChange={(e) => setNewExpiry(e.target.value)} />
                  </div>
                </div>

                {categories.length > 0 && (
                  <div>
                    <p className="sh m-0 mb-2">{t('stock.category')}</p>
                    <div className="flex gap-2 flex-wrap">
                      {categories.map((c) => (
                        <button key={c.id} onClick={() => setNewCategoryId(newCategoryId === c.id ? null : c.id)}
                          className={`chip ${newCategoryId === c.id ? 'on' : ''}`}>
                          <CategoryGlyph emoji={c.emoji} name={c.name} size={14} />
                          <span>{translateCategoryName(c.name, t)}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <button onClick={() => addMutation.mutate()} disabled={!newName.trim() || addMutation.isPending} className="cta">
                  {t('stock.addButton')}
                </button>
              </div>
            )}
        </Modal>
      )}

      <TabBar />
    </div>
  );
}

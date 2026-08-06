import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { Minus, Plus, X, Search as SearchIcon, AlertTriangle, Target, ChevronRight } from 'lucide-react';
import { api } from '../lib/api';
import TabBar from '../components/TabBar';
import SwipeToDelete from '../components/SwipeToDelete';
import { useUndo } from '../components/UndoToast';
import PageHeader from '../components/PageHeader';
import { useI18n } from '../i18n/I18nContext';
import { translateCategoryName } from '../lib/categoryNames';
import { IconTile, CategoryGlyph, resolveTone } from '../lib/icons';

type StockItem = {
  id: string;
  name: string;
  quantity: number;
  /** Household's "full" level for this item; null when unset. */
  target_quantity: number | null;
  /** Restock threshold; null disables the auto-replenish rule. */
  min_quantity: number | null;
  auto_replenish: boolean;
  unit: string | null;
  category_id: string | null;
  category_name: string | null;
  category_emoji: string | null;
};

const LOW_THRESHOLD = 1;

export default function Stock() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { t } = useI18n();
  const { deleteWithUndo, isPendingDelete } = useUndo();
  const [search, setSearch] = useState('');
  const [view, setView] = useState<'grid' | 'list' | 'category'>('grid');
  const [showAdd, setShowAdd] = useState(false);
  const [addTab, setAddTab] = useState<'existing' | 'new'>('existing');
  const [existingSearch, setExistingSearch] = useState('');
  const [newName, setNewName] = useState('');
  const [newQty, setNewQty] = useState('1');
  const [newUnit, setNewUnit] = useState('');
  const [newCategoryId, setNewCategoryId] = useState<string | null>(null);
  const [editingQty, setEditingQty] = useState<string | null>(null);
  const [editQtyVal, setEditQtyVal] = useState('');
  const [targetFor, setTargetFor] = useState<StockItem | null>(null);
  const [targetVal, setTargetVal] = useState('');
  const [minVal, setMinVal] = useState('');
  const [autoOn, setAutoOn] = useState(false);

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
    mutationFn: ({ id, target_quantity, min_quantity, auto_replenish }: { id: string; target_quantity: number | null; min_quantity: number | null; auto_replenish: boolean }) =>
      api.updateStock(id, { target_quantity, min_quantity, auto_replenish }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['stock'] }); setTargetFor(null); },
  });

  function openTargetEditor(item: StockItem) {
    setTargetFor(item);
    setTargetVal(item.target_quantity !== null ? String(item.target_quantity) : '');
    setMinVal(item.min_quantity !== null ? String(item.min_quantity) : '');
    setAutoOn(item.auto_replenish);
  }

  function commitTarget() {
    if (!targetFor) return;
    const val = targetVal.trim() === '' ? null : Math.max(0, Number(targetVal) || 0);
    const min = minVal.trim() === '' ? null : Math.max(0, Number(minVal) || 0);
    targetMutation.mutate({ id: targetFor.id, target_quantity: val, min_quantity: min, auto_replenish: autoOn });
  }

  const addMutation = useMutation({
    mutationFn: () => api.addStock({
      name: newName.trim(),
      quantity: Math.max(1, Number(newQty) || 1),
      unit: newUnit || undefined,
      category_id: newCategoryId || undefined,
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['stock'] });
      setShowAdd(false); setNewName(''); setNewQty('1'); setNewUnit(''); setNewCategoryId(null);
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

  function commitQtyEdit(item: StockItem) {
    const val = Math.max(0, Number(editQtyVal) || 0);
    if (val !== item.quantity) updateMutation.mutate({ id: item.id, quantity: val });
    setEditingQty(null);
  }

  // Rows inside their undo window drop out here rather than at each render
  // site, so the grid, the list, the category groups, the header count and the
  // low-stock banner all agree about what is on the shelf.
  const visible = stockItems.filter((s) => !isPendingDelete(s.id));
  const filtered = search
    ? visible.filter((s) => s.name.toLowerCase().includes(search.toLowerCase()))
    : visible;

  // Fill level against the household's target for that item. Items without a
  // target have no meaningful "full" level, so the bar degrades to a plain
  // low/ok indicator rather than inventing a denominator.
  const fillPct = (s: StockItem) => {
    if (s.target_quantity && s.target_quantity > 0) {
      return Math.min(100, Math.max(4, Math.round((s.quantity / s.target_quantity) * 100)));
    }
    return s.quantity <= LOW_THRESHOLD ? 12 : 100;
  };
  const hasTarget = (s: StockItem) => !!s.target_quantity && s.target_quantity > 0;

  const lowItems = filtered.filter((s) => s.quantity <= LOW_THRESHOLD);
  const wellItems = filtered.filter((s) => s.quantity > LOW_THRESHOLD);

  const autoItems = visible.filter((s) => s.auto_replenish);
  // Auto-enabled items currently at or below their minimum — the rule has
  // already put them on the replenish list, so the banner reports a result.
  const autoAddedItems = visible.filter((s) => s.auto_replenish && s.min_quantity !== null && s.quantity <= s.min_quantity);

  const grouped: Record<string, { category: { id: string; name: string; emoji: string }; items: StockItem[] }> = {};
  for (const item of filtered) {
    const catKey = item.category_id ?? 'uncategorized';
    if (!grouped[catKey]) {
      grouped[catKey] = {
        category: { id: catKey, name: item.category_name ?? t('stock.other'), emoji: item.category_emoji ?? '🛒' },
        items: [],
      };
    }
    grouped[catKey].items.push(item);
  }

  function StockCell({ item, low }: { item: StockItem; low: boolean }) {
    return (
      <div className={`scell ${low ? 'low' : ''}`} onClick={() => { setEditingQty(item.id); setEditQtyVal(String(item.quantity)); }}>
        {/* The "running low" dot comes from .scell.low::after — don't add one. */}
        <IconTile emoji={item.category_emoji} name={item.category_name} size={36} />
        <div className="nm">{item.name}</div>
        {editingQty === item.id ? (
          <input
            type="number"
            value={editQtyVal}
            onChange={(e) => setEditQtyVal(e.target.value)}
            onBlur={() => commitQtyEdit(item)}
            onKeyDown={(e) => { if (e.key === 'Enter') commitQtyEdit(item); }}
            className="qty bg-[var(--color-fill)] rounded-md px-1 outline-none"
            style={{ width: '4rem' }}
            autoFocus
            onClick={(e) => e.stopPropagation()}
          />
        ) : (
          <div className="qty">{item.quantity}<small>{item.unit || 'pcs'}</small></div>
        )}
        {/* Fill against target_quantity when the household has set one. Tap
            the bar to set or change the target for this item. */}
        <div className="pbar mt-1 cursor-pointer" role="button" aria-label={t('stock.setTarget')}
          title={hasTarget(item) ? `${item.quantity} / ${item.target_quantity} ${item.unit ?? ''}` : t('stock.setTarget')}
          onClick={(e) => { e.stopPropagation(); openTargetEditor(item); }}>
          <i className={low ? 'is-low' : ''} style={{ width: `${fillPct(item)}%` }} />
        </div>
      </div>
    );
  }

  function StockRow({ item }: { item: StockItem }) {
    return (
      <SwipeToDelete onDelete={() => deleteWithUndo({ id: item.id, message: t('undo.stockDeleted', { name: item.name }), onCommit: () => deleteMutation.mutate(item.id) })}>
        <div className="row">
          <IconTile emoji={item.category_emoji} name={item.category_name} size={40} />
          <div className="nm"><div className="t">{item.name}</div></div>
          <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
            <button onClick={() => updateMutation.mutate({ id: item.id, quantity: Math.max(0, item.quantity - 1) })}
              className="w-6 h-6 rounded-full flex items-center justify-center text-[var(--color-label-2)] hover:bg-[var(--color-fill)]">
              <Minus size={11} strokeWidth={2.2} />
            </button>
            {editingQty === item.id ? (
              <input
                type="number" value={editQtyVal}
                onChange={(e) => setEditQtyVal(e.target.value)}
                onBlur={() => commitQtyEdit(item)}
                onKeyDown={(e) => { if (e.key === 'Enter') commitQtyEdit(item); }}
                className="w-10 text-center text-[14px] font-medium text-forest-500 bg-[var(--color-fill)] rounded-md py-0.5 outline-none"
                autoFocus
              />
            ) : (
              <button onClick={() => { setEditingQty(item.id); setEditQtyVal(String(item.quantity)); }}
                className="min-w-[1.5rem] text-center text-[14px] font-medium text-[var(--color-label)] py-0.5"
                style={{ fontFeatureSettings: '"tnum"' }}>
                {item.quantity}
              </button>
            )}
            <button onClick={() => updateMutation.mutate({ id: item.id, quantity: item.quantity + 1 })}
              className="w-6 h-6 rounded-full flex items-center justify-center text-forest-500 hover:bg-[var(--color-tint-soft)]">
              <Plus size={11} strokeWidth={2.2} />
            </button>
            <span className="text-[12px] text-[var(--color-label-2)] ml-1 min-w-[2rem]">{item.unit || 'pcs'}</span>
            <button onClick={() => openTargetEditor(item)} aria-label={t('stock.setTarget')}
              title={hasTarget(item) ? `${item.quantity} / ${item.target_quantity} ${item.unit ?? ''}` : t('stock.setTarget')}
              className={`w-6 h-6 rounded-full flex items-center justify-center hover:bg-[var(--color-tint-soft)] ${hasTarget(item) ? 'text-forest-500' : 'text-[var(--color-label-3)]'}`}>
              <Target size={11} strokeWidth={2.2} />
            </button>
          </div>
        </div>
      </SwipeToDelete>
    );
  }

  return (
    <div className="has-tab-bar flex flex-col h-lvh bg-warm-50 relative">
      <PageHeader
        title={t('stock.title')}
        sub={
          <>
            {t(stockItems.length === 1 ? 'stock.itemCount' : 'stock.itemsCount', { count: String(stockItems.length) })}
            {lowItems.length > 0 ? ` · ${t('stock.runningLowSummary', { count: String(lowItems.length) })}` : ''}
            {autoItems.length > 0 ? ` · ${t('stock.autoCount', { count: String(autoItems.length) })}` : ''}
          </>
        }
        actions={
          <button onClick={() => setShowAdd(true)} className="hbtn">
            <Plus size={15} strokeWidth={2} />
          </button>
        }
      />

      <div className="px-6">
        {/* Auto-added banner — a result, not a warning, hence the forest tint */}
        {autoAddedItems.length > 0 ? (
          <div className="lowbar ok mb-3">
            <span className="lowbar-ic"><Target size={18} strokeWidth={2} /></span>
            <div className="min-w-0 flex-1">
              <p className="lowbar-t">{t('stock.autoAddedTitle', { count: String(autoAddedItems.length) })}</p>
              <p className="lowbar-s">{autoAddedItems.slice(0, 4).map((i) => i.name).join(' · ')}{replenishList ? ` → ${replenishList.name}` : ''}</p>
            </div>
            <button className="lowbar-btn" onClick={() => replenishList ? navigate(`/lists/${replenishList.id}`) : navigate('/family')}>{t('stock.autoAddedAction')}</button>
          </div>
        ) : lowItems.length > 0 && (
          <div className="lowbar mb-3">
            <span className="lowbar-ic"><AlertTriangle size={18} strokeWidth={2} /></span>
            <div className="min-w-0 flex-1">
              <p className="lowbar-t">{t('stock.runningLowSummary', { count: String(lowItems.length) })}</p>
              <p className="lowbar-s">{lowItems.slice(0, 4).map((i) => i.name).join(' · ')}</p>
            </div>
            <button className="lowbar-btn" onClick={() => navigate('/search')}>{t('stock.addAll')}</button>
          </div>
        )}

        <div className="search-pill mb-3">
          <SearchIcon size={16} className="text-[var(--color-label-3)]" strokeWidth={1.8} />
          <input type="text" placeholder={t('stock.searchPlaceholder')} value={search}
            onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="seg mb-2">
          <button className={view === 'grid' ? 'on' : ''} onClick={() => setView('grid')}>{t('stock.viewGrid')}</button>
          <button className={view === 'list' ? 'on' : ''} onClick={() => setView('list')}>{t('stock.viewList')}</button>
          <button className={view === 'category' ? 'on' : ''} onClick={() => setView('category')}>{t('stock.viewByCategory')}</button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-6 pt-1 pb-32 scroll-container">
        {isLoading && <div className="text-center text-muted py-8 text-sm">{t('common.loading')}</div>}

        {/* Grid view */}
        {view === 'grid' && (
          <>
            {lowItems.length > 0 && (
              <>
                <p className="sh">{t('stock.runningLow')}</p>
                <div className="sgrid mb-2">
                  {lowItems.map((item) => <StockCell key={item.id} item={item} low />)}
                </div>
              </>
            )}
            {wellItems.length > 0 && (
              <>
                <p className="sh">{t('stock.wellStocked')}</p>
                <div className="sgrid">
                  {wellItems.map((item) => <StockCell key={item.id} item={item} low={false} />)}
                </div>
              </>
            )}
          </>
        )}

        {/* List view */}
        {view === 'list' && filtered.length > 0 && (
          <>
            {lowItems.length > 0 && (
              <>
                <p className="sh">{t('stock.runningLow')}</p>
                <div className="grp mb-3">
                  {lowItems.map((item) => <StockRow key={item.id} item={item} />)}
                </div>
              </>
            )}
            {wellItems.length > 0 && (
              <>
                <p className="sh">{t('stock.wellStocked')}</p>
                <div className="grp">
                  {wellItems.map((item) => <StockRow key={item.id} item={item} />)}
                </div>
              </>
            )}
          </>
        )}

        {/* Category view */}
        {view === 'category' && Object.values(grouped).map((group) => (
          <div key={group.category.id}>
            <p className="sh flex items-center gap-1.5">
              <CategoryGlyph emoji={group.category.emoji} name={group.category.name} size={13} />
              {translateCategoryName(group.category.name, t)}
            </p>
            <div className="grp">
              {group.items.map((item) => <StockRow key={item.id} item={item} />)}
            </div>
          </div>
        ))}

        {!isLoading && filtered.length === 0 && !showAdd && (
          <div className="text-center py-12">
            <p className="text-muted text-sm">{t('stock.empty')}</p>
            <p className="text-[var(--color-label-3)] text-xs mt-1 mb-4">{t('stock.emptyHint')}</p>
            <button onClick={() => setShowAdd(true)} className="cta max-w-[16rem] mx-auto">
              {t('stock.addManual')}
            </button>
          </div>
        )}
      </div>

      <button onClick={() => setShowAdd(true)} className="fab absolute right-4"
        style={{ bottom: 'calc(74px + env(safe-area-inset-bottom) + 12px)' }}>
        <Plus size={20} strokeWidth={2.2} />
      </button>

      {/* Target quantity editor — the "full" level the fill bar measures against */}
      {targetFor && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 modal-backdrop"
          onClick={() => setTargetFor(null)}>
          <div className="bg-white rounded-t-3xl p-5 w-full max-w-lg modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-semibold text-forest-500">
                {t('stock.targetTitle', { name: targetFor.name })}
              </h3>
              <button onClick={() => setTargetFor(null)} aria-label={t('common.cancel')}>
                <X size={20} className="text-muted" />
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
            {/* Auto rule and its destination are separate cards in the mockup. */}
            <div className="grp mb-3">
              <div className="row">
                <div className="nm"><div className="t">{t('stock.autoAdd')}</div></div>
                <button role="switch" aria-checked={autoOn} aria-label={t('stock.autoAdd')}
                  className={`toggle-track ${autoOn ? 'active' : ''}`} onClick={() => setAutoOn(!autoOn)}>
                  <span className="toggle-knob" />
                </button>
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
              <button onClick={() => { setTargetVal(''); setMinVal(''); setAutoOn(false); targetMutation.mutate({ id: targetFor.id, target_quantity: null, min_quantity: null, auto_replenish: false }); }}
                disabled={targetMutation.isPending}
                className="flex-1 p-3 rounded-xl bg-transparent border-1.5 border-forest-500 text-forest-500 text-[13px] font-bold disabled:opacity-50">
                {t('stock.noTarget')}
              </button>
              <button onClick={commitTarget} disabled={targetMutation.isPending} className="cta flex-1">
                {t('common.save')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add stock modal */}
      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 modal-backdrop"
          onClick={() => { setShowAdd(false); setExistingSearch(''); setAddTab('existing'); }}>
          <div className="bg-white rounded-t-3xl p-5 w-full max-w-lg max-h-[80vh] flex flex-col modal-sheet"
            onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-semibold text-forest-500">{t('stock.addTitle')}</h3>
              <button onClick={() => { setShowAdd(false); setExistingSearch(''); setAddTab('existing'); }}>
                <X size={20} className="text-muted" />
              </button>
            </div>

            <div className="seg mb-3">
              <button className={addTab === 'existing' ? 'on' : ''} onClick={() => setAddTab('existing')}>{t('stock.tabExisting')}</button>
              <button className={addTab === 'new' ? 'on' : ''} onClick={() => setAddTab('new')}>{t('stock.tabNew')}</button>
            </div>

            {addTab === 'existing' ? (
              <div className="flex-1 overflow-y-auto min-h-0">
                <div className="search-pill mb-2">
                  <SearchIcon size={14} className="text-[var(--color-label-2)]" strokeWidth={1.8} />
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
                      <div key={item.name} className="row" onClick={() => addExistingMutation.mutate({ name: item.name, category_id: item.category_id ?? undefined })}>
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
              <div className="space-y-3">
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
          </div>
        </div>
      )}

      <TabBar />
    </div>
  );
}

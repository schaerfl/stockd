import { useState } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Barcode, Plus, Xmark, Magnifier, Check, ForkKnife } from '../lib/ui-icons';
import { api } from '../lib/api';
import { IconTile, CategoryGlyph } from '../lib/icons';
import { useI18n } from '../i18n/I18nContext';
import { translateCategoryName } from '../lib/categoryNames';
import { fuzzyFilter, fuzzyScore } from '../../shared/fuzzy';
import { UNITS, CATEGORY_EMOJIS } from '../lib/constants';
import { pressable } from '../lib/a11y';
import PageHeader from '../components/PageHeader';
import Stepper from '../components/Stepper';
import Modal from '../components/Modal';
import ScanSheet from '../components/ScanSheet';
import { useCurrency } from '../hooks/useCurrency';

export default function AddItem() {
  const { id: listId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { t } = useI18n();
  const { currency } = useCurrency();

  const [searchParams] = useSearchParams();
  const [query, setQuery] = useState('');
  const [scanning, setScanning] = useState(false);
  // ?new=1 opens straight on the form: an empty list has no catalogue to pick
  // from, so its "add the first item" button skips that step.
  const [mode, setMode] = useState<'pick' | 'new'>(searchParams.get('new') ? 'new' : 'pick');

  // New item form state
  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState<string>('1');
  const [unit, setUnit] = useState('pcs');
  const [categoryId, setCategoryId] = useState<string | undefined>();
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState('');
  const [categoryPrefilled, setCategoryPrefilled] = useState(false);

  const [storeId, setStoreId] = useState<string | undefined>();
  const [price, setPrice] = useState(0);

  // Custom category form
  const [showNewCat, setShowNewCat] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatEmoji, setNewCatEmoji] = useState('🥬');
  const [catError, setCatError] = useState('');

  // Quick-add state (for existing items)
  const [quickAddItem, setQuickAddItem] = useState<{ name: string; category_id?: string } | null>(null);
  const [quickQty, setQuickQty] = useState(1);
  const [quickUnit, setQuickUnit] = useState('pcs');

  const { data: categories = [] } = useQuery({ queryKey: ['categories'], queryFn: api.getCategories });
  const { data: stores = [] } = useQuery({ queryKey: ['stores'], queryFn: api.getStores });
  const { data: lists = [] } = useQuery({ queryKey: ['lists'], queryFn: api.getLists });
  const listName = lists.find((l) => l.id === listId)?.name;
  const { data: stockItems = [] } = useQuery({ queryKey: ['stock'], queryFn: api.getStock });
  const stockByName = new Map(stockItems.map((s) => [s.name.toLowerCase().trim(), s]));

  // Get current list items so we can mark which ones are already on this list
  const { data: currentGroups = [] } = useQuery({
    queryKey: ['items', listId],
    queryFn: () => api.getItems(listId!),
    enabled: !!listId,
  });
  const currentItemNames = new Set(
    currentGroups.flatMap((g) => g.items.map((i) => i.name.toLowerCase().trim()))
  );

  // Fetch all known household items (history + active)
  const { data: allItems = [] } = useQuery({
    queryKey: ['searchItems', ''],
    queryFn: () => api.searchItems({}),
  });

  // Filter items based on search query
  const filteredItems = fuzzyFilter(allItems, query, (item) => item.name);

  // Category prefill only fires on a confident catalog match (>= 0.7); a
  // loose subsequence hit would guess wrong often enough to be a nuisance.
  function bestMatch(name: string) {
    const trimmed = name.trim();
    if (!trimmed) return undefined;
    const [top] = fuzzyFilter(allItems, trimmed, (i) => i.name);
    return top && fuzzyScore(trimmed, top.name) >= 0.7 ? top : undefined;
  }

  const addMutation = useMutation({
    mutationFn: (data: { name: string; quantity: number; unit: string; category_id?: string; note?: string; store_id?: string; price?: number }) =>
      api.addItem(listId!, data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['items', listId] });
      qc.invalidateQueries({ queryKey: ['lists'] });
      qc.invalidateQueries({ queryKey: ['searchItems'] });
      // Stay on page for more additions, reset state
      setQuickAddItem(null);
      setQuickQty(1);
      setQuickUnit('pcs');
    },
  });

  const createCatMutation = useMutation({
    mutationFn: () => api.createCategory({ name: newCatName, emoji: newCatEmoji }),
    onSuccess: (cat) => {
      qc.invalidateQueries({ queryKey: ['categories'] });
      setCategoryId(cat.id);
      setShowNewCat(false);
      setNewCatName('');
      setNewCatEmoji('🥬');
      setCatError('');
    },
    onError: (err: any) => {
      setCatError(err?.error || err?.message || t('errors.createCategory'));
    },
  });

  function handleQuickAdd(item: typeof allItems[0]) {
    const alreadyOnList = currentItemNames.has(item.name.toLowerCase().trim());
    if (alreadyOnList) return;
    setQuickAddItem({ name: item.name, category_id: item.category_id ?? undefined });
    setQuickQty(1);
    setQuickUnit('pcs');
  }

  function confirmQuickAdd() {
    if (!quickAddItem) return;
    addMutation.mutate({
      name: quickAddItem.name,
      quantity: quickQty,
      unit: quickUnit,
      category_id: quickAddItem.category_id,
    });
  }

  function switchToNew() {
    setMode('new');
    if (query) {
      setName(query);
      const match = bestMatch(query);
      // Never override a category the user already picked.
      if (match?.category_id && categoryId === undefined) {
        setCategoryId(match.category_id);
        setCategoryPrefilled(true);
      }
    }
  }

  function handleNewAdd() {
    setFormError('');
    if (!name.trim()) {
      setFormError(t('addItem.errorName'));
      return;
    }
    const qtyNum = Number(quantity);
    if (!quantity.trim() || !Number.isFinite(qtyNum) || qtyNum < 1) {
      setFormError(t('addItem.errorQty'));
      return;
    }
    // Filling in the whole form is a one-item errand, so it ends on the list
    // with the new item visible. Quick-add from the catalogue above stays put
    // instead — that flow is for adding several in a row.
    addMutation.mutate({
      name: name.trim(),
      quantity: qtyNum,
      unit,
      category_id: categoryId,
      note: note || undefined,
      store_id: storeId,
      price: price || undefined,
    }, {
      onSuccess: () => navigate(`/lists/${listId}`, { replace: true }),
    });
  }

  const currencySymbol = new Intl.NumberFormat(undefined, { style: 'currency', currency })
    .formatToParts(0).find((p) => p.type === 'currency')?.value ?? currency;

  return (
    <div className="flex flex-col h-lvh bg-warm-50">
      <PageHeader
        title={mode === 'pick' ? t('addItem.title') : t('addItem.tabNew')}
        tag={listName}
        back={{ label: t('listDetail.back'), onClick: () => navigate(`/lists/${listId}`) }}
        actions={
          mode === 'pick' ? (
            <button onClick={() => navigate(`/lists/${listId}`)}
              className="h-11 px-3 text-[15px] font-bold text-[var(--color-tint)]">
              {t('addItem.done')}
            </button>
          ) : (
            <button onClick={() => setMode('pick')}
              className="h-11 px-3 text-[15px] font-bold text-[var(--color-tint)]">
              {t('addItem.cancel')}
            </button>
          )
        }
      />

      {/* Mode switch */}
      <div className="px-4 pt-2 flex flex-wrap gap-1.5 shrink-0">
        <button className={`chip ${mode === 'pick' ? 'on' : ''}`} onClick={() => setMode('pick')}>
          {t('addItem.tabExisting')}
        </button>
        <button className={`chip ${mode === 'new' ? 'on' : ''}`} onClick={switchToNew}>
          {t('addItem.tabNew')}
        </button>
        <button className="chip" onClick={() => navigate(`/recipe?list=${listId}`)}>
          <ForkKnife size={15} />
          <span>{t('recipe.chip')}</span>
        </button>
        <button className="chip" onClick={() => setScanning(true)}>
          <Barcode size={16} />
          <span>{t('scan.chip')}</span>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-4 pt-3 pb-6 scroll-container flex flex-col gap-3">
        {mode === 'pick' ? (
          <>
            <div className="search-pill">
              <Magnifier size={17} className="text-[var(--color-label-2)]" />
              <input type="text" placeholder={t('addItem.searchPlaceholder')} value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
              {query && <button onClick={() => setQuery('')} aria-label={t('common.clearSearch')}><Xmark size={14} className="text-muted" /></button>}
            </div>

            {/* Items list */}
            {filteredItems.length > 0 ? (
              <>
                <p className="sh">{query ? t('addItem.results') : t('addItem.allItems')}</p>
                <div className="grp">
                  {filteredItems.map((item) => {
                    const onList = currentItemNames.has(item.name.toLowerCase().trim());
                    const inStock = stockByName.get(item.name.toLowerCase().trim());
                    return (
                      <div key={item.name}
                        {...pressable(() => { if (!onList) handleQuickAdd(item); })}
                        className={`row ${onList ? 'opacity-60' : ''}`}>
                        <IconTile emoji={item.category_emoji} name={item.category_name} size={32} />
                        <div className="nm">
                          <div className="t">{item.name}</div>
                          <div className="s">
                            {item.category_name ? translateCategoryName(item.category_name, t) : ''}
                            {inStock && inStock.quantity > 0 ? ` · ${inStock.quantity} ${inStock.unit || 'pcs'} ${t('addItem.atHome')}` : ''}
                          </div>
                        </div>
                        {/* Pill affordances: filled once on the list, an
                            outlined "+" while it can still be added. */}
                        {onList ? (
                          <span className="add-pill on"><Check size={13} /></span>
                        ) : (
                          <span className="add-pill"><Plus size={15} /></span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            ) : query ? (
              <div className="text-center py-8">
                <p className="text-muted text-sm mb-3">{t('addItem.noResults', { query })}</p>
                <button onClick={switchToNew} className="cta max-w-[16rem] mx-auto">
                  {t('addItem.createAsNew', { query })}
                </button>
              </div>
            ) : (
              <div className="text-center py-8">
                <p className="text-muted text-sm mb-3">{t('addItem.noItems')}</p>
                <button onClick={switchToNew} className="cta max-w-[16rem] mx-auto">
                  {t('addItem.createNewItem')}
                </button>
              </div>
            )}
          </>
        ) : (
          /* New item form */
          <>
            {formError && (
              <div className="text-red-600 text-sm bg-red-50 p-3 rounded-xl">{formError}</div>
            )}

            <div>
              <label className="lbl" htmlFor="new-item-name">{t('addItem.itemName')}</label>
              <input id="new-item-name" type="text" className="input" value={name}
                onChange={(e) => { setName(e.target.value); if (!e.target.value) setCategoryPrefilled(false); }} autoFocus
                onBlur={() => {
                  if (categoryId === undefined && name.trim()) {
                    const match = bestMatch(name);
                    if (match?.category_id) {
                      setCategoryId(match.category_id);
                      setCategoryPrefilled(true);
                    }
                  }
                }} />
            </div>

            <div className="flex items-center gap-3 bg-[var(--color-warm-100)] border border-[var(--color-separator)] rounded-[22px] pl-4 pr-2 min-h-[56px]">
              <span className="flex-1 text-[16px] font-semibold">{t('addItem.qty')}</span>
              <Stepper
                value={quantity}
                onDec={() => setQuantity(String(Math.max(1, (Number(quantity) || 1) - 1)))}
                onInc={() => setQuantity(String((Number(quantity) || 0) + 1))}
                decLabel={t('common.decrease')}
                incLabel={t('common.increase')}
              />
            </div>

            <div>
              <span className="lbl">{t('addItem.unit')}</span>
              <div className="flex flex-wrap gap-1.5">
                {UNITS.map((u) => (
                  <button key={u} onClick={() => setUnit(u)}
                    className={`chip ${unit === u ? 'on' : ''}`}>
                    {u}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="flex items-baseline justify-between">
                <span className="lbl">{t('addItem.category')}</span>
                {categoryPrefilled && (
                  <span className="text-[12px] text-[var(--color-label-2)]">{t('addItem.fromLastPurchase')}</span>
                )}
              </div>
              <div className="flex gap-1.5 flex-wrap">
                {categories.map((c) => (
                  <button key={c.id} onClick={() => { setCategoryId(categoryId === c.id ? undefined : c.id); setCategoryPrefilled(false); }}
                    className={`chip ${categoryId === c.id ? 'on' : ''}`}>
                    <CategoryGlyph emoji={c.emoji} name={c.name} size={15} />
                    <span>{translateCategoryName(c.name, t)}</span>
                  </button>
                ))}
                <button onClick={() => setShowNewCat(true)} className="chip"
                  style={{ background: 'transparent', border: '1px dashed var(--color-label-3)', color: 'var(--color-label-2)' }}>
                  <Plus size={13} /> {t('addItem.newCategory')}
                </button>
              </div>
            </div>

            <p className="sh">{t('addItem.details')}</p>
            <div className="grp">
              <div className="field">
                <label>{t('addItem.store')}</label>
                <select value={storeId ?? ''} onChange={(e) => setStoreId(e.target.value || undefined)}>
                  <option value="">{t('addItem.noStore')}</option>
                  {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>
              <div className="h-px bg-[var(--color-separator)] mx-4" />
              <div className="field">
                <label>{t('addItem.price')}</label>
                <div className="flex items-center gap-2">
                  <input type="number" value={price || ''} onChange={(e) => setPrice(Number(e.target.value))} min={0} step={0.01} placeholder="0.00" />
                  <span className="text-[15px] font-semibold text-[var(--color-label-2)] shrink-0">{currencySymbol}</span>
                </div>
              </div>
              <div className="h-px bg-[var(--color-separator)] mx-4" />
              <div className="field">
                <label>{t('addItem.note')}</label>
                <input type="text" value={note} onChange={(e) => setNote(e.target.value)}
                  placeholder={t('addItem.notePlaceholder')} />
              </div>
            </div>
          </>
        )}
      </div>

      {/* Primary action pinned at the bottom (new mode only) */}
      {mode === 'new' && (
        <div className="shrink-0 px-4 pt-2" style={{ paddingBottom: 'max(16px, env(safe-area-inset-bottom))' }}>
          <button onClick={handleNewAdd} disabled={!name.trim() || addMutation.isPending}
            className="cta flex items-center justify-center gap-2">
            <Plus size={18} />
            {addMutation.isPending ? t('addItem.adding') : t('addItem.addToListButton')}
          </button>
        </div>
      )}

      {scanning && <ScanSheet listId={listId} onClose={() => setScanning(false)} />}

      {/* Quick add: quantity + unit for an existing item */}
      {quickAddItem && (
        <Modal align="end" onClose={() => setQuickAddItem(null)}
          className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet"
          style={{ paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))' }}>
            <div className="sheet-grabber" />
            <h3 className="text-lg font-semibold text-forest-500 mb-3">{t('addItem.addNamed', { name: quickAddItem.name })}</h3>
            <div className="grp mb-3">
              <div className="flex">
                <div className="field flex-1">
                  <label>{t('addItem.qty')}</label>
                  <input type="number" value={quickQty} onChange={(e) => setQuickQty(Math.max(1, Number(e.target.value)))} min={1} />
                </div>
                <div className="w-px bg-[var(--color-separator)] my-3" />
                <div className="field flex-1">
                  <label>{t('addItem.unit')}</label>
                  <select value={quickUnit} onChange={(e) => setQuickUnit(e.target.value)}>
                    {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                  </select>
                </div>
              </div>
            </div>
            <div className="flex gap-2">
              <button onClick={() => setQuickAddItem(null)} className="gbtn flex-1">
                {t('addItem.cancel')}
              </button>
              <button onClick={confirmQuickAdd} disabled={addMutation.isPending} className="cta flex-1">
                {addMutation.isPending ? t('addItem.adding') : t('addItem.addToList')}
              </button>
            </div>
        </Modal>
      )}

      {/* New category sheet */}
      {showNewCat && (
        <Modal align="end" onClose={() => setShowNewCat(false)}
          className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet"
          style={{ paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))' }}>
            <div className="sheet-grabber" />
            <h3 className="text-lg font-semibold text-forest-500 mb-3">{t('addItem.newCategoryForm')}</h3>
            <label className="lbl">{t('addItem.categoryName')}</label>
            <input type="text" className="input mb-3" value={newCatName} onChange={(e) => setNewCatName(e.target.value)} />
            <div className="flex gap-1.5 flex-wrap mb-3">
              {CATEGORY_EMOJIS.map((e) => (
                <button key={e} onClick={() => setNewCatEmoji(e)}
                  className={`w-9 h-9 rounded-lg text-base flex items-center justify-center transition-all
                    ${newCatEmoji === e ? 'bg-[var(--color-brand)] text-white' : 'bg-[var(--color-fill)]'}`}>
                  {e}
                </button>
              ))}
            </div>
            {catError && <div className="text-red-500 text-xs mb-2">{catError}</div>}
            <button onClick={() => createCatMutation.mutate()}
              disabled={!newCatName || createCatMutation.isPending} className="cta">
              {createCatMutation.isPending ? t('addItem.creating') : t('addItem.createCategory')}
            </button>
        </Modal>
      )}
    </div>
  );
}

import { useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, X, Search, Check } from 'lucide-react';
import { api } from '../lib/api';
import { IconTile, CategoryGlyph } from '../lib/icons';
import { useI18n } from '../i18n/I18nContext';
import { translateCategoryName } from '../lib/categoryNames';
import { fuzzyFilter, fuzzyScore } from '../../shared/fuzzy';

const CATEGORY_EMOJIS = [
  '🥦', '🍎', '🍖', '🧈', '🥐', '🧊',
  '🧃', '🍪', '🧴', '🧹', '🛒', '💊',
  '🐾', '🍫', '🍺', '🥩', '🐟', '🥛',
  '🍳', '🌮', '🍣', '👶', '🧀', '🥫',
];
const UNITS = ['pcs', 'g', 'kg', 'ml', 'L', 'pack', 'bottle', 'can', 'box'];

export default function AddItem() {
  const { id: listId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { t } = useI18n();

  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<'pick' | 'new'>('pick');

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
      setCatError(err?.error || err?.message || 'Failed to create category');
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
    addMutation.mutate({
      name: name.trim(),
      quantity: qtyNum,
      unit,
      category_id: categoryId,
      note: note || undefined,
      store_id: storeId,
      price: price || undefined,
    });
    // Reset for next item
    setName('');
    setQuantity('1');
    setUnit('pcs');
    setCategoryId(undefined);
    setCategoryPrefilled(false);
    setNote('');
    setStoreId(undefined);
    setPrice(0);
  }

  function prefillFromExisting(item: typeof allItems[0]) {
    setName(item.name);
    setCategoryId(item.category_id ?? undefined);
    setMode('new');
  }

  return (
    <div className="flex flex-col h-lvh bg-warm-50">
      <div className="px-3.5" style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}>
        <div className="flex items-center justify-between min-h-[38px]">
          <button onClick={() => navigate(`/lists/${listId}`)} className="text-forest-500 text-[15px]">{t('addItem.done')}</button>
          <span className="text-[15px] font-semibold">{t('addItem.title')}</span>
          <div className="w-12" />
        </div>
      </div>

      <div className="px-3.5 pt-2 pb-2">
        <div className="seg">
          <button className={mode === 'pick' ? 'on' : ''} onClick={() => setMode('pick')}>{t('addItem.tabExisting')}</button>
          <button className={mode === 'new' ? 'on' : ''} onClick={() => setMode('new')}>{t('addItem.tabNew')}</button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-3.5 pt-1 pb-6">
        {mode === 'pick' ? (
          <>
            <div className="search-pill mt-3 mb-3">
              <Search size={14} className="text-[var(--color-label-2)]" strokeWidth={1.8} />
              <input type="text" placeholder={t('addItem.searchPlaceholder')} value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
              {query && <button onClick={() => setQuery('')}><X size={14} className="text-muted" /></button>}
            </div>

            {/* Quick add confirmation */}
            {quickAddItem && (
              <div className="grp mb-3">
                <div className="px-4 pt-3 pb-1 text-[13px] font-medium">{t('addItem.addNamed', { name: quickAddItem.name })}</div>
                <div className="flex">
                  <div className="field flex-1">
                    <label>{t('addItem.qty')}</label>
                    <input type="number" value={quickQty} onChange={(e) => setQuickQty(Math.max(1, Number(e.target.value)))} min={1} />
                  </div>
                  <div className="w-px bg-[var(--color-separator)] my-3" />
                  <div className="field flex-1">
                    <label>{t('addItem.unit')}</label>
                    <select value={quickUnit} onChange={(e) => setQuickUnit(e.target.value)}
                      className="bg-transparent border-none outline-none text-[15px] pt-0.5 font-sans">
                      {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                    </select>
                  </div>
                </div>
                <div className="flex gap-2 px-3 pb-3 pt-1">
                  <button onClick={confirmQuickAdd} disabled={addMutation.isPending} className="cta flex-1">
                    {addMutation.isPending ? t('addItem.adding') : t('addItem.addToList')}
                  </button>
                  <button onClick={() => setQuickAddItem(null)} className="gbtn flex-1">
                    {t('addItem.cancel')}
                  </button>
                </div>
              </div>
            )}

            {/* Items list */}
            {filteredItems.length > 0 ? (
              <>
                <p className="sh">{query ? t('addItem.results') : t('addItem.allItems')} · {filteredItems.length}</p>
                <div className="grp">
                  {filteredItems.map((item) => {
                    const onList = currentItemNames.has(item.name.toLowerCase().trim());
                    const inStock = stockByName.get(item.name.toLowerCase().trim());
                    return (
                      <div key={item.name}
                        onClick={() => !onList && handleQuickAdd(item)}
                        className={`row ${onList ? 'opacity-60' : ''}`}>
                        <IconTile emoji={item.category_emoji} name={item.category_name} size={40} />
                        <div className="nm">
                          <div className="t">{item.name}</div>
                          {item.category_name && <div className="s">{translateCategoryName(item.category_name, t)}{inStock && inStock.quantity > 0 ? ` · ${t('stock.inStock', { qty: String(inStock.quantity) })}${inStock.unit ? ` ${inStock.unit}` : ''}` : ''}</div>}
                        </div>
                        {/* Pill affordances: filled once on the list, an
                            outlined "+" while it can still be added. */}
                        {onList ? (
                          <span className="add-pill on">
                            <Check size={13} strokeWidth={2.6} /> {t('addItem.onList')}
                          </span>
                        ) : (
                          <span className="add-pill"><Plus size={15} strokeWidth={2.6} /></span>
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
                <button onClick={() => setMode('new')} className="cta max-w-[16rem] mx-auto">
                  {t('addItem.createNewItem')}
                </button>
              </div>
            )}
          </>
        ) : (
          /* New item form */
          <>
            {formError && (
              <div className="text-red-600 text-sm bg-red-50 p-3 rounded-xl mt-3">{formError}</div>
            )}
            <div className="grp mt-3 mb-4">
              <div className="field">
                <label>{t('addItem.itemName')}</label>
                <input type="text" value={name} onChange={(e) => { setName(e.target.value); if (!e.target.value) setCategoryPrefilled(false); }} autoFocus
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
              <div className="h-px bg-[var(--color-separator)] mx-3.5" />
              <div className="flex">
                <div className="field flex-1">
                  <label>{t('addItem.qty')}</label>
                  <input type="text" inputMode="numeric" pattern="[0-9]*" value={quantity}
                    onChange={(e) => setQuantity(e.target.value.replace(/[^0-9]/g, ''))} />
                </div>
                <div className="w-px bg-[var(--color-separator)] my-3" />
                <div className="field flex-1">
                  <label>{t('addItem.unit')}</label>
                  <select value={unit} onChange={(e) => setUnit(e.target.value)}
                    className="bg-transparent border-none outline-none text-[15px] pt-0.5 font-sans">
                    {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                  </select>
                </div>
              </div>
            </div>

            <p className="sh">{t('addItem.category')}</p>
            <div className="flex gap-2 flex-wrap mb-4">
              {categories.map((c) => (
                <button key={c.id} onClick={() => { setCategoryId(categoryId === c.id ? undefined : c.id); setCategoryPrefilled(false); }}
                  className={`chip ${categoryId === c.id ? 'on' : ''}`}>
                  <CategoryGlyph emoji={c.emoji} name={c.name} size={14} />
                  <span>{translateCategoryName(c.name, t)}</span>
                </button>
              ))}
              <button onClick={() => setShowNewCat(true)} className="chip"
                style={{ background: 'transparent', border: '1px dashed var(--color-label-3)', color: 'var(--color-label-2)' }}>
                <Plus size={13} /> {t('addItem.newCategory')}
              </button>
            </div>
            {categoryPrefilled && (
              <p className="text-xs text-muted -mt-2 mb-4">{t('addItem.categoryPrefilled')}</p>
            )}

            {/* New category inline form */}
            {showNewCat && (
              <div className="grp mb-4">
                <div className="flex items-center justify-between px-4 pt-3 pb-1">
                  <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--color-label-2)]">{t('addItem.newCategoryForm')}</span>
                  <button onClick={() => setShowNewCat(false)}><X size={16} className="text-muted" /></button>
                </div>
                <div className="field" style={{ paddingTop: 4 }}>
                  <label>{t('addItem.categoryName')}</label>
                  <input type="text" value={newCatName} onChange={(e) => setNewCatName(e.target.value)} />
                </div>
                <div className="h-px bg-[var(--color-separator)] mx-3.5" />
                <div className="flex gap-1.5 flex-wrap p-3">
                  {CATEGORY_EMOJIS.map((e) => (
                    <button key={e} onClick={() => setNewCatEmoji(e)}
                      className={`w-9 h-9 rounded-lg text-base flex items-center justify-center transition-all
                        ${newCatEmoji === e ? 'bg-forest-500 text-white' : 'bg-[var(--color-fill)]'}`}>
                      {e}
                    </button>
                  ))}
                </div>
                {catError && <div className="text-red-500 text-xs px-3 pb-2">{catError}</div>}
                <div className="px-3 pb-3">
                  <button onClick={() => createCatMutation.mutate()}
                    disabled={!newCatName || createCatMutation.isPending} className="cta">
                    {createCatMutation.isPending ? t('addItem.creating') : t('addItem.createCategory')}
                  </button>
                </div>
              </div>
            )}

            {/* Store & Price */}
            <div className="grp mb-4">
              <div className="flex">
                <div className="field flex-1">
                  <label>{t('addItem.store')}</label>
                  <select value={storeId ?? ''} onChange={(e) => setStoreId(e.target.value || undefined)}
                    className="bg-transparent border-none outline-none text-[15px] pt-0.5 font-sans">
                    <option value="">{t('addItem.noStore')}</option>
                    {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
                <div className="w-px bg-[var(--color-separator)] my-3" />
                <div className="field flex-1">
                  <label>{t('addItem.price')}</label>
                  <input type="number" value={price || ''} onChange={(e) => setPrice(Number(e.target.value))} min={0} step={0.01} placeholder="0.00" />
                </div>
              </div>
            </div>

            <div className="grp mb-4">
              <div className="field">
                <label>{t('addItem.note')}</label>
                <textarea value={note} onChange={(e) => setNote(e.target.value)}
                  placeholder={t('addItem.notePlaceholder')}
                  className="resize-none h-16" />
              </div>
            </div>

            <button onClick={handleNewAdd} disabled={!name.trim() || addMutation.isPending} className="cta">
              {addMutation.isPending ? t('addItem.adding') : t('addItem.addToListButton')}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

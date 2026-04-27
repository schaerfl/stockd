import { useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, X, Search, Check } from 'lucide-react';
import { api } from '../lib/api';
import { useI18n } from '../i18n/I18nContext';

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
  const [quantity, setQuantity] = useState(1);
  const [unit, setUnit] = useState('pcs');
  const [categoryId, setCategoryId] = useState<string | undefined>();
  const [note, setNote] = useState('');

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
  const filteredItems = query.length > 0
    ? allItems.filter((item) => item.name.toLowerCase().includes(query.toLowerCase()))
    : allItems;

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
    if (query) setName(query);
  }

  function handleNewAdd() {
    if (!name.trim()) return;
    addMutation.mutate({
      name: name.trim(),
      quantity,
      unit,
      category_id: categoryId,
      note: note || undefined,
      store_id: storeId,
      price: price || undefined,
    });
    // Reset for next item
    setName('');
    setQuantity(1);
    setUnit('pcs');
    setCategoryId(undefined);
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
      <div className="flex items-center justify-between px-4 pb-2 bg-forest-500" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
        <button onClick={() => navigate(`/lists/${listId}`)} className="text-sm font-semibold text-white/70">{t('addItem.done')}</button>
        <span className="text-base font-bold text-white">{t('addItem.title')}</span>
        <div className="w-12" />
      </div>

      {/* Tabs */}
      <div className="flex bg-forest-500 px-4 pb-3 gap-2">
        <button onClick={() => setMode('pick')}
          className={`flex-1 py-2 rounded-xl text-[13px] font-bold transition-all
            ${mode === 'pick' ? 'bg-white text-forest-500' : 'bg-white/15 text-white/70'}`}>
          {t('addItem.tabExisting')}
        </button>
        <button onClick={() => setMode('new')}
          className={`flex-1 py-2 rounded-xl text-[13px] font-bold transition-all
            ${mode === 'new' ? 'bg-white text-forest-500' : 'bg-white/15 text-white/70'}`}>
          {t('addItem.tabNew')}
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-3.5 pt-1 pb-6">
        {mode === 'pick' ? (
          <>
            {/* Search bar */}
            <div className="flex items-center gap-2 bg-warm-100 rounded-xl px-3.5 py-2.5 mt-3 mb-3">
              <Search size={14} className="text-muted" />
              <input type="text" placeholder={t('addItem.searchPlaceholder')} value={query} onChange={(e) => setQuery(e.target.value)}
                className="bg-transparent text-[15px] text-forest-500 placeholder:text-muted/50 outline-none flex-1" autoFocus />
              {query && (
                <button onClick={() => setQuery('')}><X size={14} className="text-muted" /></button>
              )}
            </div>

            {/* Quick add confirmation */}
            {quickAddItem && (
              <div className="bg-white rounded-2xl border border-forest-500/7 p-3.5 mb-3">
                <p className="text-[13px] font-bold text-forest-500 mb-2">Add "{quickAddItem.name}"</p>
                <div className="grid grid-cols-2 gap-2 mb-2.5">
                  <div>
                    <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1 block">{t('addItem.qty')}</label>
                    <input type="number" value={quickQty} onChange={(e) => setQuickQty(Math.max(1, Number(e.target.value)))} min={1}
                      className="w-full p-2.5 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 text-center focus:border-forest-500 focus:bg-white outline-none" />
                  </div>
                  <div>
                    <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1 block">{t('addItem.unit')}</label>
                    <select value={quickUnit} onChange={(e) => setQuickUnit(e.target.value)}
                      className="w-full p-2.5 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none font-sans">
                      {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                    </select>
                  </div>
                </div>
                <div className="flex gap-2">
                  <button onClick={confirmQuickAdd} disabled={addMutation.isPending}
                    className="flex-1 p-2.5 rounded-xl bg-forest-500 text-white text-[13px] font-bold disabled:opacity-50">
                    {addMutation.isPending ? t('addItem.adding') : t('addItem.addToList')}
                  </button>
                  <button onClick={() => setQuickAddItem(null)}
                    className="p-2.5 rounded-xl bg-warm-100 text-muted text-[13px] font-semibold">
                    {t('addItem.cancel')}
                  </button>
                </div>
              </div>
            )}

            {/* Items list */}
            {filteredItems.length > 0 ? (
              <>
                <p className="text-[11px] font-bold tracking-wider uppercase text-muted mb-2">
                  {query ? t('addItem.results') : t('addItem.allItems')} · {filteredItems.length}
                </p>
                <div className="bg-white rounded-2xl border border-forest-500/7 px-3.5 py-0.5">
                  {filteredItems.map((item, i) => {
                    const onList = currentItemNames.has(item.name.toLowerCase().trim());
                    const inStock = stockByName.get(item.name.toLowerCase().trim());
                    return (
                      <div key={item.name}
                        onClick={() => !onList && handleQuickAdd(item)}
                        className={`flex items-center gap-3 py-2.5 ${!onList ? 'cursor-pointer' : 'opacity-50'}
                          ${i < filteredItems.length - 1 ? 'border-b border-forest-500/7' : ''}`}>
                        <div className="w-8 h-8 rounded-lg bg-forest-50 flex items-center justify-center text-sm">
                          {item.category_emoji || '🛒'}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[15px] font-medium text-forest-500">{item.name}</span>
                            {item.category_name && (
                              <span className="text-xs text-muted">{item.category_name}</span>
                            )}
                          </div>
                          {inStock && inStock.quantity > 0 && (
                            <div className="text-[11px] text-forest-500/70 font-medium mt-0.5">
                              {t('stock.inStock', { qty: String(inStock.quantity) })} {inStock.unit || 'pcs'}
                            </div>
                          )}
                        </div>
                        {onList ? (
                          <span className="flex items-center gap-1 text-forest-500 text-xs font-semibold">
                            <Check size={12} /> {t('addItem.onList')}
                          </span>
                        ) : (
                          <span className="text-forest-500 text-[13px] font-bold shrink-0">{t('addItem.addButton')}</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            ) : query ? (
              <div className="text-center py-8">
                <p className="text-muted text-sm mb-3">{t('addItem.noResults', { query })}</p>
                <button onClick={switchToNew}
                  className="px-5 py-2.5 bg-forest-500 text-white rounded-xl font-bold text-sm">
                  {t('addItem.createAsNew', { query })}
                </button>
              </div>
            ) : (
              <div className="text-center py-8">
                <p className="text-muted text-sm mb-3">{t('addItem.noItems')}</p>
                <button onClick={() => setMode('new')}
                  className="px-5 py-2.5 bg-forest-500 text-white rounded-xl font-bold text-sm">
                  {t('addItem.createNewItem')}
                </button>
              </div>
            )}
          </>
        ) : (
          /* New item form */
          <>
            <input type="text" placeholder={t('addItem.itemName')} value={name} onChange={(e) => setName(e.target.value)}
              className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-lg font-bold text-forest-500 focus:border-forest-500 focus:bg-white outline-none mt-3 mb-3"
              autoFocus />

            <div className="grid grid-cols-2 gap-2.5 mb-3">
              <div>
                <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1 block">{t('addItem.qty')}</label>
                <input type="number" value={quantity} onChange={(e) => setQuantity(Number(e.target.value))} min={1}
                  className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 text-center focus:border-forest-500 focus:bg-white outline-none" />
              </div>
              <div>
                <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1 block">{t('addItem.unit')}</label>
                <select value={unit} onChange={(e) => setUnit(e.target.value)}
                  className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none font-sans">
                  {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                </select>
              </div>
            </div>

            <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1.5 block">{t('addItem.category')}</label>
            <div className="flex gap-1.5 flex-wrap mb-3">
              {categories.map((c) => (
                <button key={c.id} onClick={() => setCategoryId(categoryId === c.id ? undefined : c.id)}
                  className={`px-3 py-1.5 rounded-full text-[13px] font-semibold border-1.5 transition-all
                    ${categoryId === c.id ? 'bg-forest-500 border-forest-500 text-white' : 'bg-white border-forest-500/15 text-forest-500'}`}>
                  {c.emoji} {c.name}
                </button>
              ))}
              <button onClick={() => setShowNewCat(true)}
                className="px-3 py-1.5 rounded-full text-[13px] font-semibold border-1.5 border-dashed border-forest-500/25 text-muted flex items-center gap-1">
                <Plus size={13} /> {t('addItem.newCategory')}
              </button>
            </div>

            {/* New category inline form */}
            {showNewCat && (
              <div className="bg-white rounded-2xl border border-forest-500/7 p-3.5 mb-3">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[11px] font-bold tracking-wider uppercase text-muted">{t('addItem.newCategoryForm')}</span>
                  <button onClick={() => setShowNewCat(false)}><X size={16} className="text-muted" /></button>
                </div>
                <input type="text" placeholder={t('addItem.categoryName')} value={newCatName} onChange={(e) => setNewCatName(e.target.value)}
                  className="w-full p-2.5 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 text-sm focus:border-forest-500 focus:bg-white outline-none mb-2" />
                <div className="flex gap-1.5 flex-wrap mb-2.5">
                  {CATEGORY_EMOJIS.map((e) => (
                    <button key={e} onClick={() => setNewCatEmoji(e)}
                      className={`w-9 h-9 rounded-lg text-base flex items-center justify-center border-1.5 transition-all
                        ${newCatEmoji === e ? 'bg-forest-500 border-forest-500' : 'bg-warm-50 border-transparent'}`}>
                      {e}
                    </button>
                  ))}
                </div>
                {catError && <div className="text-red-500 text-xs mb-2">{catError}</div>}
                <button onClick={() => createCatMutation.mutate()}
                  disabled={!newCatName || createCatMutation.isPending}
                  className="w-full p-2.5 rounded-xl bg-forest-500 text-white font-bold text-sm disabled:opacity-50">
                  {createCatMutation.isPending ? t('addItem.creating') : t('addItem.createCategory')}
                </button>
              </div>
            )}

            {/* Store & Price */}
            <div className="grid grid-cols-2 gap-2.5 mb-3">
              <div>
                <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1 block">{t('addItem.store')}</label>
                <select value={storeId ?? ''} onChange={(e) => setStoreId(e.target.value || undefined)}
                  className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none font-sans">
                  <option value="">{t('addItem.noStore')}</option>
                  {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>
              <div>
                <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1 block">{t('addItem.price')}</label>
                <input type="number" value={price || ''} onChange={(e) => setPrice(Number(e.target.value))} min={0} step={0.01}
                  placeholder="0.00"
                  className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 text-center focus:border-forest-500 focus:bg-white outline-none" />
              </div>
            </div>

            <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1.5 block">{t('addItem.note')}</label>
            <textarea placeholder={t('addItem.notePlaceholder')} value={note} onChange={(e) => setNote(e.target.value)}
              className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 text-sm focus:border-forest-500 focus:bg-white outline-none resize-none h-17 mb-3" />

            <button onClick={handleNewAdd} disabled={!name.trim() || addMutation.isPending}
              className="w-full p-3 rounded-xl bg-forest-500 text-white font-bold text-sm disabled:opacity-50">
              {addMutation.isPending ? t('addItem.adding') : t('addItem.addToListButton')}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

import { useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Search as SearchIcon, Plus, Check, Trash2, ChevronDown, Pencil, SlidersHorizontal, X } from 'lucide-react';
import { api } from '../lib/api';
import { IconTile, CategoryGlyph, resolveTone } from '../lib/icons';
import TabBar from '../components/TabBar';
import Fab from '../components/Fab';
import SwipeToDelete from '../components/SwipeToDelete';
import { useUndo } from '../components/UndoToast';
import ViewTransition from '../components/ViewTransition';
import PageHeader from '../components/PageHeader';
import { useI18n } from '../i18n/I18nContext';
import { translateCategoryName } from '../lib/categoryNames';

const CATEGORY_EMOJIS = [
  '🥦', '🍎', '🍖', '🧈', '🥐', '🧊',
  '🧃', '🍪', '🧴', '🧹', '🛒', '💊',
  '🐾', '🍫', '🍺', '🥩', '🐟', '🥛',
  '🍳', '🌮', '🍣', '👶', '🧀', '🥫',
];

const UNITS = ['pcs', 'g', 'kg', 'ml', 'L', 'pack', 'bottle', 'can', 'box'];
// Matches the running-low threshold used on the Stock page.
const LOW_STOCK_THRESHOLD = 1;

type StockFilter = 'all' | 'in' | 'low' | 'out';

type ListEntry = { item_id: string; list_id: string; list_name: string; list_emoji: string; is_checked: boolean; quantity: number; unit: string | null };

type SearchItem = {
  history_id: string | null;
  name: string;
  description: string | null;
  category_id: string | null;
  category_name: string | null;
  category_emoji: string | null;
  store_id?: string | null;
  price?: number;
  unit?: string | null;
  lists: ListEntry[];
};

export default function SearchPage() {
  const qc = useQueryClient();
  const { t } = useI18n();
  const { deleteWithUndo, isPendingDelete } = useUndo();
  const [query, setQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<{ id: string; name: string; emoji: string } | null>(null);
  const [addToListItem, setAddToListItem] = useState<{ name: string; category_id?: string } | null>(null);
  const [addQty, setAddQty] = useState(1);
  const [addUnit, setAddUnit] = useState('pcs');
  const [selectedListId, setSelectedListId] = useState<string | null>(null);
  const [expandedItem, setExpandedItem] = useState<string | null>(null);
  const [newItemName, setNewItemName] = useState('');
  const [newItemDesc, setNewItemDesc] = useState('');
  const [newItemPrice, setNewItemPrice] = useState(0);
  const [newItemStoreId, setNewItemStoreId] = useState<string | null>(null);
  const [showNewItemForm, setShowNewItemForm] = useState(false);
  const [editingItem, setEditingItem] = useState<SearchItem | null>(null);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editCategoryId, setEditCategoryId] = useState<string | null>(null);
  const [editStoreId, setEditStoreId] = useState<string | null>(null);
  const [editPrice, setEditPrice] = useState(0);
  const [showNewCat, setShowNewCat] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatEmoji, setNewCatEmoji] = useState('');
  const [showCreateChoice, setShowCreateChoice] = useState(false);
  const [newItemCategoryId, setNewItemCategoryId] = useState<string | null>(null);
  const [editingCat, setEditingCat] = useState<{ id: string; name: string; emoji: string } | null>(null);
  const [editCatName, setEditCatName] = useState('');
  const [editCatEmoji, setEditCatEmoji] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [filterUnits, setFilterUnits] = useState<string[]>([]);
  const [filterStock, setFilterStock] = useState<StockFilter>('all');
  const [filterQtyMin, setFilterQtyMin] = useState('');
  const [filterQtyMax, setFilterQtyMax] = useState('');

  const { data: categories = [] } = useQuery({ queryKey: ['categories'], queryFn: api.getCategories });
  const { data: lists = [] } = useQuery({ queryKey: ['lists'], queryFn: api.getLists });
  const { data: stores = [] } = useQuery({ queryKey: ['stores'], queryFn: api.getStores });

  const { data: allItems = [] } = useQuery({
    queryKey: ['searchItems', ''],
    queryFn: () => api.searchItems({}),
  });

  const { data: searchResults = [] } = useQuery({
    queryKey: ['searchItems', query],
    queryFn: () => api.searchItems({ q: query }),
    enabled: query.length > 0,
  });

  const { data: categoryItems = [] } = useQuery({
    queryKey: ['searchItems', 'category', selectedCategory?.id],
    queryFn: () => api.searchItems({ category_id: selectedCategory!.id }),
    enabled: !!selectedCategory,
  });

  const { data: stockItems = [] } = useQuery({ queryKey: ['stock'], queryFn: api.getStock });

  // Catalog filters run client-side: the full catalog and the full stock
  // list are already loaded, so no extra API round-trips (and no new Redis
  // cache keys) are needed.
  const stockByName = useMemo(() => {
    const map: Record<string, number> = {};
    for (const s of stockItems) map[s.name.toLowerCase().trim()] = s.quantity;
    return map;
  }, [stockItems]);

  const qtyMin = filterQtyMin.trim() === '' ? null : Number(filterQtyMin);
  const qtyMax = filterQtyMax.trim() === '' ? null : Number(filterQtyMax);
  const filtersActive = filterUnits.length > 0 || filterStock !== 'all' || qtyMin !== null || qtyMax !== null;
  const activeFilterCount = filterUnits.length + (filterStock !== 'all' ? 1 : 0) + (qtyMin !== null || qtyMax !== null ? 1 : 0);

  function resetFilters() {
    setFilterUnits([]);
    setFilterStock('all');
    setFilterQtyMin('');
    setFilterQtyMax('');
  }

  function applyFilters(items: SearchItem[]): SearchItem[] {
    if (!filtersActive) return items;
    return items.filter((item) => {
      if (filterUnits.length > 0) {
        const units = new Set([item.unit, ...item.lists.map((l) => l.unit)].filter(Boolean) as string[]);
        if (units.size === 0) units.add('pcs');
        if (!filterUnits.some((u) => units.has(u))) return false;
      }
      const stockQty = stockByName[item.name.toLowerCase().trim()] ?? 0;
      if (filterStock === 'in' && stockQty <= LOW_STOCK_THRESHOLD) return false;
      if (filterStock === 'low' && !(stockQty > 0 && stockQty <= LOW_STOCK_THRESHOLD)) return false;
      if (filterStock === 'out' && stockQty > 0) return false;
      if (qtyMin !== null && stockQty < qtyMin) return false;
      if (qtyMax !== null && stockQty > qtyMax) return false;
      return true;
    });
  }

  const filteredResults = applyFilters(searchResults);
  const filteredAll = applyFilters(allItems);

  const addItemMutation = useMutation({
    mutationFn: ({ listId, name, category_id, quantity, unit }: { listId: string; name: string; category_id?: string; quantity?: number; unit?: string }) =>
      api.addItem(listId, { name, category_id, quantity, unit }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['items'] });
      qc.invalidateQueries({ queryKey: ['lists'] });
      qc.invalidateQueries({ queryKey: ['searchItems'] });
      setAddToListItem(null);
      setAddQty(1);
      setAddUnit('pcs');
      setNewItemName('');
      setNewItemPrice(0);
      setNewItemStoreId(null);
      setShowNewItemForm(false);
    },
  });

  const saveItemMutation = useMutation({
    mutationFn: ({ name, description, category_id, store_id, price }: { name: string; description?: string; category_id?: string; store_id?: string; price?: number }) =>
      api.createHistoryItem({ name, description, category_id, store_id, price }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['searchItems'] });
      setNewItemName('');
      setNewItemDesc('');
      setNewItemPrice(0);
      setNewItemStoreId(null);
      setShowNewItemForm(false);
      setNewItemCategoryId(null);
    },
  });

  const editItemMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: { name?: string; description?: string | null; category_id?: string | null; store_id?: string | null; price?: number } }) =>
      api.updateHistoryItem(id, data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['searchItems'] });
      setEditingItem(null);
    },
  });

  const createCatMutation = useMutation({
    mutationFn: () => api.createCategory({ name: newCatName, emoji: newCatEmoji }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['categories'] });
      setShowNewCat(false);
      setNewCatName('');
      setNewCatEmoji('');
    },
  });

  const updateCatMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: { name?: string; emoji?: string } }) =>
      api.updateCategory(id, data),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['categories'] });
      // Update selectedCategory if we're editing the currently viewed one
      if (selectedCategory && selectedCategory.id === vars.id) {
        setSelectedCategory({ ...selectedCategory, name: vars.data.name ?? selectedCategory.name, emoji: vars.data.emoji ?? selectedCategory.emoji });
      }
      setEditingCat(null);
    },
  });

  const deleteItemMutation = useMutation({
    mutationFn: ({ listId, itemId }: { listId: string; itemId: string }) =>
      api.deleteItem(listId, itemId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['items'] });
      qc.invalidateQueries({ queryKey: ['lists'] });
      qc.invalidateQueries({ queryKey: ['searchItems'] });
    },
  });

  const deleteHistoryMutation = useMutation({
    mutationFn: (id: string) => api.deleteHistoryItem(id),
    onSuccess: () => {
      // The delete cascades to stock and to rows on active lists, so refresh
      // those too rather than waiting for our own broadcast to come back.
      qc.invalidateQueries({ queryKey: ['searchItems'] });
      qc.invalidateQueries({ queryKey: ['stock'] });
      qc.invalidateQueries({ queryKey: ['items'] });
      qc.invalidateQueries({ queryKey: ['lists'] });
      setEditingItem(null);
    },
  });

  function openEditModal(item: SearchItem) {
    setEditingItem(item);
    setEditName(item.name);
    setEditDesc(item.description || '');
    setEditCategoryId(item.category_id);
    setEditStoreId(item.store_id || null);
    setEditPrice(item.price || 0);
  }

  function openAddModal(item: { name: string; category_id?: string }) {
    setAddToListItem(item);
    setSelectedListId(lists.length === 1 ? lists[0].id : null);
  }

  function AddToListModal() {
    if (!addToListItem) return null;
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 modal-backdrop" onClick={() => { setAddToListItem(null); setAddQty(1); setAddUnit('pcs'); setSelectedListId(null); }}>
        <div className="bg-white rounded-2xl p-5 mx-6 w-full max-w-sm modal-panel" onClick={(e) => e.stopPropagation()}>
          <h3 className="text-lg font-bold text-forest-500 mb-1">{t('search.addToListTitle')}</h3>
          <p className="text-sm text-muted mb-2">"{addToListItem.name}"</p>

          {/* Qty & Unit */}
          <div className="grid grid-cols-2 gap-2 mb-3">
            <div>
              <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1 block">{t('addItem.qty')}</label>
              <input type="number" value={addQty} onChange={(e) => setAddQty(Math.max(1, Number(e.target.value)))} min={1}
                className="w-full p-2.5 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 text-center focus:border-forest-500 focus:bg-white outline-none" />
            </div>
            <div>
              <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1 block">{t('addItem.unit')}</label>
              <select value={addUnit} onChange={(e) => setAddUnit(e.target.value)}
                className="w-full p-2.5 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none font-sans">
                {['pcs', 'g', 'kg', 'ml', 'L', 'pack', 'bottle', 'can', 'box'].map((u) => <option key={u} value={u}>{u}</option>)}
              </select>
            </div>
          </div>

          {/* List picker */}
          <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1.5 block">{t('search.selectList')}</label>
          <div className="space-y-1.5 max-h-48 overflow-y-auto mb-3">
            {lists.map((list) => (
              <button key={list.id}
                onClick={() => setSelectedListId(list.id)}
                className={`w-full flex items-center gap-3 p-3 rounded-xl text-left transition-all
                  ${selectedListId === list.id
                    ? 'bg-forest-500/10 border-1.5 border-forest-500'
                    : 'bg-warm-50 border-1.5 border-transparent'}`}>
                <CategoryGlyph emoji={list.emoji} name={list.name} size={17} />
                <span className="flex-1 text-[15px] font-medium text-forest-500">{list.name}</span>
                {selectedListId === list.id && <Check size={16} className="text-forest-500" />}
              </button>
            ))}
          </div>
          {lists.length === 0 && (
            <p className="text-sm text-muted py-4 text-center">{t('search.noLists')}</p>
          )}

          {/* Confirm button */}
          <button
            onClick={() => {
              if (selectedListId && addToListItem) {
                addItemMutation.mutate({
                  listId: selectedListId,
                  name: addToListItem.name,
                  category_id: addToListItem.category_id,
                  quantity: addQty,
                  unit: addUnit,
                });
              }
            }}
            disabled={!selectedListId || addItemMutation.isPending}
            className="w-full p-3 rounded-xl bg-forest-500 text-white font-bold text-sm disabled:opacity-50 mb-2">
            {addItemMutation.isPending ? t('search.adding') : t('search.confirm')}
          </button>
          <button onClick={() => { setAddToListItem(null); setAddQty(1); setAddUnit('pcs'); setSelectedListId(null); }}
            className="w-full text-center text-muted text-sm">
            {t('search.cancel')}
          </button>
        </div>
      </div>
    );
  }

  function EditCategoryModal() {
    if (!editingCat) return null;
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 modal-backdrop" onClick={() => setEditingCat(null)}>
        <div className="bg-white rounded-2xl p-5 mx-6 w-full max-w-sm modal-panel" onClick={(e) => e.stopPropagation()}>
          <h3 className="text-lg font-bold text-forest-500 mb-3">{t('search.editCategoryTitle')}</h3>

          <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1.5 block">{t('search.emoji')}</label>
          <div className="flex gap-1.5 flex-wrap mb-2.5">
            {CATEGORY_EMOJIS.map((e) => (
              <button key={e} onClick={() => setEditCatEmoji(e)}
                className={`w-9 h-9 rounded-lg text-base flex items-center justify-center border-1.5 transition-all
                  ${editCatEmoji === e ? 'bg-forest-500 border-forest-500' : 'bg-warm-50 border-transparent'}`}>
                {e}
              </button>
            ))}
          </div>

          <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1 block">{t('search.name')}</label>
          <input type="text" value={editCatName} onChange={(e) => setEditCatName(e.target.value)}
            className="w-full p-2.5 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none mb-3" />

          <button
            onClick={() => {
              if (editingCat && editCatName.trim() && editCatEmoji.trim()) {
                updateCatMutation.mutate({ id: editingCat.id, data: { name: editCatName.trim(), emoji: editCatEmoji.trim() } });
              }
            }}
            disabled={!editCatName.trim() || !editCatEmoji.trim() || updateCatMutation.isPending}
            className="w-full p-3 rounded-xl bg-forest-500 text-white font-bold text-sm disabled:opacity-50 mb-2">
            {updateCatMutation.isPending ? t('search.saving') : t('search.saveChanges')}
          </button>
          <button onClick={() => setEditingCat(null)}
            className="w-full text-center text-muted text-sm">
            {t('search.cancel')}
          </button>
        </div>
      </div>
    );
  }

  function EditItemModal() {
    if (!editingItem || !editingItem.history_id) return null;
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 modal-backdrop" onClick={() => setEditingItem(null)}>
        <div className="bg-white rounded-2xl p-5 mx-6 w-full max-w-sm modal-panel" onClick={(e) => e.stopPropagation()}>
          <h3 className="text-lg font-bold text-forest-500 mb-3">{t('search.editItemTitle')}</h3>

          <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1 block">{t('search.name')}</label>
          <input type="text" value={editName} onChange={(e) => setEditName(e.target.value)}
            className="w-full p-2.5 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none mb-2.5" />

          <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1 block">{t('search.description')}</label>
          <input type="text" value={editDesc} onChange={(e) => setEditDesc(e.target.value)} placeholder={t('search.descriptionPlaceholder')}
            className="w-full p-2.5 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 placeholder:text-muted/50 focus:border-forest-500 focus:bg-white outline-none mb-2.5" />

          <div className="grid grid-cols-2 gap-2 mb-2.5">
            <div>
              <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1 block">{t('addItem.store')}</label>
              <select value={editStoreId || ''} onChange={(e) => setEditStoreId(e.target.value || null)}
                className="w-full p-2.5 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none font-sans">
                <option value="">{t('addItem.noStore')}</option>
                {stores.map((s: { id: string; name: string }) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <div>
              <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1 block">{t('addItem.price')}</label>
              <input type="number" value={editPrice || ''} onChange={(e) => setEditPrice(Number(e.target.value))} min={0} step={0.01}
                className="w-full p-2.5 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 text-center focus:border-forest-500 focus:bg-white outline-none" />
            </div>
          </div>

          <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1.5 block">{t('addItem.category')}</label>
          <div className="flex gap-1.5 flex-wrap mb-3">
            {categories.map((c) => (
              <button key={c.id} onClick={() => setEditCategoryId(editCategoryId === c.id ? null : c.id)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] font-semibold border-1.5 transition-all
                  ${editCategoryId === c.id ? 'bg-forest-500 border-forest-500 text-white' : 'bg-white border-forest-500/15 text-forest-500'}`}>
                <CategoryGlyph emoji={c.emoji} name={c.name} size={13} />
                {translateCategoryName(c.name, t)}
              </button>
            ))}
          </div>

          <button
            onClick={() => {
              if (editingItem.history_id && editName.trim()) {
                editItemMutation.mutate({
                  id: editingItem.history_id,
                  data: {
                    name: editName.trim(),
                    description: editDesc.trim() || null,
                    category_id: editCategoryId,
                    store_id: editStoreId,
                    price: editPrice || 0,
                  },
                });
              }
            }}
            disabled={!editName.trim() || editItemMutation.isPending}
            className="w-full p-3 rounded-xl bg-forest-500 text-white font-bold text-sm disabled:opacity-50 mb-2">
            {editItemMutation.isPending ? t('search.saving') : t('search.saveChanges')}
          </button>
          <div className="flex items-center justify-between">
            <button onClick={() => setEditingItem(null)}
              className="text-muted text-sm">
              {t('search.cancel')}
            </button>
            {editingItem.history_id && (
              <button onClick={() => { if (editingItem.history_id) deleteHistoryMutation.mutate(editingItem.history_id); }}
                disabled={deleteHistoryMutation.isPending}
                className="text-red-400 text-sm font-semibold">
                {deleteHistoryMutation.isPending ? t('search.deleting') : t('search.deleteItem')}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  function ItemRow({ item }: { item: SearchItem }) {
    const allChecked = item.lists.length > 0 && item.lists.every((l) => l.is_checked);
    const isExpanded = expandedItem === item.name;
    const hasLists = item.lists.length > 0;

    return (
      <div className="bg-white">
        <div className="flex items-center gap-3 py-2.5 cursor-pointer"
          onClick={() => hasLists ? setExpandedItem(isExpanded ? null : item.name) : undefined}>
          <div className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0
            ${allChecked ? 'bg-forest-500' : 'border-2 border-forest-100'}`}>
            {allChecked && <Check size={11} className="text-white" strokeWidth={3} />}
          </div>
          <div className="flex-1 min-w-0">
            <span className={`text-[15px] font-medium ${allChecked ? 'line-through text-muted' : 'text-forest-500'}`}>
              {item.name}
            </span>
            {item.description && (
              <div className="text-xs text-muted mt-0.5">{item.description}</div>
            )}
            {!isExpanded && hasLists && !item.description && (
              <div className="flex gap-1.5 mt-0.5 flex-wrap">
                {item.lists.map((l) => (
                  <span key={l.item_id} className="text-xs text-muted">
                    {l.list_emoji} {l.list_name}
                  </span>
                ))}
              </div>
            )}
            {!hasLists && !item.description && (
              <div className="text-xs text-muted mt-0.5">{t('search.notOnAnyList')}</div>
            )}
          </div>
          {item.history_id && (
            <button onClick={(e) => { e.stopPropagation(); openEditModal(item); }}
              className="p-1.5 text-muted shrink-0">
              <Pencil size={13} />
            </button>
          )}
          <button onClick={(e) => { e.stopPropagation(); openAddModal({ name: item.name, category_id: item.category_id ?? undefined }); }}
            className="text-forest-500 text-[13px] font-bold shrink-0 px-1">
            {t('search.addButton')}
          </button>
          {hasLists && (
            <ChevronDown size={14} className={`text-muted transition-transform shrink-0 ${isExpanded ? 'rotate-180' : ''}`} />
          )}
        </div>

        {isExpanded && hasLists && (
          <div className="pl-9 pb-2 space-y-1">
            {item.lists.map((l) => (
              <div key={l.item_id} className="flex items-center gap-2 py-1.5 px-2.5 rounded-xl bg-warm-50">
                <span className="text-sm">{l.list_emoji}</span>
                <span className="flex-1 text-[13px] text-forest-500 font-medium">{l.list_name}</span>
                {l.quantity > 1 || l.unit ? (
                  <span className="text-xs text-muted">{l.quantity} {l.unit || 'pcs'}</span>
                ) : null}
                <span className={`text-xs font-medium ${l.is_checked ? 'text-forest-500' : 'text-muted'}`}>
                  {l.is_checked ? '✓' : t('search.pending')}
                </span>
                <button
                  onClick={() => deleteItemMutation.mutate({ listId: l.list_id, itemId: l.item_id })}
                  disabled={deleteItemMutation.isPending}
                  className="p-1 text-red-400 active:text-red-600">
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // Category detail view
  if (selectedCategory) {
    return (
      <ViewTransition viewKey={selectedCategory.id}>
      <div className="has-tab-bar flex flex-col h-lvh bg-warm-50 relative">
      <PageHeader
        title={<><span className="text-4xl mr-3">{selectedCategory.emoji}</span>{translateCategoryName(selectedCategory.name, t)}</>}
        back={{ label: t('search.items'), onClick: () => { setSelectedCategory(null); setShowNewItemForm(false); setNewItemName(''); } }}
        backActions={
          <>
            <button onClick={() => { setEditingCat(selectedCategory); setEditCatName(selectedCategory.name); setEditCatEmoji(selectedCategory.emoji); }}
              className="hbtn">
              <Pencil size={15} strokeWidth={2} />
            </button>
          </>
        }
      />
        <div className="flex-1 overflow-y-auto px-3.5 pt-1 pb-32">
          {/* New item form */}
          {showNewItemForm && (
            <div className="bg-white rounded-2xl border border-forest-500/7 p-3 mt-3 mb-2">
              <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1.5 block">
                {t('search.newItemFor', { category: translateCategoryName(selectedCategory.name, t) })}
              </label>
              <input type="text" placeholder={t('search.itemNamePlaceholder')} value={newItemName}
                onChange={(e) => setNewItemName(e.target.value)}
                className="w-full p-2.5 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none text-[14px] mb-2"
                autoFocus />
              <input type="text" placeholder={t('search.descOptional')} value={newItemDesc}
                onChange={(e) => setNewItemDesc(e.target.value)}
                className="w-full p-2.5 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 placeholder:text-muted/50 focus:border-forest-500 focus:bg-white outline-none text-[14px] mb-2" />
              <div className="grid grid-cols-2 gap-2 mb-2">
                <div>
                  <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1 block">{t('addItem.store')}</label>
                  <select value={newItemStoreId || ''} onChange={(e) => setNewItemStoreId(e.target.value || null)}
                    className="w-full p-2.5 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none font-sans">
                    <option value="">{t('addItem.noStore')}</option>
                    {stores.map((s: { id: string; name: string }) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1 block">{t('addItem.price')}</label>
                  <input type="number" value={newItemPrice || ''} onChange={(e) => setNewItemPrice(Number(e.target.value))} min={0} step={0.01}
                    className="w-full p-2.5 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 text-center focus:border-forest-500 focus:bg-white outline-none" />
                </div>
              </div>
              <div className="flex flex-col gap-2">
                <button onClick={() => {
                    if (newItemName.trim()) {
                      saveItemMutation.mutate({ name: newItemName.trim(), description: newItemDesc.trim() || undefined, category_id: selectedCategory.id, store_id: newItemStoreId || undefined, price: newItemPrice || undefined });
                    }
                  }}
                  disabled={!newItemName.trim() || saveItemMutation.isPending}
                  className="w-full p-2.5 rounded-xl bg-forest-500 text-white text-[13px] font-bold disabled:opacity-50">
                  {saveItemMutation.isPending ? t('search.saving') : t('search.saveItem')}
                </button>
                <div className="flex items-center gap-2">
                  <button onClick={() => {
                      if (newItemName.trim()) {
                        openAddModal({ name: newItemName.trim(), category_id: selectedCategory.id });
                      }
                    }}
                    disabled={!newItemName.trim()}
                    className="flex-1 p-2.5 rounded-xl bg-transparent border-1.5 border-forest-500 text-forest-500 text-[13px] font-bold disabled:opacity-50">
                    {t('search.saveAndAddToList')}
                  </button>
                  <button onClick={() => { setShowNewItemForm(false); setNewItemName(''); setNewItemDesc(''); setNewItemPrice(0); setNewItemStoreId(null); }}
                    className="p-2.5 rounded-xl bg-warm-100 text-muted text-[13px] font-semibold">
                    {t('search.cancel')}
                  </button>
                </div>
              </div>
            </div>
          )}

          {categoryItems.length > 0 ? (
            <>
              <p className="sh">{t('search.items')} · {categoryItems.length}</p>
              <div className="bg-white rounded-2xl border border-forest-500/7 px-3.5 py-0.5">
                {categoryItems.filter((item) => !item.history_id || !isPendingDelete(item.history_id)).map((item, i) => (
                  <div key={item.name}
                    className={i < categoryItems.length - 1 ? 'border-b border-forest-500/7' : ''}>
                    {item.history_id ? (
                      <SwipeToDelete onDelete={() => deleteWithUndo({ id: item.history_id!, message: t('undo.historyDeleted', { name: item.name }), onCommit: () => deleteHistoryMutation.mutate(item.history_id!) })}>
                        <ItemRow item={item} />
                      </SwipeToDelete>
                    ) : (
                      <ItemRow item={item} />
                    )}
                  </div>
                ))}
              </div>
            </>
          ) : !showNewItemForm ? (
            <div className="text-center py-12">
              <div className="text-4xl mb-3">{selectedCategory.emoji}</div>
              <p className="text-muted text-sm">{t('search.noItemsInCategory', { category: selectedCategory.name })}</p>
              <button onClick={() => setShowNewItemForm(true)}
                className="mt-3 px-5 py-2.5 bg-forest-500 text-white rounded-xl font-bold text-sm">
                {t('search.addFirstItem')}
              </button>
            </div>
          ) : null}
        </div>
        {AddToListModal()}
        {EditItemModal()}
        {EditCategoryModal()}
        <Fab onClick={() => setShowNewItemForm(true)} label={t('fab.newCatalogItem')} />
        <TabBar />
      </div>
      </ViewTransition>
    );
  }

  return (
    <ViewTransition viewKey="root">
    <div className="has-tab-bar flex flex-col h-lvh bg-warm-50 relative">
      <PageHeader
        title={t('search.title')}
        sub={t('search.catalogCount', { count: allItems.length })}
      />
      <div className="px-3.5 pb-2">
        <div className="search-pill">
          <SearchIcon size={14} className="text-[var(--color-label-2)]" strokeWidth={1.8} />
          <input type="text" placeholder={t('search.searchPlaceholder')} value={query} onChange={(e) => setQuery(e.target.value)} />
          <button onClick={() => setShowFilters(true)} aria-label={t('search.filters')}
            className="relative -mr-1 p-1 text-[var(--color-label-2)]">
            <SlidersHorizontal size={15} strokeWidth={1.8} />
            {activeFilterCount > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[14px] h-[14px] px-0.5 rounded-full bg-forest-500 text-white text-[9px] font-bold flex items-center justify-center">
                {activeFilterCount}
              </span>
            )}
          </button>
        </div>
        {/* Active filters — individually removable, plus a reset-all chip */}
        {filtersActive && (
          <div className="flex gap-1.5 flex-wrap mt-2">
            {filterUnits.map((u) => (
              <button key={u} onClick={() => setFilterUnits(filterUnits.filter((x) => x !== u))}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-forest-500 text-white text-[11px] font-semibold">
                {u} <X size={11} />
              </button>
            ))}
            {filterStock !== 'all' && (
              <button onClick={() => setFilterStock('all')}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-forest-500 text-white text-[11px] font-semibold">
                {t(filterStock === 'in' ? 'search.stockIn' : filterStock === 'low' ? 'search.stockLow' : 'search.stockOut')} <X size={11} />
              </button>
            )}
            {(qtyMin !== null || qtyMax !== null) && (
              <button onClick={() => { setFilterQtyMin(''); setFilterQtyMax(''); }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-forest-500 text-white text-[11px] font-semibold">
                {t('search.filterQty')}: {qtyMin ?? 0}–{qtyMax ?? '∞'} <X size={11} />
              </button>
            )}
            <button onClick={resetFilters}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-warm-100 text-muted text-[11px] font-semibold">
              {t('search.resetFilters')}
            </button>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-3.5 pt-1 pb-32 scroll-container">
        {query.length > 0 && filteredResults.length > 0 ? (
          <>
            <p className="sh">{t('search.results')} · {filteredResults.length}</p>
            <div className="bg-white rounded-2xl border border-forest-500/7 px-3.5 py-0.5">
              {filteredResults.filter((item) => !item.history_id || !isPendingDelete(item.history_id)).map((item, i) => (
                <div key={item.name}
                  className={i < filteredResults.length - 1 ? 'border-b border-forest-500/7' : ''}>
                  {item.history_id ? (
                    <SwipeToDelete onDelete={() => deleteWithUndo({ id: item.history_id!, message: t('undo.historyDeleted', { name: item.name }), onCommit: () => deleteHistoryMutation.mutate(item.history_id!) })}>
                      <ItemRow item={item} />
                    </SwipeToDelete>
                  ) : (
                    <ItemRow item={item} />
                  )}
                </div>
              ))}
            </div>
          </>
        ) : query.length > 0 ? (
          <div className="text-center py-12">
            <p className="text-muted text-sm">
              {searchResults.length > 0 ? t('search.noFilterResults') : t('search.noResults', { query })}
            </p>
          </div>
        ) : (
          <>
            {/* New item form (root) */}
            {showNewItemForm && (
              <div className="bg-white rounded-2xl border border-forest-500/7 p-3 mt-3 mb-2">
                <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1.5 block">
                  {t('search.newItem')}
                </label>
                <input type="text" placeholder={t('search.itemNamePlaceholder')} value={newItemName}
                  onChange={(e) => setNewItemName(e.target.value)}
                  className="w-full p-2.5 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none text-[14px] mb-2"
                  autoFocus />
                <input type="text" placeholder={t('search.descOptional')} value={newItemDesc}
                  onChange={(e) => setNewItemDesc(e.target.value)}
                  className="w-full p-2.5 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 placeholder:text-muted/50 focus:border-forest-500 focus:bg-white outline-none text-[14px] mb-2" />
                <div className="grid grid-cols-2 gap-2 mb-2">
                  <div>
                    <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1 block">{t('addItem.store')}</label>
                    <select value={newItemStoreId || ''} onChange={(e) => setNewItemStoreId(e.target.value || null)}
                      className="w-full p-2.5 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none font-sans">
                      <option value="">{t('addItem.noStore')}</option>
                      {stores.map((s: { id: string; name: string }) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1 block">{t('addItem.price')}</label>
                    <input type="number" value={newItemPrice || ''} onChange={(e) => setNewItemPrice(Number(e.target.value))} min={0} step={0.01}
                      className="w-full p-2.5 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 text-center focus:border-forest-500 focus:bg-white outline-none" />
                  </div>
                </div>
                <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1.5 block">{t('addItem.category')}</label>
                <div className="flex gap-1.5 flex-wrap mb-3">
                  {categories.map((c) => (
                    <button key={c.id} onClick={() => setNewItemCategoryId(newItemCategoryId === c.id ? null : c.id)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] font-semibold border-1.5 transition-all
                        ${newItemCategoryId === c.id ? 'bg-forest-500 border-forest-500 text-white' : 'bg-white border-forest-500/15 text-forest-500'}`}>
                      <CategoryGlyph emoji={c.emoji} name={c.name} size={13} />
                      {translateCategoryName(c.name, t)}
                    </button>
                  ))}
                </div>
                <div className="flex gap-2">
                  <button onClick={() => {
                      if (newItemName.trim()) {
                        saveItemMutation.mutate({ name: newItemName.trim(), description: newItemDesc.trim() || undefined, category_id: newItemCategoryId || undefined, store_id: newItemStoreId || undefined, price: newItemPrice || undefined });
                      }
                    }}
                    disabled={!newItemName.trim() || saveItemMutation.isPending}
                    className="flex-1 p-2.5 rounded-xl bg-forest-500 text-white text-[13px] font-bold disabled:opacity-50">
                    {saveItemMutation.isPending ? t('search.saving') : t('search.saveItem')}
                  </button>
                  <button onClick={() => { setShowNewItemForm(false); setNewItemName(''); setNewItemDesc(''); setNewItemPrice(0); setNewItemStoreId(null); setNewItemCategoryId(null); }}
                    className="p-2.5 rounded-xl bg-warm-100 text-muted text-[13px] font-semibold">
                    {t('search.cancel')}
                  </button>
                </div>
              </div>
            )}

            {/* New category form */}
            {showNewCat && (
              <div className="bg-white rounded-2xl border border-forest-500/7 p-3.5 mt-3 mb-2">
                <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1.5 block">{t('search.newCategory')}</label>
                <div className="flex gap-1.5 flex-wrap mb-2.5">
                  {CATEGORY_EMOJIS.map((e) => (
                    <button key={e} onClick={() => setNewCatEmoji(e)}
                      className={`w-9 h-9 rounded-lg text-base flex items-center justify-center border-1.5 transition-all
                        ${newCatEmoji === e ? 'bg-forest-500 border-forest-500' : 'bg-warm-50 border-transparent'}`}>
                      {e}
                    </button>
                  ))}
                </div>
                <input type="text" placeholder={t('search.categoryNamePlaceholder')} value={newCatName}
                  onChange={(e) => setNewCatName(e.target.value)}
                  className="w-full p-2.5 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none text-[14px] mb-2" />
                <div className="flex gap-2">
                  <button onClick={() => { if (newCatName.trim() && newCatEmoji) createCatMutation.mutate(); }}
                    disabled={!newCatName.trim() || !newCatEmoji || createCatMutation.isPending}
                    className="flex-1 p-2.5 rounded-xl bg-forest-500 text-white text-[13px] font-bold disabled:opacity-50">
                    {createCatMutation.isPending ? t('search.saving') : t('search.create')}
                  </button>
                  <button onClick={() => { setShowNewCat(false); setNewCatName(''); setNewCatEmoji(''); }}
                    className="p-2.5 rounded-xl bg-warm-100 text-muted text-[13px] font-semibold">
                    {t('search.cancel')}
                  </button>
                </div>
              </div>
            )}

            {/* Category filter chips — a horizontal strip, per the mockup */}
            {categories.length > 0 && (
              <div className="flex gap-2 overflow-x-auto no-scrollbar pb-1 -mx-3.5 px-3.5 mb-1">
                {categories.map((cat) => {
                  const tone = resolveTone(cat.emoji, cat.name);
                  return (
                    <button key={cat.id} onClick={() => setSelectedCategory(cat)}
                      className={`chip tile-${tone} flex-shrink-0`}>
                      <CategoryGlyph emoji={cat.emoji} name={cat.name} size={14} strokeWidth={2} />
                      <span className="whitespace-nowrap">{translateCategoryName(cat.name, t)}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* All Items */}
            {filteredAll.length > 0 && (
              <>
                <p className="sh">{t('search.allItems')} · {filteredAll.length}</p>
                {/* 2-up card grid; the tinted tile carries the category and the
                    status line says where the item currently is. */}
                <div className="sgrid stagger-in">
                  {filteredAll.filter((item) => !item.history_id || !isPendingDelete(item.history_id)).map((item) => {
                    const onLists = item.lists?.length ?? 0;
                    return (
                      <div key={item.name} className={`scell${item.history_id ? '' : ' cursor-default'}`} onClick={item.history_id ? () => openEditModal(item) : undefined}>
                        <IconTile emoji={item.category_emoji} name={item.category_name} size={40} />
                        <div className="itm-nm">{item.name}</div>
                        <div className={`itm-st ${onLists > 0 ? 'on' : ''}`}>
                          {onLists > 0
                            ? (onLists === 1 ? t('search.onList') : t('search.onLists', { count: String(onLists) }))
                            : t('search.notOnAnyList')}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
            {allItems.length > 0 && filteredAll.length === 0 && (
              <p className="text-center text-muted text-sm py-8">{t('search.noFilterResults')}</p>
            )}
          </>
        )}
      </div>

      {AddToListModal()}
      {EditItemModal()}
      {showFilters && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 modal-backdrop" onClick={() => setShowFilters(false)}>
          <div className="bg-white rounded-t-3xl p-5 w-full max-w-lg modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-semibold text-forest-500">{t('search.filters')}</h3>
              <button onClick={() => setShowFilters(false)} aria-label={t('common.cancel')}>
                <X size={20} className="text-muted" />
              </button>
            </div>

            <p className="sh m-0 mb-2">{t('search.filterUnits')}</p>
            <div className="flex gap-2 flex-wrap mb-4">
              {UNITS.map((u) => (
                <button key={u}
                  onClick={() => setFilterUnits(filterUnits.includes(u) ? filterUnits.filter((x) => x !== u) : [...filterUnits, u])}
                  className={`chip ${filterUnits.includes(u) ? 'on' : ''}`}>
                  {u}
                </button>
              ))}
            </div>

            <p className="sh m-0 mb-2">{t('search.filterStock')}</p>
            <div className="seg mb-4">
              <button className={filterStock === 'all' ? 'on' : ''} onClick={() => setFilterStock('all')}>{t('search.all')}</button>
              <button className={filterStock === 'in' ? 'on' : ''} onClick={() => setFilterStock('in')}>{t('search.stockIn')}</button>
              <button className={filterStock === 'low' ? 'on' : ''} onClick={() => setFilterStock('low')}>{t('search.stockLow')}</button>
              <button className={filterStock === 'out' ? 'on' : ''} onClick={() => setFilterStock('out')}>{t('search.stockOut')}</button>
            </div>

            <p className="sh m-0 mb-2">{t('search.filterQty')}</p>
            <div className="grp mb-4">
              <div className="flex">
                <div className="field flex-1">
                  <label>{t('search.qtyMin')}</label>
                  <input type="number" value={filterQtyMin} onChange={(e) => setFilterQtyMin(e.target.value)} min={0} placeholder="0" />
                </div>
                <div className="w-px bg-[var(--color-separator)] my-3" />
                <div className="field flex-1">
                  <label>{t('search.qtyMax')}</label>
                  <input type="number" value={filterQtyMax} onChange={(e) => setFilterQtyMax(e.target.value)} min={0} placeholder="∞" />
                </div>
              </div>
            </div>

            <div className="flex gap-2">
              <button onClick={resetFilters} disabled={!filtersActive}
                className="flex-1 p-3 rounded-xl bg-transparent border-1.5 border-forest-500 text-forest-500 text-[13px] font-bold disabled:opacity-50">
                {t('search.resetFilters')}
              </button>
              <button onClick={() => setShowFilters(false)} className="cta flex-1">
                {t('addItem.done')}
              </button>
            </div>
          </div>
        </div>
      )}
      {showCreateChoice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 modal-backdrop" onClick={() => setShowCreateChoice(false)}>
          <div className="bg-white rounded-2xl p-5 mx-6 w-full max-w-sm modal-panel" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold text-forest-500 mb-3">{t('search.createWhat')}</h3>
            <div className="space-y-2 mb-2">
              <button
                onClick={() => { setShowCreateChoice(false); setShowNewCat(true); }}
                className="w-full flex items-center gap-3 p-3 rounded-xl bg-warm-50 border-1.5 border-transparent hover:border-forest-500 text-left">
                <span className="text-xl">🏷️</span>
                <div className="flex-1">
                  <div className="text-[15px] font-bold text-forest-500">{t('search.newCategory')}</div>
                  <div className="text-xs text-muted">{t('search.newCategoryDesc')}</div>
                </div>
              </button>
              <button
                onClick={() => { setShowCreateChoice(false); setShowNewItemForm(true); }}
                className="w-full flex items-center gap-3 p-3 rounded-xl bg-warm-50 border-1.5 border-transparent hover:border-forest-500 text-left">
                <span className="text-xl">📦</span>
                <div className="flex-1">
                  <div className="text-[15px] font-bold text-forest-500">{t('search.newItem')}</div>
                  <div className="text-xs text-muted">{t('search.newItemDesc')}</div>
                </div>
              </button>
            </div>
            <button onClick={() => setShowCreateChoice(false)}
              className="w-full text-center text-muted text-sm mt-2">
              {t('search.cancel')}
            </button>
          </div>
        </div>
      )}
      <Fab onClick={() => setShowCreateChoice(true)} label={t('fab.newCatalogItem')} />
      <TabBar />
    </div>
    </ViewTransition>
  );
}

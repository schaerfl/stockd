import { useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Magnifier, Check, Trash, Pen3, Sliders, Xmark, Plus, CartShopping } from '../lib/ui-icons';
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
import Modal from '../components/Modal';
import { UNITS, CATEGORY_EMOJIS, isLowStock } from '../lib/constants';
import { pressable } from '../lib/a11y';
import { useCurrency } from '../hooks/useCurrency';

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
  bought_count?: number;
  lists: ListEntry[];
};

export default function SearchPage() {
  const qc = useQueryClient();
  const { t } = useI18n();
  const { money } = useCurrency();
  const { deleteWithUndo, isPendingDelete } = useUndo();
  const [query, setQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<{ id: string; name: string; emoji: string } | null>(null);
  const [addToListItem, setAddToListItem] = useState<{ name: string; category_id?: string } | null>(null);
  const [addQty, setAddQty] = useState(1);
  const [addUnit, setAddUnit] = useState('pcs');
  const [selectedListId, setSelectedListId] = useState<string | null>(null);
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
    const map: Record<string, { quantity: number; unit: string | null; min_quantity: number | null }> = {};
    for (const s of stockItems) map[s.name.toLowerCase().trim()] = { quantity: s.quantity, unit: s.unit, min_quantity: s.min_quantity ?? null };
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
      const stockEntry = stockByName[item.name.toLowerCase().trim()];
      const stockQty = stockEntry?.quantity ?? 0;
      const low = isLowStock({ quantity: stockQty, min_quantity: stockEntry?.min_quantity });
      if (filterStock === 'in' && low) return false;
      if (filterStock === 'low' && !(stockQty > 0 && low)) return false;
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
    // Refetch on a 404 too: the item was already deleted elsewhere.
    onSettled: () => {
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
      <Modal align="end" onClose={() => { setAddToListItem(null); setAddQty(1); setAddUnit('pcs'); setSelectedListId(null); }}
        className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet"
        style={{ paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))' }}>
          <div className="sheet-grabber" />
          <h3 className="text-[20px] font-extrabold tracking-[-0.02em] mb-1">{t('search.addToListTitle')}</h3>
          <p className="text-[14px] text-[var(--color-label-2)] mb-4">{addToListItem.name}</p>

          {/* Qty & Unit */}
          <div className="grid grid-cols-2 gap-2 mb-3">
            <div>
              <label className="lbl">{t('addItem.qty')}</label>
              <input type="number" value={addQty} onChange={(e) => setAddQty(Math.max(1, Number(e.target.value)))} min={1}
                className="input text-center" />
            </div>
            <div>
              <label className="lbl">{t('addItem.unit')}</label>
              <select value={addUnit} onChange={(e) => setAddUnit(e.target.value)}
                className="input">
                {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
              </select>
            </div>
          </div>

          {/* List picker */}
          <label className="lbl">{t('search.selectList')}</label>
          <div className="grp max-h-60 overflow-y-auto mb-4">
            {lists.map((list) => (
              <button key={list.id} aria-pressed={selectedListId === list.id}
                onClick={() => setSelectedListId(list.id)}
                className="row w-full text-left">
                <IconTile emoji={list.emoji} name={list.name} size={32} />
                <span className="nm"><span className="t block">{list.name}</span></span>
                <span className={`cbx ${selectedListId === list.id ? 'on' : ''}`}>
                  <svg viewBox="0 0 24 24"><path d="M5 12l5 5L20 7" /></svg>
                </span>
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
            className="cta mb-2">
            {addItemMutation.isPending ? t('search.adding') : t('search.confirm')}
          </button>
          <button onClick={() => { setAddToListItem(null); setAddQty(1); setAddUnit('pcs'); setSelectedListId(null); }}
            className="gbtn">
            {t('search.cancel')}
          </button>
      </Modal>
    );
  }

  function EditCategoryModal() {
    if (!editingCat) return null;
    return (
      <Modal align="end" onClose={() => setEditingCat(null)}
        className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet"
        style={{ paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))' }}>
          <div className="sheet-grabber" />
          <h3 className="text-lg font-bold text-forest-500 mb-3">{t('search.editCategoryTitle')}</h3>

          <label className="lbl">{t('search.emoji')}</label>
          <div className="flex gap-1.5 flex-wrap mb-3">
            {CATEGORY_EMOJIS.map((e) => (
              <button key={e} onClick={() => setEditCatEmoji(e)}
                className={`w-9 h-9 rounded-lg text-base flex items-center justify-center transition-all
                  ${editCatEmoji === e ? 'bg-[var(--color-brand)] text-white' : 'bg-[var(--color-fill)]'}`}>
                {e}
              </button>
            ))}
          </div>

          <label className="lbl">{t('search.name')}</label>
          <input type="text" value={editCatName} onChange={(e) => setEditCatName(e.target.value)}
            className="input mb-3" />

          <button
            onClick={() => {
              if (editingCat && editCatName.trim() && editCatEmoji.trim()) {
                updateCatMutation.mutate({ id: editingCat.id, data: { name: editCatName.trim(), emoji: editCatEmoji.trim() } });
              }
            }}
            disabled={!editCatName.trim() || !editCatEmoji.trim() || updateCatMutation.isPending}
            className="cta mb-2">
            {updateCatMutation.isPending ? t('search.saving') : t('search.saveChanges')}
          </button>
          <button onClick={() => setEditingCat(null)}
            className="gbtn">
            {t('search.cancel')}
          </button>
      </Modal>
    );
  }

  function EditItemModal() {
    if (!editingItem || !editingItem.history_id) return null;
    const stock = stockByName[editingItem.name.toLowerCase().trim()];
    return (
      <Modal align="end" onClose={() => setEditingItem(null)}
        className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet max-h-[92lvh] overflow-y-auto"
        style={{ paddingBottom: 'max(20px, env(safe-area-inset-bottom))' }}>
          <div className="sheet-grabber" />

          {/* Header: tile, name, category, close */}
          <div className="flex items-center gap-3.5 mb-4">
            <IconTile emoji={editingItem.category_emoji} name={editingItem.category_name} size={48} />
            <div className="flex-1 min-w-0 flex flex-col gap-0.5">
              <span className="text-[20px] font-extrabold tracking-[-0.03em] truncate">{editingItem.name}</span>
              <span className="text-[13px] text-[var(--color-label-2)]">
                {editingItem.category_name ? translateCategoryName(editingItem.category_name, t) : ''}
              </span>
            </div>
            <button onClick={() => setEditingItem(null)} aria-label={t('common.close')} className="hbtn shrink-0">
              <Xmark size={16} />
            </button>
          </div>

          {/* Stat tiles */}
          <div className="grid grid-cols-3 gap-2 mb-4">
            <div className="rounded-[16px] bg-[var(--color-fill)] p-3 flex flex-col gap-0.5">
              <span className="text-[17px] font-extrabold tracking-[-0.02em]">
                {stock && stock.quantity > 0 ? `${stock.quantity}${stock.unit ? ` ${stock.unit}` : ''}` : '–'}
              </span>
              <span className="text-[12px] text-[var(--color-label-2)]">{t('search.atHome')}</span>
            </div>
            <div className="rounded-[16px] bg-[var(--color-fill)] p-3 flex flex-col gap-0.5">
              <span className="text-[17px] font-extrabold tracking-[-0.02em]">
                {editingItem.price && editingItem.price > 0 ? money(editingItem.price) : '–'}
              </span>
              <span className="text-[12px] text-[var(--color-label-2)]">{t('search.lastPrice')}</span>
            </div>
            <div className="rounded-[16px] bg-[var(--color-fill)] p-3 flex flex-col gap-0.5">
              <span className="text-[17px] font-extrabold tracking-[-0.02em]">
                {editingItem.bought_count != null ? `${editingItem.bought_count}×` : '–'}
              </span>
              <span className="text-[12px] text-[var(--color-label-2)]">{t('search.bought')}</span>
            </div>
          </div>

          {/* Lists the item is on, with the existing remove-from-list action */}
          {editingItem.lists.length > 0 && (
            <div className="flex flex-col gap-2 mb-4">
              {editingItem.lists.map((l) => (
                <div key={l.item_id} className="flex items-center gap-3 rounded-[16px] bg-[var(--color-fill)] py-2.5 pl-3.5 pr-2.5">
                  <CartShopping size={17} className="text-[var(--color-tint)] shrink-0" />
                  <span className="flex-1 min-w-0 text-[15px] font-semibold truncate">
                    {t('search.onListNamed', { list: l.list_name })}
                  </span>
                  <button
                    onClick={() => deleteItemMutation.mutate({ listId: l.list_id, itemId: l.item_id })}
                    disabled={deleteItemMutation.isPending}
                    className="h-9 px-3 rounded-[12px] text-[13px] font-bold text-[var(--color-label-2)] shrink-0">
                    {t('search.removeFromList')}
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="grp mb-4">
            <div className="field">
              <label>{t('search.name')}</label>
              <input type="text" value={editName} onChange={(e) => setEditName(e.target.value)} />
            </div>
            <div className="h-px bg-[var(--color-separator)] mx-4" />
            <div className="field">
              <label>{t('search.description')}</label>
              <input type="text" value={editDesc} onChange={(e) => setEditDesc(e.target.value)} placeholder={t('search.descriptionPlaceholder')} />
            </div>
            <div className="h-px bg-[var(--color-separator)] mx-4" />
            <div className="field">
              <label>{t('addItem.store')}</label>
              <select value={editStoreId || ''} onChange={(e) => setEditStoreId(e.target.value || null)}>
                <option value="">{t('addItem.noStore')}</option>
                {stores.map((s: { id: string; name: string }) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <div className="h-px bg-[var(--color-separator)] mx-4" />
            <div className="field">
              <label>{t('addItem.price')}</label>
              <input type="number" value={editPrice || ''} onChange={(e) => setEditPrice(Number(e.target.value))} min={0} step={0.01} placeholder="0.00" />
            </div>
          </div>

          <label className="lbl">{t('addItem.category')}</label>
          <div className="flex gap-1.5 flex-wrap mb-4">
            {categories.map((c) => (
              <button key={c.id} onClick={() => setEditCategoryId(editCategoryId === c.id ? null : c.id)}
                className={`chip ${editCategoryId === c.id ? 'on' : ''}`}>
                <CategoryGlyph emoji={c.emoji} name={c.name} size={14} />
                {translateCategoryName(c.name, t)}
              </button>
            ))}
          </div>

          <div className="flex gap-2">
            <button onClick={() => { if (editingItem.history_id) deleteHistoryMutation.mutate(editingItem.history_id); }}
              disabled={deleteHistoryMutation.isPending}
              aria-label={t('search.deleteItem')}
              className="w-[54px] h-[54px] rounded-[18px] bg-[var(--color-fill)] text-[var(--color-warn)] flex items-center justify-center shrink-0">
              <Trash size={19} />
            </button>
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
              className="cta flex-1">
              {editItemMutation.isPending ? t('search.saving') : t('search.saveChanges')}
            </button>
          </div>
      </Modal>
    );
  }

  // One catalog row: tone tile, name, trailing add/check button.
  // Render helpers are called as functions, not mounted as components: a
  // component defined inside the page is a new type on every render, which
  // remounted every row (and replayed the entrance fade) on any state change.
  function itemRow(item: SearchItem) {
    const onList = item.lists.length > 0;
    const row = (
      <div className="row" key={item.history_id ? undefined : item.name} {...(item.history_id ? pressable(() => openEditModal(item)) : {})}>
        <IconTile emoji={item.category_emoji} name={item.category_name} size={32} />
        <span className="flex-1 min-w-0 text-[16px] font-semibold truncate">{item.name}</span>
        <button
          onClick={(e) => { e.stopPropagation(); openAddModal({ name: item.name, category_id: item.category_id ?? undefined }); }}
          aria-label={onList ? t('search.onList') : t('search.addToListTitle')}
          aria-pressed={onList}
          className={`w-9 h-9 rounded-[12px] flex items-center justify-center shrink-0
            ${onList ? 'bg-[var(--color-brand)] text-white' : 'bg-[var(--color-fill)] text-[var(--color-tint)]'}`}>
          {onList ? <Check size={16} /> : <Plus size={16} />}
        </button>
      </div>
    );
    return item.history_id ? (
      <SwipeToDelete key={item.name} onDelete={() => deleteWithUndo({ id: item.history_id!, message: t('undo.historyDeleted', { name: item.name }), onCommit: () => deleteHistoryMutation.mutate(item.history_id!) })}>
        {row}
      </SwipeToDelete>
    ) : row;
  }

  function newItemCard({ categoryId, heading }: { categoryId: string | null; heading: string }) {
    return (
      <div className="bg-[var(--color-warm-100)] border border-[var(--color-separator)] rounded-[22px] p-4 flex flex-col gap-3">
        <span className="lbl m-0">{heading}</span>
        <input type="text" placeholder={t('search.itemNamePlaceholder')} value={newItemName}
          onChange={(e) => setNewItemName(e.target.value)}
          className="input"
          autoFocus />
        <input type="text" placeholder={t('search.descOptional')} value={newItemDesc}
          onChange={(e) => setNewItemDesc(e.target.value)}
          className="input" />
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="lbl">{t('addItem.store')}</label>
            <select value={newItemStoreId || ''} onChange={(e) => setNewItemStoreId(e.target.value || null)}
              className="input">
              <option value="">{t('addItem.noStore')}</option>
              {stores.map((s: { id: string; name: string }) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div>
            <label className="lbl">{t('addItem.price')}</label>
            <input type="number" value={newItemPrice || ''} onChange={(e) => setNewItemPrice(Number(e.target.value))} min={0} step={0.01}
              className="input text-center" />
          </div>
        </div>
        {!categoryId && (
          <>
            <label className="lbl">{t('addItem.category')}</label>
            <div className="flex gap-1.5 flex-wrap">
              {categories.map((c) => (
                <button key={c.id} onClick={() => setNewItemCategoryId(newItemCategoryId === c.id ? null : c.id)}
                  className={`chip ${newItemCategoryId === c.id ? 'on' : ''}`}>
                  <CategoryGlyph emoji={c.emoji} name={c.name} size={14} />
                  {translateCategoryName(c.name, t)}
                </button>
              ))}
            </div>
          </>
        )}
        <button onClick={() => {
            if (newItemName.trim()) {
              saveItemMutation.mutate({ name: newItemName.trim(), description: newItemDesc.trim() || undefined, category_id: categoryId ?? newItemCategoryId ?? undefined, store_id: newItemStoreId || undefined, price: newItemPrice || undefined });
            }
          }}
          disabled={!newItemName.trim() || saveItemMutation.isPending}
          className="cta">
          {saveItemMutation.isPending ? t('search.saving') : t('search.saveItem')}
        </button>
        <div className="flex gap-2">
          <button onClick={() => {
              if (newItemName.trim()) {
                openAddModal({ name: newItemName.trim(), category_id: categoryId ?? newItemCategoryId ?? undefined });
              }
            }}
            disabled={!newItemName.trim()}
            className="gbtn flex-1">
            {t('search.saveAndAddToList')}
          </button>
          <button onClick={() => { setShowNewItemForm(false); setNewItemName(''); setNewItemDesc(''); setNewItemPrice(0); setNewItemStoreId(null); setNewItemCategoryId(null); }}
            className="gbtn flex-1">
            {t('search.cancel')}
          </button>
        </div>
      </div>
    );
  }

  // Category detail view
  if (selectedCategory) {
    return (
      <ViewTransition viewKey={selectedCategory.id}>
      <div className="flex flex-col h-lvh bg-warm-50 relative">
      <PageHeader
        title={translateCategoryName(selectedCategory.name, t)}
        back={{ label: t('search.items'), onClick: () => { setSelectedCategory(null); setShowNewItemForm(false); setNewItemName(''); } }}
        actions={
          <button onClick={() => { setEditingCat(selectedCategory); setEditCatName(selectedCategory.name); setEditCatEmoji(selectedCategory.emoji); }}
            className="hbtn" aria-label={t('common.edit')}>
            <Pen3 size={18} />
          </button>
        }
      />
        <div className="flex-1 overflow-y-auto px-4 pt-2 pb-tabbar scroll-container flex flex-col gap-3">
          {/* New item form */}
          {showNewItemForm && (
            newItemCard({ categoryId: selectedCategory.id,
              heading: t('search.newItemFor', { category: translateCategoryName(selectedCategory.name, t) }) })
          )}

          {categoryItems.length > 0 ? (
            <>
              <p className="sh">{t('search.items')} · {categoryItems.length}</p>
              <div className="grp">
                {categoryItems.filter((item) => !item.history_id || !isPendingDelete(item.history_id)).map((item) => itemRow(item))}
              </div>
            </>
          ) : !showNewItemForm ? (
            <div className="text-center py-12">
              <div className="text-4xl mb-3">{selectedCategory.emoji}</div>
              <p className="text-muted text-sm">{t('search.noItemsInCategory', { category: selectedCategory.name })}</p>
              <button onClick={() => setShowNewItemForm(true)}
                className="cta max-w-[16rem] mx-auto mt-3">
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
    <div className="flex flex-col h-lvh bg-warm-50 relative">
      <PageHeader
        title={t('search.title')}
        tag={String(allItems.length)}
        actions={
          <button onClick={() => setShowFilters(true)} aria-label={t('search.filters')}
            className="hbtn relative">
            <Sliders size={18} />
            {activeFilterCount > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-[var(--color-brand)] text-white text-[10px] font-bold flex items-center justify-center">
                {activeFilterCount}
              </span>
            )}
          </button>
        }
      />
      <div className="px-4 pt-2 pb-2 flex flex-col gap-2">
        <div className="search-pill">
          <Magnifier size={17} className="text-[var(--color-label-2)]" />
          <input type="text" placeholder={t('search.searchPlaceholder')} value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        {/* Active filters — individually removable, plus a reset-all chip */}
        {filtersActive && (
          <div className="flex gap-1.5 flex-wrap">
            {filterUnits.map((u) => (
              <button key={u} onClick={() => setFilterUnits(filterUnits.filter((x) => x !== u))}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--color-brand)] text-white text-[11px] font-semibold">
                {u} <Xmark size={11} />
              </button>
            ))}
            {filterStock !== 'all' && (
              <button onClick={() => setFilterStock('all')}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--color-brand)] text-white text-[11px] font-semibold">
                {t(filterStock === 'in' ? 'search.stockIn' : filterStock === 'low' ? 'search.stockLow' : 'search.stockOut')} <Xmark size={11} />
              </button>
            )}
            {(qtyMin !== null || qtyMax !== null) && (
              <button onClick={() => { setFilterQtyMin(''); setFilterQtyMax(''); }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--color-brand)] text-white text-[11px] font-semibold">
                {t('search.filterQty')}: {qtyMin ?? 0}–{qtyMax ?? '∞'} <Xmark size={11} />
              </button>
            )}
            <button onClick={resetFilters}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-warm-100 text-muted text-[11px] font-semibold">
              {t('search.resetFilters')}
            </button>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-4 pt-1 pb-tabbar scroll-container flex flex-col gap-3">
        {query.length > 0 && filteredResults.length > 0 ? (
          <>
            <p className="sh">{t('search.results')} · {filteredResults.length}</p>
            <div className="grp">
              {filteredResults.filter((item) => !item.history_id || !isPendingDelete(item.history_id)).map((item) => itemRow(item))}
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
            {showNewItemForm && newItemCard({ categoryId: null, heading: t('search.newItem') })}

            {/* New category form */}
            {showNewCat && (
              <div className="bg-[var(--color-warm-100)] border border-[var(--color-separator)] rounded-[22px] p-4 flex flex-col gap-3">
                <span className="lbl m-0">{t('search.newCategory')}</span>
                <div className="flex gap-1.5 flex-wrap">
                  {CATEGORY_EMOJIS.map((e) => (
                    <button key={e} onClick={() => setNewCatEmoji(e)}
                      className={`w-9 h-9 rounded-lg text-base flex items-center justify-center transition-all
                        ${newCatEmoji === e ? 'bg-[var(--color-brand)] text-white' : 'bg-[var(--color-fill)]'}`}>
                      {e}
                    </button>
                  ))}
                </div>
                <input type="text" placeholder={t('search.categoryNamePlaceholder')} value={newCatName}
                  onChange={(e) => setNewCatName(e.target.value)}
                  className="input" />
                <div className="flex gap-2">
                  <button onClick={() => { if (newCatName.trim() && newCatEmoji) createCatMutation.mutate(); }}
                    disabled={!newCatName.trim() || !newCatEmoji || createCatMutation.isPending}
                    className="cta flex-1">
                    {createCatMutation.isPending ? t('search.saving') : t('search.create')}
                  </button>
                  <button onClick={() => { setShowNewCat(false); setNewCatName(''); setNewCatEmoji(''); }}
                    className="gbtn flex-1">
                    {t('search.cancel')}
                  </button>
                </div>
              </div>
            )}

            {/* Category chip strip — "All" plus one chip per category */}
            {categories.length > 0 && (
              <div className="flex gap-1.5 overflow-x-auto no-scrollbar -mx-4 px-4">
                <span className="chip on flex-shrink-0">{t('search.all')}</span>
                {categories.map((cat) => {
                  const tone = resolveTone(cat.emoji, cat.name);
                  return (
                    <button key={cat.id} onClick={() => setSelectedCategory(cat)}
                      className="chip flex-shrink-0 text-[var(--color-label)]">
                      <span className="flex" style={{ color: `var(--cat-${tone}-fg)` }}>
                        <CategoryGlyph emoji={cat.emoji} name={cat.name} size={14} />
                      </span>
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
                <div className="grp stagger-in">
                  {filteredAll.filter((item) => !item.history_id || !isPendingDelete(item.history_id)).map((item) => itemRow(item))}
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
        <Modal align="end" onClose={() => setShowFilters(false)}
          className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet"
          style={{ paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))' }}>
            <div className="sheet-grabber" />
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-semibold text-forest-500">{t('search.filters')}</h3>
              <button onClick={() => setShowFilters(false)} aria-label={t('common.cancel')} className="hbtn">
                <Xmark size={16} />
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
                className="gbtn flex-1">
                {t('search.resetFilters')}
              </button>
              <button onClick={() => setShowFilters(false)} className="cta flex-1">
                {t('addItem.done')}
              </button>
            </div>
        </Modal>
      )}
      {showCreateChoice && (
        <Modal align="end" onClose={() => setShowCreateChoice(false)}
          className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet"
          style={{ paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))' }}>
            <div className="sheet-grabber" />
            <h3 className="text-lg font-bold text-forest-500 mb-3">{t('search.createWhat')}</h3>
            <div className="space-y-2 mb-3">
              <button
                onClick={() => { setShowCreateChoice(false); setShowNewCat(true); }}
                className="w-full flex items-center gap-3 p-3.5 rounded-2xl bg-[var(--color-fill)] text-left">
                <span className="text-xl">🏷️</span>
                <div className="flex-1">
                  <div className="text-[15px] font-bold text-forest-500">{t('search.newCategory')}</div>
                  <div className="text-xs text-muted">{t('search.newCategoryDesc')}</div>
                </div>
              </button>
              <button
                onClick={() => { setShowCreateChoice(false); setShowNewItemForm(true); }}
                className="w-full flex items-center gap-3 p-3.5 rounded-2xl bg-[var(--color-fill)] text-left">
                <span className="text-xl">📦</span>
                <div className="flex-1">
                  <div className="text-[15px] font-bold text-forest-500">{t('search.newItem')}</div>
                  <div className="text-xs text-muted">{t('search.newItemDesc')}</div>
                </div>
              </button>
            </div>
            <button onClick={() => setShowCreateChoice(false)}
              className="gbtn">
              {t('search.cancel')}
            </button>
        </Modal>
      )}
      <Fab onClick={() => setShowCreateChoice(true)} label={t('fab.newCatalogItem')} />
      <TabBar />
    </div>
    </ViewTransition>
  );
}

import { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Play, X, Search, Minus } from 'lucide-react';
import { api } from '../lib/api';
import Fab from '../components/Fab';
import Modal from '../components/Modal';
import { pressable } from '../lib/a11y';
import { IconTile } from '../lib/icons';
import { useI18n } from '../i18n/I18nContext';
import SwipeToDelete from '../components/SwipeToDelete';
import PageHeader from '../components/PageHeader';
import { translateCategoryName } from '../lib/categoryNames';

type LocalItem = { name: string; quantity: number; unit?: string; category_id?: string; category_name?: string; category_emoji?: string };

export default function TemplateDetail() {
  const { t } = useI18n();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [showAddItem, setShowAddItem] = useState(false);
  const [addTab, setAddTab] = useState<'existing' | 'new'>('existing');
  const [itemName, setItemName] = useState('');
  const [itemQty, setItemQty] = useState('1');
  const [itemUnit, setItemUnit] = useState('');
  const [existingSearch, setExistingSearch] = useState('');
  const [editingQtyIdx, setEditingQtyIdx] = useState<number | null>(null);
  const [editQtyVal, setEditQtyVal] = useState('');

  // Local items state — the source of truth for the UI
  const [localItems, setLocalItems] = useState<LocalItem[] | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const localItemsRef = useRef<LocalItem[] | null>(null);
  // True while local edits haven't been saved yet — server refetches must not
  // clobber them.
  const dirtyRef = useRef(false);

  const { data: templates = [] } = useQuery({ queryKey: ['templates'], queryFn: api.getTemplates });
  const template = templates.find((t) => t.id === id);

  const { data: historyItems = [] } = useQuery({
    queryKey: ['searchItems', ''],
    queryFn: () => api.searchItems({}),
  });

  // Sync server data into local state on first load / after refetch (only if no pending local edits)
  useEffect(() => {
    if (template && (localItems === null || !dirtyRef.current)) {
      const mapped = template.items.map((i) => ({
        name: i.name, quantity: i.quantity, unit: i.unit ?? undefined,
        category_id: i.category_id ?? undefined, category_name: i.category_name ?? undefined, category_emoji: i.category_emoji ?? undefined,
      }));
      // Skip no-op updates — the effect deps include localItems, so an
      // unconditional setState would loop forever.
      if (JSON.stringify(mapped) !== JSON.stringify(localItems)) {
        setLocalItems(mapped);
      }
    }
  }, [template, localItems]);

  const saveMutation = useMutation({
    mutationFn: (items: LocalItem[]) =>
      api.updateTemplate(id!, { items: items.map((i) => ({ name: i.name, quantity: i.quantity, unit: i.unit, category_id: i.category_id })) }),
    onSuccess: (_res, savedItems) => {
      qc.invalidateQueries({ queryKey: ['templates'] });
      // Only clean if nothing was edited while this save was in flight;
      // otherwise the refetch would overwrite the newer local edits.
      if (localItemsRef.current === savedItems) dirtyRef.current = false;
    },
  });

  // Debounced save: saves 500ms after the last change
  const scheduleSave = useCallback((items: LocalItem[]) => {
    dirtyRef.current = true;
    localItemsRef.current = items;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      if (localItemsRef.current) saveMutation.mutate(localItemsRef.current);
    }, 500);
  }, [saveMutation]);

  // Save immediately (for add/remove)
  function saveNow(items: LocalItem[]) {
    dirtyRef.current = true;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    localItemsRef.current = items;
    saveMutation.mutate(items);
  }

  const createListMutation = useMutation({
    mutationFn: () => api.createListFromTemplate(id!),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ['lists'] });
      navigate(`/lists/${data.id}`);
    },
  });

  const items = localItems ?? [];

  function addItem() {
    if (!itemName.trim()) return;
    const updated = [...items, { name: itemName.trim(), quantity: Number(itemQty) || 1, unit: itemUnit || undefined }];
    setLocalItems(updated);
    saveNow(updated);
    setItemName('');
    setItemQty('1');
    setItemUnit('');
    setShowAddItem(false);
  }

  function addExistingItem(item: { name: string; category_id?: string | null; category_emoji?: string | null }) {
    if (items.some((i) => i.name.toLowerCase() === item.name.toLowerCase())) return;
    const updated = [...items, { name: item.name, quantity: 1, category_id: item.category_id ?? undefined, category_emoji: item.category_emoji ?? undefined }];
    setLocalItems(updated);
    saveNow(updated);
  }

  function removeItem(index: number) {
    const updated = items.filter((_, i) => i !== index);
    setLocalItems(updated);
    saveNow(updated);
  }

  function changeQty(index: number, delta: number) {
    const updated = items.map((item, i) =>
      i === index ? { ...item, quantity: Math.max(1, item.quantity + delta) } : item
    );
    setLocalItems(updated);
    scheduleSave(updated);
  }

  function commitQtyEdit(index: number) {
    const val = Math.max(1, Number(editQtyVal) || 1);
    const updated = items.map((item, i) =>
      i === index ? { ...item, quantity: val } : item
    );
    setLocalItems(updated);
    saveNow(updated);
    setEditingQtyIdx(null);
  }

  if (!template && localItems === null) {
    return <div className="flex items-center justify-center h-screen bg-warm-50 text-muted">{t('home.loading')}</div>;
  }

  const templateNames = new Set(items.map((i) => i.name.toLowerCase()));
  const filteredHistory = historyItems.filter((item) => {
    if (templateNames.has(item.name.toLowerCase())) return false;
    if (existingSearch && !item.name.toLowerCase().includes(existingSearch.toLowerCase())) return false;
    return true;
  });

  // Group items by category
  const grouped: Record<string, { category: { id: string; name: string; emoji: string }; items: Array<LocalItem & { _idx: number }> }> = {};
  items.forEach((item, idx) => {
    const catId = item.category_id || '_uncategorized';
    if (!grouped[catId]) {
      grouped[catId] = {
        category: {
          id: catId,
          name: item.category_name || t('stock.other'),
          emoji: item.category_emoji || '🛒',
        },
        items: [],
      };
    }
    grouped[catId].items.push({ ...item, _idx: idx });
  });

  const tplName = template?.name ?? '';
  const tplEmoji = template?.emoji ?? '📋';

  return (
    <div className="flex flex-col h-lvh bg-warm-50 relative">
      <PageHeader
        title={<><span className="mr-2">{tplEmoji}</span>{tplName}</>}
        sub={t(items.length === 1 ? 'templates.itemCount' : 'templates.itemsCount', { count: String(items.length) })}
        back={{ label: t('templates.back'), onClick: () => navigate('/templates') }}
        backActions={
          <>
            <button onClick={() => createListMutation.mutate()} className="hbtn">
              <Play size={15} strokeWidth={2} />
            </button>
          </>
        }
      />

      <div className="flex-1 overflow-y-auto px-3.5 pt-1 pb-32 scroll-container">
        {items.length === 0 && (
          <div className="text-center py-12">
            <p className="text-muted text-sm mb-4">{t('templates.noItems')}</p>
            <button onClick={() => { setShowAddItem(true); setAddTab('existing'); }} className="cta max-w-[16rem] mx-auto">
              {t('templates.addItem')}
            </button>
          </div>
        )}

        {Object.values(grouped).map((group) => (
          <div key={group.category.id}>
            <p className="sh">{group.category.emoji} {translateCategoryName(group.category.name, t)}</p>
            <div className="grp">
              {group.items.map((item) => (
                <SwipeToDelete key={`${item.name}-${item._idx}`} onDelete={() => removeItem(item._idx)}>
                  <div className="row">
                    <div className="nm"><div className="t">{item.name}</div></div>
                    <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                      <button onClick={() => changeQty(item._idx, -1)}
                        aria-label={t('common.decrease')}
                        className="w-6 h-6 rounded-full flex items-center justify-center text-[var(--color-label-2)] hover:bg-[var(--color-fill)]">
                        <Minus size={11} strokeWidth={2.2} />
                      </button>
                      {editingQtyIdx === item._idx ? (
                        <input
                          type="number" value={editQtyVal}
                          onChange={(e) => setEditQtyVal(e.target.value)}
                          onBlur={() => commitQtyEdit(item._idx)}
                          onKeyDown={(e) => { if (e.key === 'Enter') commitQtyEdit(item._idx); }}
                          className="w-10 text-center text-[14px] font-medium text-forest-500 bg-[var(--color-fill)] rounded-md py-0.5 outline-none"
                          autoFocus
                        />
                      ) : (
                        <button onClick={() => { setEditingQtyIdx(item._idx); setEditQtyVal(String(item.quantity)); }}
                          className="min-w-[1.5rem] text-center text-[14px] font-medium text-[var(--color-label)] py-0.5"
                          style={{ fontFeatureSettings: '"tnum"' }}>
                          {item.quantity}
                        </button>
                      )}
                      <button onClick={() => changeQty(item._idx, 1)}
                        aria-label={t('common.increase')}
                        className="w-6 h-6 rounded-full flex items-center justify-center text-forest-500 hover:bg-[var(--color-tint-soft)]">
                        <Plus size={11} strokeWidth={2.2} />
                      </button>
                      <span className="text-[12px] text-[var(--color-label-2)] ml-1 min-w-[2rem]">{item.unit || 'pcs'}</span>
                    </div>
                  </div>
                </SwipeToDelete>
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Add item modal */}
      <Fab onClick={() => { setShowAddItem(true); setAddTab('existing'); setExistingSearch(''); }} label={t('fab.addItem')} aboveTabBar={false} />

      {showAddItem && (
        <Modal align="end" onClose={() => setShowAddItem(false)} className="bg-white rounded-t-3xl p-5 w-full max-w-lg max-h-[75dvh] flex flex-col modal-sheet">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-semibold text-forest-500">{t('templates.addItem')}</h3>
              <button onClick={() => setShowAddItem(false)} aria-label={t('common.close')}><X size={20} className="text-muted" /></button>
            </div>

            <div className="seg mb-3">
              <button className={addTab === 'existing' ? 'on' : ''} onClick={() => setAddTab('existing')}>{t('stock.tabExisting')}</button>
              <button className={addTab === 'new' ? 'on' : ''} onClick={() => setAddTab('new')}>{t('stock.tabNew')}</button>
            </div>

            {addTab === 'existing' ? (
              <div className="flex-1 overflow-y-auto min-h-0">
                <div className="search-pill mb-3">
                  <Search size={14} className="text-[var(--color-label-2)]" strokeWidth={1.8} />
                  <input type="text" value={existingSearch} onChange={(e) => setExistingSearch(e.target.value)}
                    placeholder={t('stock.searchExisting')} />
                </div>

                <div className="grp">
                  {filteredHistory.map((item) => (
                    <div key={item.name} className="row" {...pressable(() => addExistingItem(item))}>
                      <IconTile emoji={item.category_emoji} name={item.category_name} size={40} />
                      <div className="nm"><div className="t">{item.name}</div></div>
                      <Plus size={14} className="text-forest-500" />
                    </div>
                  ))}
                  {filteredHistory.length === 0 && (
                    <p className="text-center text-muted text-sm py-6 px-4">{t('stock.noExisting')}</p>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="grp">
                  <div className="field">
                    <label>{t('templates.itemNamePlaceholder')}</label>
                    <input type="text" value={itemName} onChange={(e) => setItemName(e.target.value)} autoFocus />
                  </div>
                  <div className="h-px bg-[var(--color-separator)] mx-3.5" />
                  <div className="flex">
                    <div className="field flex-1">
                      <label>{t('addItem.qty')}</label>
                      <input type="number" value={itemQty} onChange={(e) => setItemQty(e.target.value)} min={1} />
                    </div>
                    <div className="w-px bg-[var(--color-separator)] my-3" />
                    <div className="field flex-1">
                      <label>{t('addItem.unit')}</label>
                      <input type="text" value={itemUnit} onChange={(e) => setItemUnit(e.target.value)} placeholder={t('templates.unitPlaceholder')} />
                    </div>
                  </div>
                </div>
                <button onClick={addItem} disabled={!itemName.trim()} className="cta">
                  {t('templates.addItem')}
                </button>
              </div>
            )}
        </Modal>
      )}
    </div>
  );
}

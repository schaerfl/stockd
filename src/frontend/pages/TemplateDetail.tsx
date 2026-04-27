import { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, Plus, Play, X, Search, Minus } from 'lucide-react';
import { api } from '../lib/api';
import { useI18n } from '../i18n/I18nContext';
import SwipeToDelete from '../components/SwipeToDelete';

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

  const { data: templates = [] } = useQuery({ queryKey: ['templates'], queryFn: api.getTemplates });
  const template = templates.find((t) => t.id === id);

  const { data: historyItems = [] } = useQuery({
    queryKey: ['searchItems', ''],
    queryFn: () => api.searchItems({}),
  });

  // Sync server data into local state on first load / after refetch (only if no pending local edits)
  useEffect(() => {
    if (template && localItems === null) {
      setLocalItems(template.items.map((i) => ({
        name: i.name, quantity: i.quantity, unit: i.unit ?? undefined,
        category_id: i.category_id ?? undefined, category_name: i.category_name ?? undefined, category_emoji: i.category_emoji ?? undefined,
      })));
    }
  }, [template, localItems]);

  const saveMutation = useMutation({
    mutationFn: (items: LocalItem[]) =>
      api.updateTemplate(id!, { items: items.map((i) => ({ name: i.name, quantity: i.quantity, unit: i.unit, category_id: i.category_id })) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['templates'] }),
  });

  // Debounced save: saves 500ms after the last change
  const scheduleSave = useCallback((items: LocalItem[]) => {
    localItemsRef.current = items;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      if (localItemsRef.current) saveMutation.mutate(localItemsRef.current);
    }, 500);
  }, [saveMutation]);

  // Save immediately (for add/remove)
  function saveNow(items: LocalItem[]) {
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
    <div className="flex flex-col h-lvh bg-warm-50">
      <div className="bg-forest-500 px-4 pb-4" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
        <div className="flex items-center justify-between mb-1">
          <button onClick={() => navigate('/templates')} className="flex items-center gap-1 text-white/80 text-sm font-bold">
            <ChevronLeft size={14} /> {t('templates.back')}
          </button>
          <div className="flex gap-2">
            <button onClick={() => { setShowAddItem(true); setAddTab('existing'); setExistingSearch(''); }}
              className="w-9 h-9 rounded-full bg-white/15 flex items-center justify-center">
              <Plus size={15} className="text-white" strokeWidth={2.5} />
            </button>
            <button onClick={() => createListMutation.mutate()}
              className="w-9 h-9 rounded-full bg-white/15 flex items-center justify-center">
              <Play size={14} className="text-white" />
            </button>
          </div>
        </div>
        <h1 className="text-xl font-bold text-white">{tplEmoji} {tplName}</h1>
        <p className="text-white/45 text-xs mt-0.5">
          {t('templates.itemCount', { count: String(items.length) })}
        </p>
      </div>

      <div className="flex-1 overflow-y-auto px-3.5 pt-1 pb-6">
        {items.length === 0 && (
          <div className="text-center py-12">
            <p className="text-muted text-sm">{t('templates.noItems')}</p>
            <button onClick={() => { setShowAddItem(true); setAddTab('existing'); }}
              className="mt-3 px-5 py-2.5 bg-forest-500 text-white rounded-xl font-bold text-sm">
              {t('templates.addItem')}
            </button>
          </div>
        )}

        {Object.values(grouped).map((group) => (
          <div key={group.category.id}>
            <p className="text-[11px] font-bold tracking-wider uppercase text-forest-500 mt-3.5 mb-1.5">
              {group.category.emoji} {group.category.name}
            </p>
            <div className="bg-white rounded-2xl border border-forest-500/7 overflow-hidden">
              {group.items.map((item, i) => (
                <SwipeToDelete key={`${item.name}-${item._idx}`} onDelete={() => removeItem(item._idx)}>
                  <div className={`flex items-center gap-3 px-3.5 py-3 ${i < group.items.length - 1 ? 'border-b border-forest-500/7' : ''}`}>
                    <span className="flex-1 text-[15px] text-forest-500 min-w-0 truncate">{item.name}</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => changeQty(item._idx, -1)}
                        className="w-7 h-7 rounded-lg bg-warm-100 flex items-center justify-center">
                        <Minus size={12} className="text-forest-500" />
                      </button>
                      {editingQtyIdx === item._idx ? (
                        <input
                          type="number"
                          value={editQtyVal}
                          onChange={(e) => setEditQtyVal(e.target.value)}
                          onBlur={() => commitQtyEdit(item._idx)}
                          onKeyDown={(e) => { if (e.key === 'Enter') commitQtyEdit(item._idx); }}
                          className="w-12 text-center text-[15px] font-semibold text-forest-500 bg-warm-50 rounded-lg py-0.5 outline-none border border-forest-500/20"
                          autoFocus
                        />
                      ) : (
                        <button
                          onClick={() => { setEditingQtyIdx(item._idx); setEditQtyVal(String(item.quantity)); }}
                          className="w-12 text-center text-[15px] font-semibold text-forest-500 py-0.5">
                          {item.quantity}
                        </button>
                      )}
                      <button
                        onClick={() => changeQty(item._idx, 1)}
                        className="w-7 h-7 rounded-lg bg-forest-50 flex items-center justify-center">
                        <Plus size={12} className="text-forest-500" />
                      </button>
                      <span className="text-xs text-muted w-8">{item.unit || 'pcs'}</span>
                    </div>
                  </div>
                </SwipeToDelete>
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Add item modal */}
      {showAddItem && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 modal-backdrop" onClick={() => setShowAddItem(false)}>
          <div className="bg-white rounded-t-3xl p-5 w-full max-w-lg max-h-[75dvh] flex flex-col modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-bold text-forest-500">{t('templates.addItem')}</h3>
              <button onClick={() => setShowAddItem(false)}>
                <X size={20} className="text-muted" />
              </button>
            </div>

            {/* Tabs */}
            <div className="flex gap-1 bg-warm-50 rounded-xl p-1 mb-3">
              <button onClick={() => setAddTab('existing')}
                className={`flex-1 py-2 rounded-lg text-[13px] font-semibold transition-all
                  ${addTab === 'existing' ? 'bg-white text-forest-500 shadow-sm' : 'text-muted'}`}>
                {t('stock.tabExisting')}
              </button>
              <button onClick={() => setAddTab('new')}
                className={`flex-1 py-2 rounded-lg text-[13px] font-semibold transition-all
                  ${addTab === 'new' ? 'bg-white text-forest-500 shadow-sm' : 'text-muted'}`}>
                {t('stock.tabNew')}
              </button>
            </div>

            {addTab === 'existing' ? (
              <div className="flex-1 overflow-y-auto min-h-0">
                <div className="flex items-center gap-2 bg-warm-50 rounded-xl px-3 py-2 mb-3">
                  <Search size={14} className="text-muted" />
                  <input type="text" value={existingSearch} onChange={(e) => setExistingSearch(e.target.value)}
                    placeholder={t('stock.searchExisting')}
                    className="bg-transparent text-[14px] text-forest-500 placeholder:text-muted/50 outline-none flex-1" />
                </div>

                <div className="space-y-1">
                  {filteredHistory.map((item) => (
                    <button key={item.name}
                      onClick={() => addExistingItem(item)}
                      className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl bg-warm-50 text-left active:scale-[0.98] transition-transform">
                      <div className="w-8 h-8 rounded-lg bg-forest-50 flex items-center justify-center text-sm shrink-0">
                        {item.category_emoji || '🛒'}
                      </div>
                      <span className="flex-1 text-[14px] text-forest-500 font-medium">{item.name}</span>
                      <span className="text-forest-500 text-[13px] font-bold">+ Add</span>
                    </button>
                  ))}
                  {filteredHistory.length === 0 && (
                    <p className="text-center text-muted text-sm py-6">{t('stock.noExisting')}</p>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <input type="text" value={itemName} onChange={(e) => setItemName(e.target.value)}
                  placeholder={t('templates.itemNamePlaceholder')}
                  autoFocus
                  className="w-full px-3 py-2.5 rounded-xl bg-warm-50 border border-forest-500/10 text-[15px] text-forest-500" />
                <div className="flex gap-2">
                  <input type="number" value={itemQty} onChange={(e) => setItemQty(e.target.value)}
                    min={1} className="w-20 px-3 py-2.5 rounded-xl bg-warm-50 border border-forest-500/10 text-[15px] text-forest-500" />
                  <input type="text" value={itemUnit} onChange={(e) => setItemUnit(e.target.value)}
                    placeholder={t('templates.unitPlaceholder')}
                    className="flex-1 px-3 py-2.5 rounded-xl bg-warm-50 border border-forest-500/10 text-[15px] text-forest-500" />
                </div>
                <button onClick={addItem} disabled={!itemName.trim()}
                  className="w-full py-3 rounded-xl bg-forest-500 text-white font-bold text-sm disabled:opacity-50">
                  {t('templates.addItem')}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

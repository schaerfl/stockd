import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Minus, Plus, X } from 'lucide-react';
import { api } from '../lib/api';
import TabBar from '../components/TabBar';
import SwipeToDelete from '../components/SwipeToDelete';
import { useI18n } from '../i18n/I18nContext';

type StockItem = {
  id: string;
  name: string;
  quantity: number;
  unit: string | null;
  category_id: string | null;
  category_name: string | null;
  category_emoji: string | null;
};

export default function Stock() {
  const qc = useQueryClient();
  const { t } = useI18n();
  const [search, setSearch] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [addTab, setAddTab] = useState<'existing' | 'new'>('existing');
  const [existingSearch, setExistingSearch] = useState('');
  const [newName, setNewName] = useState('');
  const [newQty, setNewQty] = useState('1');
  const [newUnit, setNewUnit] = useState('');
  const [newCategoryId, setNewCategoryId] = useState<string | null>(null);
  const [editingQty, setEditingQty] = useState<string | null>(null);
  const [editQtyVal, setEditQtyVal] = useState('');

  const { data: stockItems = [], isLoading } = useQuery({
    queryKey: ['stock'],
    queryFn: api.getStock,
  });

  const { data: categories = [] } = useQuery({
    queryKey: ['categories'],
    queryFn: api.getCategories,
  });

  const { data: historyItems = [] } = useQuery({
    queryKey: ['searchItems', ''],
    queryFn: () => api.searchItems({}),
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, quantity }: { id: string; quantity: number }) =>
      api.updateStock(id, { quantity }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['stock'] }); },
  });

  const addMutation = useMutation({
    mutationFn: () => api.addStock({
      name: newName.trim(),
      quantity: Math.max(1, Number(newQty) || 1),
      unit: newUnit || undefined,
      category_id: newCategoryId || undefined,
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['stock'] });
      setShowAdd(false);
      setNewName('');
      setNewQty('1');
      setNewUnit('');
      setNewCategoryId(null);
    },
  });

  const addExistingMutation = useMutation({
    mutationFn: (item: { name: string; category_id?: string }) => api.addStock({
      name: item.name,
      quantity: 1,
      category_id: item.category_id,
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['stock'] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteStock(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['stock'] }); },
  });

  function commitQtyEdit(item: StockItem) {
    const val = Math.max(0, Number(editQtyVal) || 0);
    if (val !== item.quantity) {
      updateMutation.mutate({ id: item.id, quantity: val });
    }
    setEditingQty(null);
  }

  // Filter and group by category
  const filtered = search
    ? stockItems.filter((s) => s.name.toLowerCase().includes(search.toLowerCase()))
    : stockItems;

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

  return (
    <div className="has-tab-bar flex flex-col h-lvh bg-warm-50">
      <div className="bg-forest-500 px-4 pb-4" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
        <div className="flex items-center justify-between mb-2.5">
          <h1 className="text-xl font-bold text-white">{t('stock.title')}</h1>
          <button onClick={() => setShowAdd(true)}
            className="w-9 h-9 rounded-full bg-white/15 flex items-center justify-center">
            <Plus size={15} className="text-white" strokeWidth={2.5} />
          </button>
        </div>
        <div className="flex items-center gap-2 bg-white/10 rounded-xl px-3.5 py-2.5">
          <input type="text" placeholder={t('stock.searchPlaceholder')} value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="bg-transparent text-[15px] text-white placeholder:text-white/35 outline-none flex-1" />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-3.5 pt-1 pb-3">
        {isLoading && <div className="text-center text-muted py-8">{t('common.loading')}</div>}

        {Object.values(grouped).map((group) => (
          <div key={group.category.id}>
            <p className="text-[11px] font-bold tracking-wider uppercase text-forest-500 mt-3.5 mb-1.5">
              {group.category.emoji} {group.category.name}
            </p>
            <div className="bg-white rounded-2xl border border-forest-500/7 overflow-hidden">
              {group.items.map((item, i) => (
                <SwipeToDelete key={item.id} onDelete={() => deleteMutation.mutate(item.id)}>
                  <div className={`flex items-center gap-3 px-3.5 py-3 ${i < group.items.length - 1 ? 'border-b border-forest-500/7' : ''}`}>
                    <span className="flex-1 text-[15px] text-forest-500">{item.name}</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => updateMutation.mutate({ id: item.id, quantity: Math.max(0, item.quantity - 1) })}
                        className="w-7 h-7 rounded-lg bg-warm-100 flex items-center justify-center">
                        <Minus size={12} className="text-forest-500" />
                      </button>
                      {editingQty === item.id ? (
                        <input
                          type="number"
                          value={editQtyVal}
                          onChange={(e) => setEditQtyVal(e.target.value)}
                          onBlur={() => commitQtyEdit(item)}
                          onKeyDown={(e) => { if (e.key === 'Enter') commitQtyEdit(item); }}
                          className="w-12 text-center text-[15px] font-semibold text-forest-500 bg-warm-50 rounded-lg py-0.5 outline-none border border-forest-500/20"
                          autoFocus
                        />
                      ) : (
                        <button
                          onClick={() => { setEditingQty(item.id); setEditQtyVal(String(item.quantity)); }}
                          className="w-12 text-center text-[15px] font-semibold text-forest-500 py-0.5">
                          {item.quantity}
                        </button>
                      )}
                      <button
                        onClick={() => updateMutation.mutate({ id: item.id, quantity: item.quantity + 1 })}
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

        {!isLoading && filtered.length === 0 && !showAdd && (
          <div className="text-center py-12">
            <p className="text-muted text-sm">{t('stock.empty')}</p>
            <p className="text-muted text-xs mt-1">{t('stock.emptyHint')}</p>
            <button onClick={() => setShowAdd(true)}
              className="mt-3 px-5 py-2.5 bg-forest-500 text-white rounded-xl font-bold text-sm">
              {t('stock.addManual')}
            </button>
          </div>
        )}
      </div>

      {/* Add stock modal */}
      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 modal-backdrop" onClick={() => { setShowAdd(false); setExistingSearch(''); setAddTab('existing'); }}>
          <div className="bg-white rounded-t-3xl p-5 w-full max-w-lg max-h-[80vh] flex flex-col modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-bold text-forest-500">{t('stock.addTitle')}</h3>
              <button onClick={() => { setShowAdd(false); setExistingSearch(''); setAddTab('existing'); }}>
                <X size={20} className="text-muted" />
              </button>
            </div>

            {/* Tabs */}
            <div className="flex gap-1 bg-warm-50 rounded-xl p-1 mb-3">
              <button onClick={() => setAddTab('existing')}
                className={`flex-1 py-2 rounded-lg text-sm font-semibold transition-all ${addTab === 'existing' ? 'bg-white text-forest-500 shadow-sm' : 'text-muted'}`}>
                {t('stock.tabExisting')}
              </button>
              <button onClick={() => setAddTab('new')}
                className={`flex-1 py-2 rounded-lg text-sm font-semibold transition-all ${addTab === 'new' ? 'bg-white text-forest-500 shadow-sm' : 'text-muted'}`}>
                {t('stock.tabNew')}
              </button>
            </div>

            {addTab === 'existing' ? (
              <div className="flex-1 overflow-y-auto min-h-0">
                <input type="text" value={existingSearch} onChange={(e) => setExistingSearch(e.target.value)}
                  placeholder={t('stock.searchExisting')}
                  autoFocus
                  className="w-full px-3 py-2.5 rounded-xl bg-warm-50 border border-forest-500/10 text-[15px] text-forest-500 mb-2" />
                <div className="space-y-0.5">
                  {(() => {
                    const stockNames = new Set(stockItems.map((s) => s.name.toLowerCase()));
                    const available = historyItems.filter((item) => {
                      if (stockNames.has(item.name.toLowerCase())) return false;
                      if (existingSearch && !item.name.toLowerCase().includes(existingSearch.toLowerCase())) return false;
                      return true;
                    });
                    return available.length > 0 ? available.map((item) => (
                      <button key={item.name} onClick={() => addExistingMutation.mutate({ name: item.name, category_id: item.category_id ?? undefined })}
                        disabled={addExistingMutation.isPending}
                        className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-warm-50 transition-colors text-left">
                        <span className="text-base">{item.category_emoji || '🛒'}</span>
                        <span className="flex-1 text-[15px] text-forest-500">{item.name}</span>
                        <Plus size={14} className="text-forest-500/40" />
                      </button>
                    )) : (
                      <p className="text-center text-muted text-sm py-6">{t('stock.noExisting')}</p>
                    );
                  })()}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <input type="text" value={newName} onChange={(e) => setNewName(e.target.value)}
                  placeholder={t('stock.namePlaceholder')}
                  autoFocus
                  className="w-full px-3 py-2.5 rounded-xl bg-warm-50 border border-forest-500/10 text-[15px] text-forest-500" />
                <div className="flex gap-2">
                  <input type="number" value={newQty} onChange={(e) => setNewQty(e.target.value)}
                    min={1} className="w-20 px-3 py-2.5 rounded-xl bg-warm-50 border border-forest-500/10 text-[15px] text-forest-500" />
                  <input type="text" value={newUnit} onChange={(e) => setNewUnit(e.target.value)}
                    placeholder={t('stock.unitPlaceholder')}
                    className="flex-1 px-3 py-2.5 rounded-xl bg-warm-50 border border-forest-500/10 text-[15px] text-forest-500" />
                </div>
                {categories.length > 0 && (
                  <div>
                    <label className="text-xs font-semibold text-muted block mb-1.5">{t('stock.category')}</label>
                    <div className="flex gap-1.5 flex-wrap">
                      {categories.map((c) => (
                        <button key={c.id} onClick={() => setNewCategoryId(newCategoryId === c.id ? null : c.id)}
                          className={`px-2.5 py-1 rounded-full text-xs font-semibold transition-all
                            ${newCategoryId === c.id ? 'bg-forest-500 text-white' : 'bg-warm-50 text-forest-500 border border-forest-500/10'}`}>
                          {c.emoji} {c.name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <button onClick={() => addMutation.mutate()}
                  disabled={!newName.trim() || addMutation.isPending}
                  className="w-full py-3 rounded-xl bg-forest-500 text-white font-bold text-sm disabled:opacity-50">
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

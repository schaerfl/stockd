import { useEffect, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, Plus, Check, Trash2, Pencil, Archive, RotateCcw, Receipt, FileText, Camera, Upload, Minus } from 'lucide-react';
import { api } from '../lib/api';
import Avatar from '../components/Avatar';
import SwipeToDelete from '../components/SwipeToDelete';
import TabBar from '../components/TabBar';
import { usePullToRefresh } from '../hooks/usePullToRefresh';
import { useI18n } from '../i18n/I18nContext';

export default function ListDetail() {
  const { t } = useI18n();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showCompletionPopup, setShowCompletionPopup] = useState(false);
  const [completionStep, setCompletionStep] = useState<'main' | 'receipt' | 'template'>('main');
  const [receiptPreview, setReceiptPreview] = useState<string | null>(null);
  const [templateName, setTemplateName] = useState('');
  const [templateSaved, setTemplateSaved] = useState(false);
  const [editingQty, setEditingQty] = useState<string | null>(null);
  const [editQtyVal, setEditQtyVal] = useState('');
  const [editingUnit, setEditingUnit] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const prevAllChecked = useRef(false);

  const { data: household } = useQuery({ queryKey: ['household'], queryFn: api.getHousehold });
  const { data: lists = [] } = useQuery({ queryKey: ['lists'], queryFn: api.getLists });
  const list = lists.find((l) => l.id === id);

  const { data: groups = [], isLoading } = useQuery({
    queryKey: ['items', id],
    queryFn: () => api.getItems(id!),
    enabled: !!id,
  });

  const { data: stockItems = [] } = useQuery({ queryKey: ['stock'], queryFn: api.getStock });
  const stockByName = new Map(stockItems.map((s) => [s.name.toLowerCase(), s]));

  const toggleMutation = useMutation({
    mutationFn: ({ itemId, checked }: { itemId: string; checked: boolean }) =>
      api.updateItem(id!, itemId, { is_checked: checked }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['items', id] });
      qc.invalidateQueries({ queryKey: ['lists'] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (itemId: string) => api.deleteItem(id!, itemId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['items', id] });
      qc.invalidateQueries({ queryKey: ['lists'] });
    },
  });

  const updateQtyMutation = useMutation({
    mutationFn: ({ itemId, quantity, unit }: { itemId: string; quantity?: number; unit?: string }) =>
      api.updateItem(id!, itemId, { ...(quantity !== undefined && { quantity }), ...(unit !== undefined && { unit }) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['items', id] });
      qc.invalidateQueries({ queryKey: ['lists'] });
    },
  });

  const deleteListMutation = useMutation({
    mutationFn: () => api.deleteList(id!),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['lists'] });
      navigate('/');
    },
  });

  const archiveMutation = useMutation({
    mutationFn: () => api.archiveList(id!),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['lists'] });
      navigate('/');
    },
  });

  const clearMutation = useMutation({
    mutationFn: () => api.clearList(id!),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['items', id] });
      qc.invalidateQueries({ queryKey: ['lists'] });
      setShowCompletionPopup(false);
    },
  });

  const saveTemplateMutation = useMutation({
    mutationFn: () => {
      const items = groups.flatMap((g) =>
        g.items.map((i) => ({ name: i.name, quantity: i.quantity, unit: i.unit ?? undefined, category_id: g.category.id }))
      );
      return api.createTemplate({ name: templateName || list?.name || 'Template', emoji: list?.emoji || '📋', items });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['templates'] });
      setTemplateSaved(true);
    },
  });

  const { pullDistance, refreshing } = usePullToRefresh({
    containerRef: scrollRef,
    onRefresh: async () => {
      await qc.invalidateQueries({ queryKey: ['items', id] });
      await qc.invalidateQueries({ queryKey: ['lists'] });
    },
  });

  const totalItems = groups.reduce((sum, g) => sum + g.items.length, 0);
  const checkedItems = groups.reduce((sum, g) => sum + g.items.filter((i) => i.is_checked).length, 0);
  const progress = totalItems > 0 ? Math.round((checkedItems / totalItems) * 100) : 0;
  const totalPrice = groups.reduce((sum, g) => sum + g.items.reduce((s, i) => s + i.price * i.quantity, 0), 0);
  const allChecked = totalItems > 0 && checkedItems === totalItems;
  const listMode = household?.list_mode ?? 'rotating';

  useEffect(() => {
    if (allChecked && !prevAllChecked.current) {
      setShowCompletionPopup(true);
    }
    prevAllChecked.current = allChecked;
  }, [allChecked]);

  return (
    <div className="has-tab-bar flex flex-col h-lvh bg-warm-50">
      {/* Header */}
      <div className="bg-forest-500 px-4 pb-3.5" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
        <div className="flex items-center justify-between mb-2.5">
          <button onClick={() => navigate('/')} className="flex items-center gap-1 text-white/80 text-sm font-bold">
            <ChevronLeft size={14} /> {t('listDetail.back')}
          </button>
          <div className="flex gap-2">
            <button onClick={() => navigate(`/lists/${id}/edit`)}
              className="w-9 h-9 rounded-full bg-white/15 flex items-center justify-center">
              <Pencil size={14} className="text-white/70" />
            </button>
            <button onClick={() => setShowDeleteConfirm(true)}
              className="w-9 h-9 rounded-full bg-white/15 flex items-center justify-center">
              <Trash2 size={14} className="text-white/70" />
            </button>
            <button onClick={() => navigate(`/lists/${id}/items/new`)}
              className="w-9 h-9 rounded-full bg-white/15 flex items-center justify-center">
              <Plus size={15} className="text-white" strokeWidth={2.5} />
            </button>
          </div>
        </div>
        <div className="flex items-end justify-between">
          <div>
            <h1 className="text-lg font-bold text-white">{list?.name ?? 'List'}</h1>
            <p className="text-white/45 text-xs">
              {t('listDetail.progress', { checked: String(checkedItems), total: String(totalItems) })}
              {totalPrice > 0 && ` · ${totalPrice.toFixed(2)}`}
              {' · '}{new Date().toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}
              {list?.stores && list.stores.length > 0 && ` · ${list.stores.map((s) => s.name).join(', ')}`}
            </p>
          </div>
          <div className="flex -space-x-1">
            {list?.members.slice(0, 3).map((m) => (
              <Avatar key={m.id} name={m.username} size={24} />
            ))}
          </div>
        </div>
        <div className="mt-2.5 h-1 bg-white/18 rounded-full">
          <div className="h-full bg-white/72 rounded-full transition-all" style={{ width: `${progress}%` }} />
        </div>
      </div>

      {/* Pull to refresh indicator */}
      {pullDistance > 0 && (
        <div className="flex items-center justify-center py-2 text-muted text-xs">
          {refreshing ? t('listDetail.pullLoading') : pullDistance >= 60 ? t('listDetail.pullReady') : t('listDetail.pullPulling')}
        </div>
      )}

      {/* Items */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-3.5 pt-1 pb-3 scroll-container">
        {isLoading && <div className="text-center text-muted py-8">{t('home.loading')}</div>}

        {groups.map((group) => (
          <div key={group.category.id}>
            <p className="text-[11px] font-bold tracking-wider uppercase text-forest-500 mt-3.5 mb-1.5">
              {group.category.emoji} {group.category.name}
            </p>
            <div className="bg-white rounded-2xl border border-forest-500/7 overflow-hidden">
              {group.items.map((item, i) => (
                <SwipeToDelete key={item.id} onDelete={() => deleteMutation.mutate(item.id)}>
                  <div
                    onClick={() => toggleMutation.mutate({ itemId: item.id, checked: !item.is_checked })}
                    className={`flex items-center gap-3 px-3.5 py-3 cursor-pointer ${i < group.items.length - 1 ? 'border-b border-forest-500/7' : ''}`}>
                    <div className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 transition-all
                      ${item.is_checked ? 'bg-forest-500 border-2 border-forest-500' : 'border-2 border-forest-100'}`}>
                      {item.is_checked && <Check size={11} className="text-white" strokeWidth={3} />}
                    </div>
                    <div className="flex-1 min-w-0">
                      <span className={`text-[15px] transition-all ${item.is_checked ? 'line-through text-muted' : 'text-forest-500'}`}>
                        {item.name}
                      </span>
                      {(() => {
                        const stock = stockByName.get(item.name.toLowerCase());
                        return stock && stock.quantity > 0 ? (
                          <div className="text-[11px] text-amber-600 font-medium mt-0.5">
                            {t('stock.inStock', { qty: String(stock.quantity) })}{stock.unit ? ` ${stock.unit}` : ''}
                          </div>
                        ) : null;
                      })()}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                      <button
                        onClick={() => updateQtyMutation.mutate({ itemId: item.id, quantity: Math.max(1, item.quantity - 1) })}
                        className="w-7 h-7 rounded-lg bg-warm-100 flex items-center justify-center">
                        <Minus size={12} className="text-forest-500" />
                      </button>
                      {editingQty === item.id ? (
                        <input
                          type="number"
                          value={editQtyVal}
                          onChange={(e) => setEditQtyVal(e.target.value)}
                          onBlur={() => {
                            const val = Math.max(1, Number(editQtyVal) || 1);
                            updateQtyMutation.mutate({ itemId: item.id, quantity: val });
                            setEditingQty(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              const val = Math.max(1, Number(editQtyVal) || 1);
                              updateQtyMutation.mutate({ itemId: item.id, quantity: val });
                              setEditingQty(null);
                            }
                          }}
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
                        onClick={() => updateQtyMutation.mutate({ itemId: item.id, quantity: item.quantity + 1 })}
                        className="w-7 h-7 rounded-lg bg-forest-50 flex items-center justify-center">
                        <Plus size={12} className="text-forest-500" />
                      </button>
                      {editingUnit === item.id ? (
                        <select
                          value={item.unit || 'pcs'}
                          onChange={(e) => {
                            updateQtyMutation.mutate({ itemId: item.id, unit: e.target.value });
                            setEditingUnit(null);
                          }}
                          onBlur={() => setEditingUnit(null)}
                          autoFocus
                          className="w-16 text-xs text-forest-500 bg-warm-50 rounded-lg py-1 px-1 outline-none border border-forest-500/20 font-sans">
                          {['pcs', 'g', 'kg', 'ml', 'L', 'pack', 'bottle', 'can', 'box'].map((u) => <option key={u} value={u}>{u}</option>)}
                        </select>
                      ) : (
                        <button onClick={() => setEditingUnit(item.id)}
                          className="text-xs text-muted w-10 text-left">
                          {item.unit || 'pcs'}
                        </button>
                      )}
                    </div>
                  </div>
                </SwipeToDelete>
              ))}
            </div>
          </div>
        ))}

        {!isLoading && groups.length === 0 && (
          <div className="text-center py-12">
            <p className="text-muted text-sm">{t('listDetail.noItems')}</p>
            <button onClick={() => navigate(`/lists/${id}/items/new`)}
              className="mt-3 px-5 py-2.5 bg-forest-500 text-white rounded-xl font-bold text-sm">
              {t('listDetail.addFirstItem')}
            </button>
          </div>
        )}
      </div>

      {/* Hidden file input for receipt */}
      <input ref={fileInputRef} type="file" accept="image/*" capture="environment" className="hidden"
        onChange={(e) => { if (e.target.files?.[0]) {
          const reader = new FileReader();
          reader.onload = () => setReceiptPreview(reader.result as string);
          reader.readAsDataURL(e.target.files[0]);
        }}} />

      {/* Completion popup — multi-step */}
      {showCompletionPopup && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 modal-backdrop"
          onClick={() => { setShowCompletionPopup(false); setCompletionStep('main'); setReceiptPreview(null); setTemplateSaved(false); setTemplateName(''); }}>
          <div className="bg-white rounded-t-3xl sm:rounded-2xl p-5 w-full max-w-sm sm:mx-6 modal-sheet" onClick={(e) => e.stopPropagation()}>

            {/* Step: Main */}
            {completionStep === 'main' && (
              <>
                <h3 className="text-lg font-bold text-forest-500 mb-1">{t('listDetail.allDone')}</h3>
                <p className="text-sm text-muted mb-4">
                  {totalPrice > 0 && <span className="font-semibold">{t('listDetail.totalSpent', { amount: totalPrice.toFixed(2) })} · </span>}
                  {listMode === 'static' ? t('listDetail.archivePrompt') : t('listDetail.clearPrompt')}
                </p>

                <div className="space-y-2 mb-4">
                  {listMode === 'static' && (
                    <button onClick={() => setCompletionStep('receipt')}
                      className="w-full p-3 rounded-xl bg-warm-50 border border-forest-500/10 flex items-center gap-3 text-left">
                      <Receipt size={18} className="text-forest-500 shrink-0" />
                      <div>
                        <div className="text-[14px] font-semibold text-forest-500">{t('listDetail.addReceipt')}</div>
                        <div className="text-xs text-muted">{t('listDetail.addReceiptHint')}</div>
                      </div>
                    </button>
                  )}
                  <button onClick={() => { setTemplateName(list?.name || ''); setCompletionStep('template'); }}
                    className="w-full p-3 rounded-xl bg-warm-50 border border-forest-500/10 flex items-center gap-3 text-left">
                    <FileText size={18} className="text-forest-500 shrink-0" />
                    <div>
                      <div className="text-[14px] font-semibold text-forest-500">{t('listDetail.saveAsTemplate')}</div>
                      <div className="text-xs text-muted">{t('listDetail.saveAsTemplateHint')}</div>
                    </div>
                  </button>
                </div>

                <div className="flex gap-2">
                  <button onClick={() => { setShowCompletionPopup(false); setCompletionStep('main'); }}
                    className="flex-1 p-3 rounded-xl bg-warm-100 text-forest-500 font-semibold text-sm">
                    {t('listDetail.keepOpen')}
                  </button>
                  {listMode === 'static' ? (
                    <button onClick={() => archiveMutation.mutate()}
                      className="flex-1 p-3 rounded-xl bg-forest-500 text-white font-bold text-sm flex items-center justify-center gap-1.5">
                      <Archive size={14} /> {t('listDetail.archive')}
                    </button>
                  ) : (
                    <button onClick={() => clearMutation.mutate()}
                      className="flex-1 p-3 rounded-xl bg-forest-500 text-white font-bold text-sm flex items-center justify-center gap-1.5">
                      <RotateCcw size={14} /> {t('listDetail.clearItems')}
                    </button>
                  )}
                </div>
              </>
            )}

            {/* Step: Receipt */}
            {completionStep === 'receipt' && (
              <>
                <h3 className="text-lg font-bold text-forest-500 mb-3">{t('listDetail.addReceipt')}</h3>
                {!receiptPreview ? (
                  <div className="space-y-2 mb-4">
                    <button onClick={() => { fileInputRef.current?.setAttribute('capture', 'environment'); fileInputRef.current?.click(); }}
                      className="w-full p-4 rounded-xl bg-warm-50 border border-forest-500/10 flex items-center gap-3">
                      <Camera size={20} className="text-forest-500" />
                      <span className="text-[14px] font-semibold text-forest-500">{t('receipt.takePhoto')}</span>
                    </button>
                    <button onClick={() => { fileInputRef.current?.removeAttribute('capture'); fileInputRef.current?.click(); }}
                      className="w-full p-4 rounded-xl bg-warm-50 border border-forest-500/10 flex items-center gap-3">
                      <Upload size={20} className="text-forest-500" />
                      <span className="text-[14px] font-semibold text-forest-500">{t('receipt.upload')}</span>
                    </button>
                    <p className="text-xs text-muted text-center mt-2">{t('receipt.comingSoon')}</p>
                  </div>
                ) : (
                  <div className="mb-4">
                    <img src={receiptPreview} alt="Receipt" className="w-full rounded-xl max-h-48 object-cover mb-2" />
                    <p className="text-xs text-muted text-center">{t('receipt.comingSoonFull')}</p>
                  </div>
                )}
                <button onClick={() => setCompletionStep('main')}
                  className="w-full p-3 rounded-xl bg-forest-500 text-white font-bold text-sm">
                  {t('listDetail.backToSummary')}
                </button>
              </>
            )}

            {/* Step: Save as template */}
            {completionStep === 'template' && (
              <>
                <h3 className="text-lg font-bold text-forest-500 mb-3">{t('listDetail.saveAsTemplate')}</h3>
                {!templateSaved ? (
                  <>
                    <p className="text-sm text-muted mb-3">{t('listDetail.templatePrompt', { count: String(totalItems) })}</p>
                    <input type="text" value={templateName} onChange={(e) => setTemplateName(e.target.value)}
                      placeholder={t('templates.namePlaceholder')}
                      className="w-full px-3 py-2.5 rounded-xl bg-warm-50 border border-forest-500/10 text-[15px] text-forest-500 mb-3" />
                    <button onClick={() => saveTemplateMutation.mutate()}
                      disabled={!templateName.trim() || saveTemplateMutation.isPending}
                      className="w-full p-3 rounded-xl bg-forest-500 text-white font-bold text-sm disabled:opacity-50 mb-2">
                      {saveTemplateMutation.isPending ? t('common.loading') : t('listDetail.saveTemplate')}
                    </button>
                  </>
                ) : (
                  <div className="text-center py-4 mb-2">
                    <div className="text-3xl mb-2">✓</div>
                    <p className="text-sm font-semibold text-forest-500">{t('listDetail.templateSaved')}</p>
                  </div>
                )}
                <button onClick={() => setCompletionStep('main')}
                  className="w-full p-3 rounded-xl bg-warm-100 text-forest-500 font-semibold text-sm">
                  {t('listDetail.backToSummary')}
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Delete confirmation */}
      {showDeleteConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 modal-backdrop" onClick={() => setShowDeleteConfirm(false)}>
          <div className="bg-white rounded-2xl p-5 mx-6 w-full max-w-sm modal-panel" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold text-forest-500 mb-1">{t('listDetail.deleteTitle')}</h3>
            <p className="text-sm text-muted mb-4">{t('listDetail.deleteMessage', { name: list?.name ?? '' })}</p>
            <div className="flex gap-2">
              <button onClick={() => setShowDeleteConfirm(false)}
                className="flex-1 p-3 rounded-xl bg-warm-100 text-forest-500 font-semibold text-sm">
                {t('listDetail.cancel')}
              </button>
              <button onClick={() => deleteListMutation.mutate()}
                className="flex-1 p-3 rounded-xl bg-red-500 text-white font-bold text-sm">
                {t('listDetail.delete')}
              </button>
            </div>
          </div>
        </div>
      )}

      <TabBar />
    </div>
  );
}

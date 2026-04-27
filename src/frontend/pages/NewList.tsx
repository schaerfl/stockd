import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, X, FileText, Check } from 'lucide-react';
import { api } from '../lib/api';
import { useI18n } from '../i18n/I18nContext';

const EMOJIS = [
  '🛒', '🥗', '🍕', '🧹', '🏠', '🎉',
  '🍎', '🥖', '🧀', '🥩', '🐟', '🥛',
  '🍫', '🍺', '🧃', '🍳', '🌮', '🍣',
  '💊', '🧴', '🐾', '👶', '🎂', '🎄',
];

export default function NewList() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState('🛒');
  const [selectedStoreIds, setSelectedStoreIds] = useState<string[]>([]);
  const [showNewStore, setShowNewStore] = useState(false);
  const [newStoreName, setNewStoreName] = useState('');
  const [storeError, setStoreError] = useState('');
  const [saveAsTemplate, setSaveAsTemplate] = useState(false);

  const { data: household } = useQuery({ queryKey: ['household'], queryFn: api.getHousehold });
  const { data: stores = [] } = useQuery({ queryKey: ['stores'], queryFn: api.getStores });
  const { data: templates = [] } = useQuery({ queryKey: ['templates'], queryFn: api.getTemplates });

  const createStoreMutation = useMutation({
    mutationFn: (storeName: string) => api.createStore({ name: storeName }),
    onSuccess: (store) => {
      qc.invalidateQueries({ queryKey: ['stores'] });
      setSelectedStoreIds((prev) => [...prev, store.id]);
      setNewStoreName('');
      setShowNewStore(false);
      setStoreError('');
    },
    onError: (err: any) => {
      setStoreError(err?.error || 'Failed to create store');
    },
  });

  const createMutation = useMutation({
    mutationFn: async () => {
      const result = await api.createList({ name, emoji, store_ids: selectedStoreIds.length > 0 ? selectedStoreIds : undefined });
      if (saveAsTemplate) {
        await api.createTemplate({ name, emoji });
      }
      return result;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['lists'] });
      if (saveAsTemplate) qc.invalidateQueries({ queryKey: ['templates'] });
      navigate('/');
    },
  });

  const fromTemplateMutation = useMutation({
    mutationFn: (templateId: string) => api.createListFromTemplate(templateId),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ['lists'] });
      navigate(`/lists/${data.id}`);
    },
  });

  function toggleStore(storeId: string) {
    setSelectedStoreIds((prev) =>
      prev.includes(storeId) ? prev.filter((id) => id !== storeId) : [...prev, storeId]
    );
  }

  return (
    <div className="flex flex-col h-lvh bg-warm-50">
      {/* Nav */}
      <div className="flex items-center justify-between px-4 pb-3 bg-forest-500" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
        <button onClick={() => navigate(-1)} className="text-sm font-semibold text-white/70">{t('newList.cancel')}</button>
        <span className="text-base font-bold text-white">{t('newList.title')}</span>
        <button onClick={() => createMutation.mutate()} disabled={!name || createMutation.isPending}
          className="text-sm font-bold text-white/90 disabled:text-white/40">{t('newList.create')}</button>
      </div>

      <div className="flex-1 overflow-y-auto px-3.5 pt-3 pb-6">
        <div className="bg-white rounded-2xl border border-forest-500/7 p-3.5 mb-3">
          <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1.5 block">{t('newList.nameLabel')}</label>
          <input type="text" placeholder={t('newList.namePlaceholder')} value={name} onChange={(e) => setName(e.target.value)}
            className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none mb-3.5" />

          <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1.5 block">{t('newList.iconLabel')}</label>
          <div className="flex gap-1.5 flex-wrap">
            {EMOJIS.map((e) => (
              <button key={e} onClick={() => setEmoji(e)}
                className={`px-3.5 py-1.5 rounded-full text-sm font-semibold border-1.5 transition-all
                  ${emoji === e ? 'bg-forest-500 border-forest-500 text-white' : 'bg-white border-forest-500/15 text-forest-500'}`}>
                {e}
              </button>
            ))}
          </div>
        </div>

        {/* Members */}
        {household?.members && household.members.length > 1 && (
          <>
            <p className="text-[11px] font-bold tracking-wider uppercase text-muted mt-4 mb-2">{t('newList.shareWith')}</p>
            {household.members.map((m) => (
              <div key={m.id} className="bg-white rounded-2xl border border-forest-500/7 p-3 mb-1.5 flex items-center gap-3">
                <div className="w-9 h-9 rounded-full bg-forest-50 flex items-center justify-center text-sm font-bold text-forest-500">
                  {m.username.charAt(0).toUpperCase()}
                </div>
                <span className="flex-1 text-[15px] font-bold text-forest-500">{m.username}</span>
                <div className="w-6 h-6 rounded-full bg-forest-500 flex items-center justify-center">
                  <svg width="11" height="8" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3" strokeLinecap="round"><path d="M20 6 9 17l-5-5" /></svg>
                </div>
              </div>
            ))}
          </>
        )}

        {/* Stores (multi-select) */}
        <p className="text-[11px] font-bold tracking-wider uppercase text-muted mt-4 mb-2">{t('newList.storesLabel')}</p>
        <div className="flex gap-1.5 flex-wrap mb-2">
          {stores.map((s) => (
            <button key={s.id} onClick={() => toggleStore(s.id)}
              className={`px-3.5 py-1.5 rounded-full text-[13px] font-semibold border-1.5 transition-all
                ${selectedStoreIds.includes(s.id)
                  ? 'bg-forest-500 border-forest-500 text-white'
                  : 'bg-white border-forest-500/15 text-forest-500'}`}>
              {s.name}
            </button>
          ))}
          {!showNewStore && (
            <button onClick={() => setShowNewStore(true)}
              className="px-3.5 py-1.5 rounded-full text-[13px] font-semibold border-1.5 border-dashed border-forest-500/30 text-forest-500/60 flex items-center gap-1">
              <Plus size={12} /> {t('newList.newStore')}
            </button>
          )}
        </div>

        {/* New store inline form */}
        {showNewStore && (
          <div className="bg-white rounded-2xl border border-forest-500/7 p-3 mb-3">
            {storeError && (
              <p className="text-xs text-red-500 mb-2">{storeError}</p>
            )}
            <div className="flex items-center gap-2">
              <input type="text" placeholder={t('newList.storeName')} value={newStoreName}
                onChange={(e) => setNewStoreName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newStoreName.trim()) {
                    createStoreMutation.mutate(newStoreName.trim());
                  }
                }}
                className="flex-1 p-2.5 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none text-[14px]"
                autoFocus />
              <button onClick={() => {
                if (newStoreName.trim()) createStoreMutation.mutate(newStoreName.trim());
              }}
                disabled={!newStoreName.trim() || createStoreMutation.isPending}
                className="px-3.5 py-2.5 rounded-xl bg-forest-500 text-white text-[13px] font-bold disabled:opacity-50">
                {t('newList.addStore')}
              </button>
              <button onClick={() => { setShowNewStore(false); setNewStoreName(''); setStoreError(''); }}
                className="w-9 h-9 rounded-xl bg-warm-100 flex items-center justify-center">
                <X size={14} className="text-muted" />
              </button>
            </div>
          </div>
        )}

        {/* Save as template toggle */}
        <button onClick={() => setSaveAsTemplate(!saveAsTemplate)}
          className="w-full bg-white rounded-2xl border border-forest-500/7 p-3.5 mt-3 flex items-center gap-3">
          <div className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 transition-all
            ${saveAsTemplate ? 'bg-forest-500' : 'border-2 border-forest-100'}`}>
            {saveAsTemplate && <Check size={12} className="text-white" strokeWidth={3} />}
          </div>
          <div className="flex-1 text-left">
            <div className="text-[14px] font-semibold text-forest-500">{t('newList.saveAsTemplate')}</div>
            <div className="text-xs text-muted">{t('newList.saveAsTemplateHint')}</div>
          </div>
        </button>

        <button onClick={() => createMutation.mutate()} disabled={!name || createMutation.isPending}
          className="w-full p-4 rounded-xl bg-forest-500 text-white font-bold text-base disabled:opacity-50 mt-2">
          {createMutation.isPending ? t('newList.creating') : t('newList.createList')}
        </button>

        {/* From Template */}
        <p className="text-xs text-muted text-center mt-4 mb-2">{t('newList.orFromTemplate')}</p>
        {templates.map((tpl) => (
          <button key={tpl.id} onClick={() => fromTemplateMutation.mutate(tpl.id)}
            disabled={fromTemplateMutation.isPending}
            className="w-full bg-white rounded-2xl border border-forest-500/7 mb-1.5 p-3.5 flex items-center gap-3 text-left disabled:opacity-50">
            <div className="w-10 h-10 rounded-xl bg-forest-50 flex items-center justify-center text-lg shrink-0">
              {tpl.emoji}
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-[15px] font-bold text-forest-500 truncate">{tpl.name}</div>
              <div className="text-xs text-muted">{t('templates.itemCount', { count: String(tpl.item_count) })}</div>
            </div>
            <FileText size={16} className="text-forest-500/40 shrink-0" />
          </button>
        ))}
        <button onClick={() => navigate('/templates')}
          className="w-full bg-white rounded-2xl border border-dashed border-forest-500/20 p-3.5 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-forest-50 flex items-center justify-center shrink-0">
            <Plus size={16} className="text-forest-500/50" />
          </div>
          <span className="text-[15px] font-semibold text-forest-500/60">{t('newList.manageTemplates')}</span>
        </button>
      </div>
    </div>
  );
}

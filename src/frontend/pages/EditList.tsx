import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { api } from '../lib/api';
import { useI18n } from '../i18n/I18nContext';

const EMOJIS = [
  '🛒', '🥗', '🍕', '🧹', '🏠', '🎉',
  '🍎', '🥖', '🧀', '🥩', '🐟', '🥛',
  '🍫', '🍺', '🧃', '🍳', '🌮', '🍣',
  '💊', '🧴', '🐾', '👶', '🎂', '🎄',
];

export default function EditList() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { t } = useI18n();

  const { data: lists = [] } = useQuery({ queryKey: ['lists'], queryFn: api.getLists });
  const list = lists.find((l) => l.id === id);

  const { data: stores = [] } = useQuery({ queryKey: ['stores'], queryFn: api.getStores });

  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState('🛒');
  const [selectedStoreIds, setSelectedStoreIds] = useState<string[]>([]);
  const [showNewStore, setShowNewStore] = useState(false);
  const [newStoreName, setNewStoreName] = useState('');
  const [storeError, setStoreError] = useState('');
  const [initialized, setInitialized] = useState(false);

  // Populate form when list data loads
  useEffect(() => {
    if (list && !initialized) {
      setName(list.name);
      setEmoji(list.emoji);
      setSelectedStoreIds(list.stores?.map((s) => s.id) ?? []);
      setInitialized(true);
    }
  }, [list, initialized]);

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

  const updateMutation = useMutation({
    mutationFn: () => api.updateList(id!, {
      name,
      emoji,
      store_ids: selectedStoreIds,
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['lists'] });
      navigate(`/lists/${id}`);
    },
  });

  function toggleStore(storeId: string) {
    setSelectedStoreIds((prev) =>
      prev.includes(storeId) ? prev.filter((sid) => sid !== storeId) : [...prev, storeId]
    );
  }

  return (
    <div className="flex flex-col h-dvh bg-warm-50">
      {/* Nav */}
      <div className="flex items-center justify-between px-4 pb-3 bg-forest-500" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
        <button onClick={() => navigate(-1)} className="text-sm font-semibold text-white/70">{t('editList.cancel')}</button>
        <span className="text-base font-bold text-white">{t('editList.title')}</span>
        <button onClick={() => updateMutation.mutate()} disabled={!name || updateMutation.isPending}
          className="text-sm font-bold text-white/90 disabled:text-white/40">{t('editList.save')}</button>
      </div>

      <div className="flex-1 overflow-y-auto px-3.5 pt-3 pb-6">
        <div className="bg-white rounded-2xl border border-forest-500/7 p-3.5 mb-3">
          <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1.5 block">{t('editList.nameLabel')}</label>
          <input type="text" placeholder={t('editList.namePlaceholder')} value={name} onChange={(e) => setName(e.target.value)}
            className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none mb-3.5" />

          <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1.5 block">{t('editList.iconLabel')}</label>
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

        {/* Stores (multi-select) */}
        <p className="text-[11px] font-bold tracking-wider uppercase text-muted mt-4 mb-2">{t('editList.storesLabel')}</p>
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
              <Plus size={12} /> {t('editList.newStore')}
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
              <input type="text" placeholder={t('editList.storeName')} value={newStoreName}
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
                {t('editList.addStore')}
              </button>
              <button onClick={() => { setShowNewStore(false); setNewStoreName(''); setStoreError(''); }}
                className="w-9 h-9 rounded-xl bg-warm-100 flex items-center justify-center">
                <X size={14} className="text-muted" />
              </button>
            </div>
          </div>
        )}

        <button onClick={() => updateMutation.mutate()} disabled={!name || updateMutation.isPending}
          className="w-full p-4 rounded-xl bg-forest-500 text-white font-bold text-base disabled:opacity-50 mt-2">
          {updateMutation.isPending ? t('editList.saving') : t('editList.saveChanges')}
        </button>
      </div>
    </div>
  );
}

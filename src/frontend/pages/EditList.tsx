import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, X, Store } from 'lucide-react';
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
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [selectedStoreIds, setSelectedStoreIds] = useState<string[]>([]);
  const [showNewStore, setShowNewStore] = useState(false);
  const [newStoreName, setNewStoreName] = useState('');
  const [storeError, setStoreError] = useState('');
  const [initialized, setInitialized] = useState(false);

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
      setNewStoreName(''); setShowNewStore(false); setStoreError('');
    },
    onError: (err: any) => setStoreError(err?.error || 'Failed to create store'),
  });

  const updateMutation = useMutation({
    mutationFn: () => api.updateList(id!, { name, emoji, store_ids: selectedStoreIds }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['lists'] });
      navigate(`/lists/${id}`);
    },
  });

  function toggleStore(storeId: string) {
    setSelectedStoreIds((prev) => prev.includes(storeId) ? prev.filter((sid) => sid !== storeId) : [...prev, storeId]);
  }

  return (
    <div className="flex flex-col h-lvh bg-warm-50">
      <div className="px-3.5" style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}>
        <div className="flex items-center justify-between min-h-[38px]">
          <button onClick={() => navigate(-1)} className="text-forest-500 text-[15px]">{t('editList.cancel')}</button>
          <span className="text-[15px] font-semibold">{t('editList.title')}</span>
          <button onClick={() => updateMutation.mutate()} disabled={!name || updateMutation.isPending}
            className="text-forest-500 text-[15px] font-semibold disabled:text-[var(--color-label-3)]">{t('editList.save')}</button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-3.5 pt-6 pb-6 scroll-container">
        {/* Icon picker */}
        <div className="flex flex-col items-center gap-3 mb-6">
          <button onClick={() => setShowEmojiPicker(!showEmojiPicker)}
            className="w-[72px] h-[72px] rounded-[22px] bg-white flex items-center justify-center text-[36px] border border-[var(--color-separator)] shadow-sm">
            {emoji}
          </button>
          <button onClick={() => setShowEmojiPicker(!showEmojiPicker)} className="text-forest-500 text-[13px]">
            {t('editList.iconLabel')}
          </button>
        </div>

        {showEmojiPicker && (
          <div className="grp p-3 mb-4">
            <div className="flex gap-1.5 flex-wrap">
              {EMOJIS.map((e) => (
                <button key={e} onClick={() => { setEmoji(e); setShowEmojiPicker(false); }}
                  className={`w-9 h-9 rounded-lg text-base flex items-center justify-center transition-all
                    ${emoji === e ? 'bg-forest-500 text-white' : 'bg-[var(--color-fill)]'}`}>
                  {e}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="grp mb-6">
          <div className="field">
            <label>{t('editList.nameLabel')}</label>
            <input type="text" placeholder={t('editList.namePlaceholder')} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
        </div>

        <p className="sh">{t('editList.storesLabel')}</p>
        <div className="flex gap-2 flex-wrap mb-4">
          {stores.map((s) => (
            <button key={s.id} onClick={() => toggleStore(s.id)}
              className={`chip ${selectedStoreIds.includes(s.id) ? 'on' : ''}`}>
              <Store size={13} strokeWidth={2} /> {s.name}
            </button>
          ))}
          {!showNewStore && (
            <button onClick={() => setShowNewStore(true)} className="chip"
              style={{ background: 'transparent', border: '1px dashed var(--color-label-3)', color: 'var(--color-label-2)' }}>
              <Plus size={12} /> {t('editList.newStore')}
            </button>
          )}
        </div>

        {showNewStore && (
          <div className="grp mb-4">
            {storeError && <p className="text-xs text-red-500 px-4 pt-3">{storeError}</p>}
            <div className="flex items-center gap-2 p-3">
              <input type="text" placeholder={t('editList.storeName')} value={newStoreName}
                onChange={(e) => setNewStoreName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && newStoreName.trim()) createStoreMutation.mutate(newStoreName.trim()); }}
                className="flex-1 px-3 py-2 rounded-lg bg-[var(--color-fill)] outline-none text-[15px]"
                autoFocus />
              <button onClick={() => { if (newStoreName.trim()) createStoreMutation.mutate(newStoreName.trim()); }}
                disabled={!newStoreName.trim() || createStoreMutation.isPending}
                className="px-3 py-2 rounded-lg bg-forest-500 text-white text-[13px] font-semibold disabled:opacity-50">
                {t('editList.addStore')}
              </button>
              <button onClick={() => { setShowNewStore(false); setNewStoreName(''); setStoreError(''); }}
                className="hbtn"><X size={14} /></button>
            </div>
          </div>
        )}

        <button onClick={() => updateMutation.mutate()} disabled={!name || updateMutation.isPending} className="cta">
          {updateMutation.isPending ? t('editList.saving') : t('editList.saveChanges')}
        </button>
      </div>
    </div>
  );
}

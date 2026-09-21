import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Xmark, Check, Trash } from '../lib/ui-icons';
import { api } from '../lib/api';
import { useI18n } from '../i18n/I18nContext';
import PageHeader from '../components/PageHeader';
import ListIconPicker from '../components/ListIconPicker';
import Modal from '../components/Modal';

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
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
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
    onError: (err: any) => setStoreError(err?.error || t('errors.createStore')),
  });

  const updateMutation = useMutation({
    mutationFn: () => api.updateList(id!, { name, emoji, store_ids: selectedStoreIds }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['lists'] });
      navigate(`/lists/${id}`);
    },
  });

  const deleteListMutation = useMutation({
    mutationFn: () => api.deleteList(id!),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['lists'] });
      navigate('/');
    },
  });

  function toggleStore(storeId: string) {
    setSelectedStoreIds((prev) => prev.includes(storeId) ? prev.filter((sid) => sid !== storeId) : [...prev, storeId]);
  }

  return (
    <div className="flex flex-col h-lvh bg-warm-50">
      <PageHeader
        title={t('editList.title')}
        back={{ label: t('editList.cancel'), onClick: () => navigate(-1) }}
        actions={
          <button onClick={() => navigate(-1)} className="h-11 px-3 text-[15px] font-bold text-[var(--color-tint)]">
            {t('editList.cancel')}
          </button>
        }
      />

      <div className="flex-1 overflow-y-auto px-4 pt-1 pb-6 scroll-container flex flex-col gap-3">
        <div>
          <label htmlFor="list-name" className="lbl">{t('editList.nameLabel')}</label>
          <input id="list-name" type="text" className="input" placeholder={t('editList.namePlaceholder')}
            value={name} onChange={(e) => setName(e.target.value)} />
        </div>

        <div>
          <span className="lbl">{t('editList.iconLabel')}</span>
          <ListIconPicker value={emoji} onChange={setEmoji} label={t('editList.iconLabel')} />
        </div>

        <div>
          <span className="lbl">{t('editList.storesLabel')}</span>
          <div className="flex gap-2 flex-wrap">
            {stores.map((s) => {
              const on = selectedStoreIds.includes(s.id);
              return (
                <button key={s.id} onClick={() => toggleStore(s.id)} aria-pressed={on} className={`chip ${on ? 'on' : ''}`}>
                  {on && <Check size={14} />} {s.name}
                </button>
              );
            })}
            {!showNewStore && (
              <button onClick={() => setShowNewStore(true)} className="chip" style={{ borderStyle: 'dashed' }}>
                <Plus size={14} /> {t('editList.newStore')}
              </button>
            )}
          </div>
        </div>

        {showNewStore && (
          <div className="grp p-3 flex flex-col gap-2">
            {storeError && <p className="text-[13px] text-[var(--color-warn)] px-1">{storeError}</p>}
            <div className="flex items-center gap-2">
              <input type="text" placeholder={t('editList.storeName')} value={newStoreName}
                onChange={(e) => setNewStoreName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && newStoreName.trim()) createStoreMutation.mutate(newStoreName.trim()); }}
                className="input flex-1" autoFocus />
              <button onClick={() => { if (newStoreName.trim()) createStoreMutation.mutate(newStoreName.trim()); }}
                disabled={!newStoreName.trim() || createStoreMutation.isPending}
                className="h-[50px] px-4 rounded-[14px] bg-[var(--color-brand)] text-[var(--color-on-brand)] text-[14px] font-bold disabled:opacity-50">
                {t('editList.addStore')}
              </button>
              <button onClick={() => { setShowNewStore(false); setNewStoreName(''); setStoreError(''); }}
                className="hbtn" aria-label={t('common.cancel')}><Xmark size={16} /></button>
            </div>
          </div>
        )}

        {/* Deleting lives here since the list header only carries receipt + edit. */}
        <div className="grp">
          <button onClick={() => setShowDeleteConfirm(true)} className="row w-full text-left text-[var(--color-warn)]">
            <Trash size={18} />
            <span className="text-[16px] font-semibold">{t('listDetail.delete')}</span>
          </button>
        </div>
      </div>

      <div className="shrink-0 px-4 pt-2" style={{ paddingBottom: 'max(16px, env(safe-area-inset-bottom))' }}>
        <button onClick={() => updateMutation.mutate()} disabled={!name || updateMutation.isPending} className="cta">
          {updateMutation.isPending ? t('editList.saving') : t('editList.saveChanges')}
        </button>
      </div>

      {showDeleteConfirm && (
        <Modal align="end" onClose={() => setShowDeleteConfirm(false)}
          className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet"
          style={{ paddingBottom: 'max(20px, env(safe-area-inset-bottom))' }}>
          <div className="sheet-grabber" />
          <h3 className="text-[20px] font-extrabold tracking-[-0.02em] mb-1">{t('listDetail.deleteTitle')}</h3>
          <p className="text-[15px] text-[var(--color-label-2)] mb-5">{t('listDetail.deleteMessage', { name: list?.name ?? '' })}</p>
          <div className="flex gap-2">
            <button onClick={() => setShowDeleteConfirm(false)} className="gbtn flex-1">
              {t('listDetail.cancel')}
            </button>
            <button onClick={() => deleteListMutation.mutate()} disabled={deleteListMutation.isPending}
              className="cta flex-1 flex items-center justify-center gap-1.5" style={{ background: 'var(--color-warn)' }}>
              {deleteListMutation.isPending && <span className="inline-block w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin" />}
              {t('listDetail.delete')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

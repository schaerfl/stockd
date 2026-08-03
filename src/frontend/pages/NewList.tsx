import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, X, FileText, Check, ChevronRight, Store } from 'lucide-react';
import { api } from '../lib/api';
import { IconTile } from '../lib/icons';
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
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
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
      setNewStoreName(''); setShowNewStore(false); setStoreError('');
    },
    onError: (err: any) => setStoreError(err?.error || 'Failed to create store'),
  });

  const createMutation = useMutation({
    mutationFn: async () => {
      const result = await api.createList({ name, emoji, store_ids: selectedStoreIds.length > 0 ? selectedStoreIds : undefined });
      if (saveAsTemplate) await api.createTemplate({ name, emoji });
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
    setSelectedStoreIds((prev) => prev.includes(storeId) ? prev.filter((id) => id !== storeId) : [...prev, storeId]);
  }

  return (
    <div className="flex flex-col h-lvh bg-warm-50">
      <div className="px-3.5" style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}>
        <div className="flex items-center justify-between min-h-[38px]">
          <button onClick={() => navigate(-1)} className="text-forest-500 text-[15px]">{t('newList.cancel')}</button>
          <span className="text-[15px] font-semibold">{t('newList.title')}</span>
          <button onClick={() => createMutation.mutate()} disabled={!name || createMutation.isPending}
            className="text-forest-500 text-[15px] font-semibold disabled:text-[var(--color-label-3)]">{t('newList.create')}</button>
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
            {t('newList.iconLabel')}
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
            <label>{t('newList.nameLabel')}</label>
            <input type="text" placeholder={t('newList.namePlaceholder')} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </div>
        </div>

        {/* Members */}
        {household?.members && household.members.length > 1 && (
          <>
            <p className="sh">{t('newList.shareWith')}</p>
            <div className="grp mb-4">
              {household.members.map((m) => (
                <div key={m.id} className="row">
                  <div className="ic" style={{ background: 'var(--color-tint)', color: '#fff' }}>
                    {m.username.charAt(0).toUpperCase()}
                  </div>
                  <div className="nm"><div className="t">{m.username}</div></div>
                  <Check size={16} className="text-forest-500" strokeWidth={2.4} />
                </div>
              ))}
            </div>
          </>
        )}

        {/* Stores */}
        <p className="sh">{t('newList.storesLabel')}</p>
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
              <Plus size={12} /> {t('newList.newStore')}
            </button>
          )}
        </div>

        {showNewStore && (
          <div className="grp mb-4">
            {storeError && <p className="text-xs text-red-500 px-4 pt-3">{storeError}</p>}
            <div className="flex items-center gap-2 p-3">
              <input type="text" placeholder={t('newList.storeName')} value={newStoreName}
                onChange={(e) => setNewStoreName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && newStoreName.trim()) createStoreMutation.mutate(newStoreName.trim()); }}
                className="flex-1 px-3 py-2 rounded-lg bg-[var(--color-fill)] outline-none text-[15px]"
                autoFocus />
              <button onClick={() => { if (newStoreName.trim()) createStoreMutation.mutate(newStoreName.trim()); }}
                disabled={!newStoreName.trim() || createStoreMutation.isPending}
                className="px-3 py-2 rounded-lg bg-forest-500 text-white text-[13px] font-semibold disabled:opacity-50">
                {t('newList.addStore')}
              </button>
              <button onClick={() => { setShowNewStore(false); setNewStoreName(''); setStoreError(''); }}
                className="hbtn"><X size={14} /></button>
            </div>
          </div>
        )}

        {/* Save as template */}
        <button onClick={() => setSaveAsTemplate(!saveAsTemplate)} className="grp w-full text-left mb-6">
          <div className="row">
            <div className={`cbx ${saveAsTemplate ? 'on' : ''}`}>
              <svg viewBox="0 0 24 24"><path d="M5 12l5 5L20 7" /></svg>
            </div>
            <div className="nm">
              <div className="t">{t('newList.saveAsTemplate')}</div>
              <div className="s">{t('newList.saveAsTemplateHint')}</div>
            </div>
          </div>
        </button>

        <button onClick={() => createMutation.mutate()} disabled={!name || createMutation.isPending} className="cta">
          {createMutation.isPending ? t('newList.creating') : t('newList.createList')}
        </button>

        {/* Start from */}
        {(templates.length > 0 || true) && (
          <>
            <p className="sh mt-6">{t('newList.orFromTemplate')}</p>
            <div className="grp">
              {templates.map((tpl) => (
                <div key={tpl.id} onClick={() => fromTemplateMutation.mutate(tpl.id)} className="row">
                  <IconTile emoji={tpl.emoji} name={tpl.name} size={40} />
                  <div className="nm">
                    <div className="t">{tpl.name}</div>
                    <div className="s">{t('templates.itemCount', { count: String(tpl.item_count) })}</div>
                  </div>
                  <ChevronRight size={14} className="text-[var(--color-label-3)] shrink-0" strokeWidth={2.2} />
                </div>
              ))}
              <div className="row" onClick={() => navigate('/templates')}>
                <div className="ic">
                  <FileText size={15} className="text-forest-500" strokeWidth={1.7} />
                </div>
                <div className="nm">
                  <div className="t">{t('newList.manageTemplates')}</div>
                </div>
                <ChevronRight size={14} className="text-[var(--color-label-3)] shrink-0" strokeWidth={2.2} />
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Xmark, FileContent, Check } from '../lib/ui-icons';
import { api } from '../lib/api';
import { CategoryGlyph, resolveTone } from '../lib/icons';
import PageHeader from '../components/PageHeader';
import Toggle from '../components/Toggle';
import ListIconPicker from '../components/ListIconPicker';
import { useI18n } from '../i18n/I18nContext';
import { pressable } from '../lib/a11y';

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

  const { data: stores = [] } = useQuery({ queryKey: ['stores'], queryFn: api.getStores });
  const { data: templates = [] } = useQuery({ queryKey: ['templates'], queryFn: api.getTemplates });

  const createStoreMutation = useMutation({
    mutationFn: (storeName: string) => api.createStore({ name: storeName }),
    onSuccess: (store) => {
      qc.invalidateQueries({ queryKey: ['stores'] });
      setSelectedStoreIds((prev) => [...prev, store.id]);
      setNewStoreName(''); setShowNewStore(false); setStoreError('');
    },
    onError: (err: any) => setStoreError(err?.error || t('errors.createStore')),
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
      <PageHeader
        title={t('newList.title')}
        back={{ label: t('newList.cancel'), onClick: () => navigate(-1) }}
        actions={
          <button onClick={() => navigate(-1)} className="h-11 px-3 text-[15px] font-bold text-[var(--color-tint)]">
            {t('newList.cancel')}
          </button>
        }
      />

      <div className="flex-1 overflow-y-auto px-4 pt-1 pb-6 scroll-container flex flex-col gap-3">
        <div>
          <label htmlFor="list-name" className="lbl">{t('newList.nameLabel')}</label>
          <input id="list-name" type="text" className="input" placeholder={t('newList.namePlaceholder')}
            value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </div>

        <div>
          <span className="lbl">{t('newList.iconLabel')}</span>
          <ListIconPicker value={emoji} onChange={setEmoji} label={t('newList.iconLabel')} />
        </div>

        {/* Stores */}
        <div>
          <span className="lbl">{t('newList.storesLabel')}</span>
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
                <Plus size={14} /> {t('newList.newStore')}
              </button>
            )}
          </div>
        </div>

        {showNewStore && (
          <div className="grp p-3 flex flex-col gap-2">
            {storeError && <p className="text-[13px] text-[var(--color-warn)] px-1">{storeError}</p>}
            <div className="flex items-center gap-2">
              <input type="text" placeholder={t('newList.storeName')} value={newStoreName}
                onChange={(e) => setNewStoreName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && newStoreName.trim()) createStoreMutation.mutate(newStoreName.trim()); }}
                className="input flex-1" autoFocus />
              <button onClick={() => { if (newStoreName.trim()) createStoreMutation.mutate(newStoreName.trim()); }}
                disabled={!newStoreName.trim() || createStoreMutation.isPending}
                className="h-[50px] px-4 rounded-[14px] bg-[var(--color-brand)] text-[var(--color-on-brand)] text-[14px] font-bold disabled:opacity-50">
                {t('newList.addStore')}
              </button>
              <button onClick={() => { setShowNewStore(false); setNewStoreName(''); setStoreError(''); }}
                className="hbtn" aria-label={t('common.cancel')}><Xmark size={16} /></button>
            </div>
          </div>
        )}

        {/* Save as template */}
        <div className="grp">
          <div className="row" {...pressable(() => setSaveAsTemplate(!saveAsTemplate))}>
            <div className="nm">
              <div className="t">{t('newList.saveAsTemplate')}</div>
              <div className="s">{t('newList.saveAsTemplateHint')}</div>
            </div>
            <Toggle on={saveAsTemplate} onChange={setSaveAsTemplate} label={t('newList.saveAsTemplate')} />
          </div>
        </div>

        {/* Start from a template */}
        <div>
          <span className="lbl">{t('newList.orFromTemplate')}</span>
          <div className="flex gap-2 flex-wrap">
            {templates.map((tpl) => (
              <button key={tpl.id} onClick={() => fromTemplateMutation.mutate(tpl.id)}
                disabled={fromTemplateMutation.isPending} className="chip">
                <span style={{ color: `var(--cat-${resolveTone(tpl.emoji, tpl.name)}-fg)` }} className="flex">
                  <CategoryGlyph emoji={tpl.emoji} name={tpl.name} size={15} />
                </span>
                {tpl.name}
              </button>
            ))}
            <button onClick={() => navigate('/templates')} className="chip" style={{ borderStyle: 'dashed' }}>
              <FileContent size={14} /> {t('newList.manageTemplates')}
            </button>
          </div>
        </div>
      </div>

      <div className="shrink-0 px-4 pt-2" style={{ paddingBottom: 'max(16px, env(safe-area-inset-bottom))' }}>
        <button onClick={() => createMutation.mutate()} disabled={!name || createMutation.isPending} className="cta">
          {createMutation.isPending ? t('newList.creating') : t('newList.createList')}
        </button>
      </div>
    </div>
  );
}

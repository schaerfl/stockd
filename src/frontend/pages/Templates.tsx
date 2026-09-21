import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { Xmark } from '../lib/ui-icons';
import TabBar from '../components/TabBar';
import ListIconPicker from '../components/ListIconPicker';
import { api } from '../lib/api';
import Fab from '../components/Fab';
import Modal from '../components/Modal';
import { pressable } from '../lib/a11y';
import { IconTile } from '../lib/icons';
import { useI18n } from '../i18n/I18nContext';
import SwipeToDelete from '../components/SwipeToDelete';
import { useUndo } from '../components/UndoToast';
import PageHeader from '../components/PageHeader';

const EMOJIS = ['📋', '🛒', '🍎', '🧹', '🎉', '🏠', '💊', '🐾', '🧳', '🎄', '🍳', '🥗'];

export default function Templates() {
  const { t } = useI18n();
  const { deleteWithUndo, isPendingDelete } = useUndo();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEmoji, setNewEmoji] = useState('📋');

  const { data: templates = [], isLoading } = useQuery({ queryKey: ['templates'], queryFn: api.getTemplates });

  const createMutation = useMutation({
    mutationFn: () => api.createTemplate({ name: newName.trim(), emoji: newEmoji }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['templates'] });
      setShowCreate(false); setNewName(''); setNewEmoji('📋');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteTemplate(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['templates'] }),
  });

  const createListMutation = useMutation({
    mutationFn: (templateId: string) => api.createListFromTemplate(templateId),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ['lists'] });
      navigate(`/lists/${data.id}`);
    },
  });

  return (
    <div className="flex flex-col h-lvh bg-warm-50 relative">
      <PageHeader
        title={t('templates.title')}
        tag={templates.length > 0 ? String(templates.length) : undefined}
        back={{ label: t('templates.back'), onClick: () => navigate('/') }}
      />

      <div className="flex-1 overflow-y-auto px-4 pt-1 pb-tabbar scroll-container flex flex-col gap-2">
        {isLoading && <div className="text-center text-muted py-8 text-sm">{t('home.loading')}</div>}

        {!isLoading && templates.length === 0 && (
          <div className="text-center py-12">
            <p className="text-4xl mb-3">📋</p>
            <p className="text-muted text-sm mb-4">{t('templates.empty')}</p>
            <button onClick={() => setShowCreate(true)} className="cta max-w-[16rem] mx-auto">
              {t('templates.createFirst')}
            </button>
          </div>
        )}

        {/* One card per template, with a preview of its contents as chips —
            the list rows gave no sense of what a template actually holds. */}
        {templates.filter((tpl) => !isPendingDelete(tpl.id)).map((tpl) => (
          <SwipeToDelete key={tpl.id} onDelete={() => deleteWithUndo({ id: tpl.id, message: t('undo.templateDeleted', { name: tpl.name }), onCommit: () => deleteMutation.mutate(tpl.id) })}>
            <div className="bg-[var(--color-warm-100)] border border-[var(--color-separator)] rounded-[20px] p-3.5 flex flex-col gap-3"
              {...pressable(() => navigate(`/templates/${tpl.id}`))}>
              <div className="flex items-center gap-3">
                <IconTile emoji={tpl.emoji} name={tpl.name} size={44} />
                <div className="flex-1 min-w-0">
                  <div className="text-[17px] font-bold tracking-[-0.015em] truncate">{tpl.name}</div>
                  <div className="text-[12.5px] text-[var(--color-label-2)] mt-0.5">
                    {t(tpl.item_count === 1 ? 'templates.itemCount' : 'templates.itemsCount', { count: String(tpl.item_count) })}
                  </div>
                </div>
                <button onClick={(e) => { e.stopPropagation(); createListMutation.mutate(tpl.id); }}
                  className="tpl-use shrink-0">
                  {t('templates.use')}
                </button>
              </div>

              {tpl.items.length > 0 && (
                <>
                  <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
                    {tpl.items.slice(0, 3).map((i) => (
                      <span key={i.id} className="tpl-chip">{i.name}</span>
                    ))}
                    {tpl.item_count > 3 && (
                      <span className="tpl-chip more">+{tpl.item_count - 3}</span>
                    )}
                  </div>
                </>
              )}
            </div>
          </SwipeToDelete>
        ))}
      </div>

      <Fab onClick={() => setShowCreate(true)} label={t('fab.newTemplate')} />

      {/* Create modal */}
      {showCreate && (
        <Modal align="end" onClose={() => setShowCreate(false)}
          className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet max-h-[92lvh] overflow-y-auto"
          style={{ paddingBottom: 'max(20px, env(safe-area-inset-bottom))' }}>
            <div className="sheet-grabber" />
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-[20px] font-extrabold tracking-[-0.02em]">{t('templates.createTitle')}</h3>
              <button onClick={() => setShowCreate(false)} aria-label={t('common.close')} className="hbtn"><Xmark size={16} /></button>
            </div>
            <div className="flex flex-col gap-3">
              <div>
                <label htmlFor="tpl-name" className="lbl">{t('templates.name')}</label>
                <input id="tpl-name" type="text" className="input" value={newName} onChange={(e) => setNewName(e.target.value)}
                  placeholder={t('templates.namePlaceholder')} autoFocus />
              </div>
              <div>
                <span className="lbl">{t('templates.emoji')}</span>
                <ListIconPicker value={newEmoji} onChange={setNewEmoji} label={t('templates.emoji')} emojis={EMOJIS} />
              </div>
              <button onClick={() => createMutation.mutate()} disabled={!newName.trim() || createMutation.isPending} className="cta">
                {t('templates.create')}
              </button>
            </div>
        </Modal>
      )}

      <TabBar />
    </div>
  );
}

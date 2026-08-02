import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { ChevronLeft, Plus, Play, X, ChevronRight } from 'lucide-react';
import { api } from '../lib/api';
import { IconTile } from '../lib/icons';
import { useI18n } from '../i18n/I18nContext';
import SwipeToDelete from '../components/SwipeToDelete';

const EMOJIS = ['📋', '🛒', '🍎', '🧹', '🎉', '🏠', '💊', '🐾', '🧳', '🎄', '🍳', '🥗'];

export default function Templates() {
  const { t } = useI18n();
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
      <div className="px-3.5" style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}>
        <div className="flex items-center justify-between min-h-[38px]">
          <button onClick={() => navigate('/')} className="flex items-center gap-0.5 text-forest-500 text-[15px]">
            <ChevronLeft size={18} strokeWidth={2.2} /> {t('templates.back')}
          </button>
          <button onClick={() => setShowCreate(true)} className="hbtn">
            <Plus size={15} strokeWidth={2} />
          </button>
        </div>
      </div>

      <div className="lt-block">
        <h1>{t('templates.title')}</h1>
        <p className="sub">{t('templates.subtitle')}</p>
      </div>

      <div className="flex-1 overflow-y-auto px-3.5 pt-2 pb-32 scroll-container">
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

        {templates.length > 0 && (
          <div className="grp">
            {templates.map((tpl) => (
              <SwipeToDelete key={tpl.id} onDelete={() => deleteMutation.mutate(tpl.id)}>
                <div className="row" onClick={() => navigate(`/templates/${tpl.id}`)}>
                  <IconTile emoji={tpl.emoji} name={tpl.name} size={40} />
                  <div className="nm">
                    <div className="t">{tpl.name}</div>
                    <div className="s">
                      {t('templates.itemCount', { count: String(tpl.item_count) })}
                      {tpl.items.length > 0 && ` · ${tpl.items.slice(0, 3).map((i) => i.name).join(', ')}${tpl.items.length > 3 ? '…' : ''}`}
                    </div>
                  </div>
                  <button onClick={(e) => { e.stopPropagation(); createListMutation.mutate(tpl.id); }} className="hbtn shrink-0">
                    <Play size={13} strokeWidth={1.8} />
                  </button>
                  <ChevronRight size={14} className="text-[var(--color-label-3)] shrink-0" strokeWidth={2.2} />
                </div>
              </SwipeToDelete>
            ))}
          </div>
        )}
      </div>

      {templates.length > 0 && (
        <button onClick={() => setShowCreate(true)} className="fab absolute right-4"
          style={{ bottom: 'calc(env(safe-area-inset-bottom) + 24px)' }}>
          <Plus size={20} strokeWidth={2.2} />
        </button>
      )}

      {/* Create modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 modal-backdrop" onClick={() => setShowCreate(false)}>
          <div className="bg-white rounded-t-3xl p-5 w-full max-w-lg modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold text-forest-500">{t('templates.createTitle')}</h3>
              <button onClick={() => setShowCreate(false)}><X size={20} className="text-muted" /></button>
            </div>
            <div className="space-y-3">
              <div className="grp">
                <div className="field">
                  <label>{t('templates.name')}</label>
                  <input type="text" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={t('templates.namePlaceholder')} autoFocus />
                </div>
              </div>
              <div>
                <p className="sh m-0 mb-2">{t('templates.emoji')}</p>
                <div className="flex gap-2 flex-wrap">
                  {EMOJIS.map((e) => (
                    <button key={e} onClick={() => setNewEmoji(e)}
                      className={`w-10 h-10 rounded-xl flex items-center justify-center text-lg transition-all
                        ${newEmoji === e ? 'bg-forest-500 text-white' : 'bg-[var(--color-fill)]'}`}>
                      {e}
                    </button>
                  ))}
                </div>
              </div>
              <button onClick={() => createMutation.mutate()} disabled={!newName.trim() || createMutation.isPending} className="cta">
                {t('templates.create')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

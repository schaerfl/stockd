import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { ChevronLeft, Plus, Trash2, Play, X } from 'lucide-react';
import { api } from '../lib/api';
import { useI18n } from '../i18n/I18nContext';
import SwipeToDelete from '../components/SwipeToDelete';

export default function Templates() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEmoji, setNewEmoji] = useState('📋');

  const { data: templates = [], isLoading } = useQuery({
    queryKey: ['templates'],
    queryFn: api.getTemplates,
  });

  const createMutation = useMutation({
    mutationFn: () => api.createTemplate({ name: newName.trim(), emoji: newEmoji }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['templates'] });
      setShowCreate(false);
      setNewName('');
      setNewEmoji('📋');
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

  const EMOJIS = ['📋', '🛒', '🍎', '🧹', '🎉', '🏠', '💊', '🐾', '🧳', '🎄', '🍳', '🥗'];

  return (
    <div className="flex flex-col min-h-screen bg-warm-50">
      {/* Header */}
      <div className="bg-forest-500 px-4 pb-4" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
        <div className="flex items-center justify-between mb-1">
          <button onClick={() => navigate('/')} className="flex items-center gap-1 text-white/80 text-sm font-bold">
            <ChevronLeft size={14} /> {t('templates.back')}
          </button>
          <button onClick={() => setShowCreate(true)}
            className="w-9 h-9 rounded-full bg-white/15 flex items-center justify-center">
            <Plus size={15} className="text-white" strokeWidth={2.5} />
          </button>
        </div>
        <h1 className="text-xl font-bold text-white">{t('templates.title')}</h1>
        <p className="text-white/45 text-xs mt-0.5">{t('templates.subtitle')}</p>
      </div>

      <div className="flex-1 overflow-y-auto px-3.5 pt-2 pb-6">
        {isLoading && <div className="text-center text-muted py-8">{t('home.loading')}</div>}

        {!isLoading && templates.length === 0 && (
          <div className="text-center py-12">
            <p className="text-4xl mb-3">📋</p>
            <p className="text-muted text-sm">{t('templates.empty')}</p>
            <button onClick={() => setShowCreate(true)}
              className="mt-3 px-5 py-2.5 bg-forest-500 text-white rounded-xl font-bold text-sm">
              {t('templates.createFirst')}
            </button>
          </div>
        )}

        {templates.map((tpl) => (
          <SwipeToDelete key={tpl.id} onDelete={() => deleteMutation.mutate(tpl.id)}>
            <div className="bg-white rounded-2xl border border-forest-500/7 mb-2 overflow-hidden">
              <div className="flex items-center gap-3 p-3.5">
                <div className="w-11 h-11 rounded-xl bg-forest-50 flex items-center justify-center text-xl shrink-0">
                  {tpl.emoji}
                </div>
                <div className="flex-1 min-w-0" onClick={() => navigate(`/templates/${tpl.id}`)}>
                  <div className="text-[15px] font-bold text-forest-500 truncate">{tpl.name}</div>
                  <div className="text-xs text-muted mt-0.5">
                    {t('templates.itemCount', { count: String(tpl.item_count) })}
                  </div>
                </div>
                <button onClick={() => createListMutation.mutate(tpl.id)}
                  className="w-9 h-9 rounded-full bg-forest-50 flex items-center justify-center shrink-0">
                  <Play size={14} className="text-forest-500" />
                </button>
              </div>
              {tpl.items.length > 0 && (
                <div className="px-3.5 pb-3 -mt-1">
                  <p className="text-xs text-muted truncate">
                    {tpl.items.slice(0, 5).map((i) => i.name).join(', ')}
                    {tpl.items.length > 5 && ` +${tpl.items.length - 5}`}
                  </p>
                </div>
              )}
            </div>
          </SwipeToDelete>
        ))}
      </div>

      {/* Create template modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 modal-backdrop" onClick={() => setShowCreate(false)}>
          <div className="bg-white rounded-t-3xl p-5 w-full max-w-lg modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-forest-500">{t('templates.createTitle')}</h3>
              <button onClick={() => setShowCreate(false)}>
                <X size={20} className="text-muted" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="text-xs font-semibold text-muted block mb-1">{t('templates.name')}</label>
                <input type="text" value={newName} onChange={(e) => setNewName(e.target.value)}
                  placeholder={t('templates.namePlaceholder')}
                  className="w-full px-3 py-2.5 rounded-xl bg-warm-50 border border-forest-500/10 text-[15px] text-forest-500" />
              </div>
              <div>
                <label className="text-xs font-semibold text-muted block mb-1">{t('templates.emoji')}</label>
                <div className="flex gap-2 flex-wrap">
                  {EMOJIS.map((e) => (
                    <button key={e} onClick={() => setNewEmoji(e)}
                      className={`w-10 h-10 rounded-xl flex items-center justify-center text-lg ${newEmoji === e ? 'bg-forest-500 ring-2 ring-forest-500' : 'bg-warm-50'}`}>
                      {e}
                    </button>
                  ))}
                </div>
              </div>
              <button onClick={() => createMutation.mutate()}
                disabled={!newName.trim() || createMutation.isPending}
                className="w-full py-3 rounded-xl bg-forest-500 text-white font-bold text-sm disabled:opacity-50">
                {t('templates.create')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

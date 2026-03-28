import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Users, Archive, FileText } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../hooks/useAuth';
import { useI18n } from '../i18n/I18nContext';
import TabBar from '../components/TabBar';
import Avatar from '../components/Avatar';
import SwipeToDelete from '../components/SwipeToDelete';
import { usePullToRefresh } from '../hooks/usePullToRefresh';
import { useOfflineQueue } from '../hooks/useOfflineQueue';

export default function Home() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { user } = useAuth();
  const { t } = useI18n();
  const { data: lists = [], isLoading } = useQuery({ queryKey: ['lists'], queryFn: api.getLists });
  const { data: history = [] } = useQuery({ queryKey: ['history'], queryFn: () => api.getHistory() });
  const { data: archivedLists = [] } = useQuery({ queryKey: ['archivedLists'], queryFn: api.getArchivedLists });
  const { data: templates = [] } = useQuery({ queryKey: ['templates'], queryFn: api.getTemplates });
  const scrollRef = useRef<HTMLDivElement>(null);
  const { pendingCount } = useOfflineQueue();
  const [showArchived, setShowArchived] = useState(false);

  const deleteListMutation = useMutation({
    mutationFn: (listId: string) => api.deleteList(listId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lists'] }),
  });

  const unarchiveMutation = useMutation({
    mutationFn: (listId: string) => api.updateList(listId, { is_archived: false }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['lists'] });
      qc.invalidateQueries({ queryKey: ['archivedLists'] });
    },
  });

  const { pullDistance, refreshing } = usePullToRefresh({
    containerRef: scrollRef,
    onRefresh: async () => {
      await qc.invalidateQueries({ queryKey: ['lists'] });
      await qc.invalidateQueries({ queryKey: ['history'] });
    },
  });

  return (
    <div className="flex flex-col h-dvh bg-warm-50">
      {/* Header */}
      <div className="bg-forest-500 px-4 pb-4" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-2xl font-bold text-white tracking-tight">{t('home.title')}</h1>
            <p className="text-white/45 text-xs mt-0.5">{t('home.household', { name: user?.username ?? '' })}</p>
          </div>
          <div className="flex gap-2 mt-1">
            <button onClick={() => navigate('/family')}
              className="w-9 h-9 rounded-full bg-white/15 flex items-center justify-center">
              <Users size={16} className="text-white" />
            </button>
            <button onClick={() => navigate('/lists/new')}
              className="w-9 h-9 rounded-full bg-white/15 flex items-center justify-center">
              <Plus size={16} className="text-white" strokeWidth={2.5} />
            </button>
          </div>
        </div>
      </div>

      {/* Offline queue badge */}
      {pendingCount > 0 && (
        <div className="mx-3.5 mt-2 px-3.5 py-2 bg-amber-50 border border-amber-200 rounded-xl text-amber-700 text-xs font-medium">
          {t('home.pendingChanges', { count: pendingCount, type: pendingCount === 1 ? t('home.pendingChange') : t('home.pendingChanges.plural') })}
        </div>
      )}

      {/* Pull to refresh indicator */}
      {pullDistance > 0 && (
        <div className="flex items-center justify-center py-2 text-muted text-xs">
          {refreshing ? t('home.pullLoading') : pullDistance >= 60 ? t('home.pullReady') : t('home.pullPulling')}
        </div>
      )}

      {/* Content */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-3.5 pb-3 scroll-container flex flex-col">
        <p className="text-[11px] font-bold tracking-wider uppercase text-muted mt-4 mb-2">{t('home.activeLists')}</p>

        {isLoading && <div className="text-center text-muted py-8">{t('home.loading')}</div>}

        {lists.map((list) => {
          const progress = list.total_items > 0
            ? Math.round((list.checked_items / list.total_items) * 100)
            : 0;
          const remaining = list.total_items - list.checked_items;

          return (
            <div key={list.id} className="mb-2">
            <SwipeToDelete onDelete={() => deleteListMutation.mutate(list.id)}>
              <div onClick={() => navigate(`/lists/${list.id}`)}
                className="bg-white rounded-2xl border border-forest-500/7 cursor-pointer active:scale-[0.98] transition-transform">
                <div className="flex items-center gap-3 p-3.5">
                  <div className="w-11 h-11 rounded-xl bg-forest-50 flex items-center justify-center text-xl shrink-0">
                    {list.emoji}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-[15px] font-bold text-forest-500 truncate">{list.name}</div>
                    <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                      <div className="flex -space-x-1">
                        {list.members.slice(0, 3).map((m) => (
                          <Avatar key={m.id} name={m.username} size={20} />
                        ))}
                      </div>
                      {list.stores && list.stores.length > 0 ? (
                        <span className="text-xs text-muted truncate">{list.stores.map((s) => s.name).join(', ')}</span>
                      ) : (
                        <span className="text-xs text-muted">{t('home.members', { count: list.members.length })}</span>
                      )}
                    </div>
                  </div>
                  <div className="text-xs font-bold bg-forest-500 text-white px-2.5 py-0.5 rounded-full shrink-0">
                    {remaining > 0 ? t('home.remaining', { count: remaining }) : '✓'}
                  </div>
                </div>
                <div className="h-1 bg-forest-50 mx-3.5 mb-3 rounded-full">
                  <div className="h-full bg-forest-500 rounded-full transition-all" style={{ width: `${progress}%` }} />
                </div>
              </div>
            </SwipeToDelete>
            </div>
          );
        })}

        {!isLoading && lists.length === 0 && (
          <div className="flex flex-col items-center justify-center flex-1">
            <p className="text-muted text-sm">{t('home.noLists')}</p>
            <button onClick={() => navigate('/lists/new')}
              className="mt-3 px-5 py-2.5 bg-forest-500 text-white rounded-xl font-bold text-sm">
              {t('home.createFirstList')}
            </button>
          </div>
        )}

        {/* Templates shortcut */}
        {templates.length > 0 && (
          <>
            <p className="text-[11px] font-bold tracking-wider uppercase text-muted mt-5 mb-2">{t('home.templates')}</p>
            <div className="flex gap-2 overflow-x-auto pb-1">
              {templates.map((tpl) => (
                <button key={tpl.id} onClick={() => navigate(`/templates/${tpl.id}`)}
                  className="flex-shrink-0 bg-white rounded-2xl border border-forest-500/7 px-3.5 py-2.5 flex items-center gap-2">
                  <span className="text-base">{tpl.emoji}</span>
                  <span className="text-[13px] font-semibold text-forest-500 whitespace-nowrap">{tpl.name}</span>
                </button>
              ))}
              <button onClick={() => navigate('/templates')}
                className="flex-shrink-0 bg-white rounded-2xl border border-dashed border-forest-500/20 px-3.5 py-2.5 flex items-center gap-1.5">
                <Plus size={12} className="text-forest-500/50" />
                <span className="text-[13px] font-semibold text-forest-500/50 whitespace-nowrap">{t('home.newTemplate')}</span>
              </button>
            </div>
          </>
        )}
        {templates.length === 0 && (
          <button onClick={() => navigate('/templates')}
            className="mt-4 w-full bg-white rounded-2xl border border-forest-500/7 p-3.5 flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-forest-50 flex items-center justify-center">
              <FileText size={16} className="text-forest-500" />
            </div>
            <div className="flex-1">
              <span className="text-[15px] font-semibold text-forest-500">{t('home.templatesTitle')}</span>
              <p className="text-xs text-muted">{t('home.templatesHint')}</p>
            </div>
          </button>
        )}

        {/* Quick Add */}
        {history.length > 0 && (
          <>
            <p className="text-[11px] font-bold tracking-wider uppercase text-muted mt-5 mb-2">{t('home.quickAdd')}</p>
            <div className="bg-white rounded-2xl border border-forest-500/7 overflow-hidden">
              {history.slice(0, 3).map((item, i) => (
                <div key={item.id}
                  className={`flex items-center gap-3 px-3.5 py-2.5 ${i < Math.min(history.length, 3) - 1 ? 'border-b border-forest-500/7' : ''}`}>
                  <div className="w-9 h-9 rounded-lg bg-forest-50 flex items-center justify-center text-base">
                    {item.category_emoji || '🛒'}
                  </div>
                  <span className="flex-1 text-[15px] text-forest-500 font-medium">{item.name}</span>
                  <span className="text-forest-500 text-[13px] font-bold">+ Add</span>
                </div>
              ))}
            </div>
          </>
        )}

        {/* Archived Lists */}
        {archivedLists.length > 0 && (
          <>
            <button onClick={() => setShowArchived(!showArchived)}
              className="flex items-center gap-2 mt-5 mb-2">
              <Archive size={11} className="text-muted" />
              <p className="text-[11px] font-bold tracking-wider uppercase text-muted">{t('home.archivedLists')}</p>
              <span className="text-[11px] text-muted">({archivedLists.length})</span>
            </button>
            {showArchived && archivedLists.map((list) => (
              <div key={list.id} className="mb-1.5">
              <SwipeToDelete onDelete={() => unarchiveMutation.mutate(list.id)} label={t('home.unarchive')} bgColor="bg-forest-500">
                <div onClick={() => navigate(`/lists/${list.id}`)}
                  className="bg-white rounded-2xl border border-forest-500/7 cursor-pointer opacity-70">
                  <div className="flex items-center gap-3 p-3.5">
                    <div className="w-11 h-11 rounded-xl bg-forest-50 flex items-center justify-center text-xl shrink-0">
                      {list.emoji}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-[15px] font-bold text-forest-500 truncate">{list.name}</div>
                      <div className="text-xs text-muted">
                        {list.checked_items}/{list.total_items}
                        {list.archived_at && new Date(list.archived_at).getFullYear() > 2000
                          ? ` · ${new Date(list.archived_at).toLocaleDateString()}`
                          : ''}
                      </div>
                    </div>
                    <Archive size={14} className="text-muted shrink-0" />
                  </div>
                </div>
              </SwipeToDelete>
              </div>
            ))}
          </>
        )}
      </div>

      <TabBar />
    </div>
  );
}

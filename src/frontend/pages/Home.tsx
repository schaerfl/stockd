import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Users, Archive, FileText, ChevronRight } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../hooks/useAuth';
import { useI18n } from '../i18n/I18nContext';
import TabBar from '../components/TabBar';
import Avatar from '../components/Avatar';
import SwipeToDelete from '../components/SwipeToDelete';
import { IconTile, CategoryGlyph } from '../lib/icons';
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

  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

  return (
    <div className="has-tab-bar flex flex-col h-lvh bg-warm-50 relative">
      {/* iOS-style top bar with right cluster */}
      <div className="px-3.5 pt-2" style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}>
        <div className="flex items-center justify-end gap-1.5 min-h-[38px]">
          <button onClick={() => navigate('/family')} className="hbtn">
            <Users size={16} strokeWidth={1.7} />
          </button>
          <button onClick={() => navigate('/lists/new')} className="hbtn">
            <Plus size={16} strokeWidth={2} />
          </button>
        </div>
      </div>

      {/* Large title */}
      <div className="lt-block">
        <h1>{t('home.title')}</h1>
        <p className="sub">{today} · {t('home.household', { name: user?.username ?? '' })}</p>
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
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-3.5 pb-32 scroll-container">
        <p className="sh">{t('home.activeLists')}</p>

        {isLoading && <div className="text-center text-muted py-8 text-sm">{t('home.loading')}</div>}

        {lists.length > 0 && (
          <div className="grp">
            {lists.map((list) => {
              const remaining = list.total_items - list.checked_items;
              const subtitle = list.stores && list.stores.length > 0
                ? `${list.stores.map((s) => s.name).join(', ')} · ${list.checked_items}/${list.total_items}`
                : t('home.members', { count: list.members.length });
              return (
                <SwipeToDelete key={list.id} onDelete={() => deleteListMutation.mutate(list.id)}>
                  <div onClick={() => navigate(`/lists/${list.id}`)} className="row">
                    <IconTile emoji={list.emoji} name={list.name} size={40} />
                    <div className="nm">
                      <div className="t">{list.name}</div>
                      <div className="s flex items-center gap-1.5">
                        <span className="flex -space-x-1.5">
                          {list.members.slice(0, 3).map((m) => (
                            <Avatar key={m.id} name={m.username} size={16} />
                          ))}
                        </span>
                        <span className="truncate">{subtitle}</span>
                      </div>
                    </div>
                    <div className="ac">
                      {remaining > 0 ? remaining : <span className="text-forest-500">✓</span>}
                    </div>
                    <ChevronRight size={14} className="text-[var(--color-label-3)] shrink-0" strokeWidth={2.2} />
                  </div>
                </SwipeToDelete>
              );
            })}
          </div>
        )}

        {!isLoading && lists.length === 0 && (
          <div className="grp">
            <div className="row" onClick={() => navigate('/lists/new')}>
              <div className="ic ic-tile tint">
                <Plus size={16} strokeWidth={2.4} />
              </div>
              <div className="nm">
                <div className="t">{t('home.createFirstList')}</div>
                <div className="s">{t('home.noLists')}</div>
              </div>
              <ChevronRight size={14} className="text-[var(--color-label-3)] shrink-0" strokeWidth={2.2} />
            </div>
          </div>
        )}

        {/* Templates */}
        {templates.length > 0 && (
          <>
            <p className="sh">{t('home.templates')}</p>
            <div className="flex gap-2 overflow-x-auto pb-1 -mx-3.5 px-3.5">
              {templates.map((tpl) => (
                <button key={tpl.id} onClick={() => navigate(`/templates/${tpl.id}`)} className="chip flex-shrink-0">
                  <CategoryGlyph emoji={tpl.emoji} name={tpl.name} size={14} />
                  <span className="whitespace-nowrap">{tpl.name}</span>
                </button>
              ))}
              <button onClick={() => navigate('/templates')}
                className="chip flex-shrink-0"
                style={{ background: 'transparent', border: '1px dashed var(--color-label-3)', color: 'var(--color-label-2)' }}>
                <Plus size={12} />
                <span className="whitespace-nowrap">{t('home.newTemplate')}</span>
              </button>
            </div>
          </>
        )}
        {templates.length === 0 && (
          <button onClick={() => navigate('/templates')} className="grp w-full text-left mt-4">
            <div className="row">
              <div className="ic">
                <FileText size={15} className="text-forest-500" strokeWidth={1.8} />
              </div>
              <div className="nm">
                <div className="t">{t('home.templatesTitle')}</div>
                <div className="s">{t('home.templatesHint')}</div>
              </div>
              <ChevronRight size={14} className="text-[var(--color-label-3)] shrink-0" strokeWidth={2.2} />
            </div>
          </button>
        )}

        {/* Quick Add */}
        {history.length > 0 && (
          <>
            <p className="sh">{t('home.quickAdd')}</p>
            <div className="flex flex-wrap gap-2">
              {history.slice(0, 6).map((item) => (
                <span key={item.id} className="chip">
                  <CategoryGlyph emoji={item.category_emoji} size={14} />
                  <span>{item.name}</span>
                </span>
              ))}
            </div>
          </>
        )}

        {/* Archived */}
        {archivedLists.length > 0 && (
          <>
            <button onClick={() => setShowArchived(!showArchived)} className="flex items-center gap-2 mt-5 mb-1.5">
              <Archive size={11} className="text-muted" />
              <p className="sh m-0">{t('home.archivedLists')} ({archivedLists.length})</p>
            </button>
            {showArchived && (
              <div className="grp opacity-80">
                {archivedLists.map((list) => (
                  <SwipeToDelete key={list.id} onDelete={() => unarchiveMutation.mutate(list.id)} label={t('home.unarchive')} bgColor="bg-forest-500">
                    <div onClick={() => navigate(`/lists/${list.id}`)} className="row">
                      <IconTile emoji={list.emoji} name={list.name} size={40} />
                      <div className="nm">
                        <div className="t">{list.name}</div>
                        <div className="s">
                          {list.checked_items}/{list.total_items}
                          {list.archived_at && new Date(list.archived_at).getFullYear() > 2000
                            ? ` · ${new Date(list.archived_at).toLocaleDateString()}`
                            : ''}
                        </div>
                      </div>
                      <Archive size={14} className="text-muted shrink-0" />
                    </div>
                  </SwipeToDelete>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {/* FAB */}
      <button onClick={() => navigate('/lists/new')}
        className="fab absolute right-4"
        style={{ bottom: 'calc(74px + env(safe-area-inset-bottom) + 12px)' }}>
        <Plus size={20} strokeWidth={2.2} />
      </button>

      <TabBar />
    </div>
  );
}

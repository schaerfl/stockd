import { useRef } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Users } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../hooks/useAuth';
import TabBar from '../components/TabBar';
import Avatar from '../components/Avatar';
import { usePullToRefresh } from '../hooks/usePullToRefresh';
import { useOfflineQueue } from '../hooks/useOfflineQueue';

export default function Home() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { user } = useAuth();
  const { data: lists = [], isLoading } = useQuery({ queryKey: ['lists'], queryFn: api.getLists });
  const { data: history = [] } = useQuery({ queryKey: ['history'], queryFn: () => api.getHistory() });
  const scrollRef = useRef<HTMLDivElement>(null);
  const { pendingCount } = useOfflineQueue();

  const { pullDistance, refreshing } = usePullToRefresh({
    containerRef: scrollRef,
    onRefresh: async () => {
      await qc.invalidateQueries({ queryKey: ['lists'] });
      await qc.invalidateQueries({ queryKey: ['history'] });
    },
  });

  return (
    <div className="flex flex-col min-h-screen bg-warm-50">
      {/* Header */}
      <div className="bg-forest-500 px-4 pt-3 pb-4">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-2xl font-bold text-white tracking-tight">Stockd</h1>
            <p className="text-white/45 text-xs mt-0.5">{user?.username}'s household</p>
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
          {pendingCount} pending {pendingCount === 1 ? 'change' : 'changes'} waiting to sync
        </div>
      )}

      {/* Pull to refresh indicator */}
      {pullDistance > 0 && (
        <div className="flex items-center justify-center py-2 text-muted text-xs">
          {refreshing ? 'Refreshing...' : pullDistance >= 60 ? 'Release to refresh' : 'Pull to refresh'}
        </div>
      )}

      {/* Content */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-3.5 pb-3 scroll-container">
        <p className="text-[11px] font-bold tracking-wider uppercase text-muted mt-4 mb-2">Active lists</p>

        {isLoading && <div className="text-center text-muted py-8">Loading...</div>}

        {lists.map((list) => {
          const progress = list.total_items > 0
            ? Math.round((list.checked_items / list.total_items) * 100)
            : 0;
          const remaining = list.total_items - list.checked_items;

          return (
            <div key={list.id} onClick={() => navigate(`/lists/${list.id}`)}
              className="bg-white rounded-2xl border border-forest-500/7 mb-2 cursor-pointer active:scale-[0.98] transition-transform">
              <div className="flex items-center gap-3 p-3.5">
                <div className="w-11 h-11 rounded-xl bg-forest-50 flex items-center justify-center text-xl shrink-0">
                  {list.emoji}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-[15px] font-bold text-forest-500 truncate">{list.name}</div>
                  <div className="flex items-center gap-1.5 mt-0.5">
                    <div className="flex -space-x-1">
                      {list.members.slice(0, 3).map((m) => (
                        <Avatar key={m.id} name={m.username} size={20} />
                      ))}
                    </div>
                    <span className="text-xs text-muted">{list.members.length} members</span>
                  </div>
                </div>
                <div className="text-xs font-bold bg-forest-500 text-white px-2.5 py-0.5 rounded-full shrink-0">
                  {remaining > 0 ? `${remaining} left` : '✓'}
                </div>
              </div>
              <div className="h-1 bg-forest-50 mx-3.5 mb-3 rounded-full">
                <div className="h-full bg-forest-500 rounded-full transition-all" style={{ width: `${progress}%` }} />
              </div>
            </div>
          );
        })}

        {!isLoading && lists.length === 0 && (
          <div className="text-center py-12">
            <p className="text-muted text-sm">No lists yet</p>
            <button onClick={() => navigate('/lists/new')}
              className="mt-3 px-5 py-2.5 bg-forest-500 text-white rounded-xl font-bold text-sm">
              Create your first list
            </button>
          </div>
        )}

        {/* Quick Add */}
        {history.length > 0 && (
          <>
            <p className="text-[11px] font-bold tracking-wider uppercase text-muted mt-5 mb-2">Quick add</p>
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
      </div>

      {/* Scan FAB */}
      <div className="fixed bottom-24 right-4 z-10">
        <button onClick={() => {/* scan feature */}}
          className="w-12 h-12 rounded-full bg-forest-500 flex items-center justify-center shadow-lg shadow-forest-500/40">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" /><circle cx="12" cy="13" r="3" />
          </svg>
        </button>
      </div>

      <TabBar />
    </div>
  );
}

import { useRef } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, Plus, Check } from 'lucide-react';
import { api } from '../lib/api';
import Avatar from '../components/Avatar';
import SwipeToDelete from '../components/SwipeToDelete';
import TabBar from '../components/TabBar';
import { usePullToRefresh } from '../hooks/usePullToRefresh';

export default function ListDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const scrollRef = useRef<HTMLDivElement>(null);

  const { data: lists = [] } = useQuery({ queryKey: ['lists'], queryFn: api.getLists });
  const list = lists.find((l) => l.id === id);

  const { data: groups = [], isLoading } = useQuery({
    queryKey: ['items', id],
    queryFn: () => api.getItems(id!),
    enabled: !!id,
  });

  const toggleMutation = useMutation({
    mutationFn: ({ itemId, checked }: { itemId: string; checked: boolean }) =>
      api.updateItem(id!, itemId, { is_checked: checked }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['items', id] });
      qc.invalidateQueries({ queryKey: ['lists'] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (itemId: string) => api.deleteItem(id!, itemId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['items', id] });
      qc.invalidateQueries({ queryKey: ['lists'] });
    },
  });

  const { pullDistance, refreshing } = usePullToRefresh({
    containerRef: scrollRef,
    onRefresh: async () => {
      await qc.invalidateQueries({ queryKey: ['items', id] });
      await qc.invalidateQueries({ queryKey: ['lists'] });
    },
  });

  const totalItems = groups.reduce((sum, g) => sum + g.items.length, 0);
  const checkedItems = groups.reduce((sum, g) => sum + g.items.filter((i) => i.is_checked).length, 0);
  const progress = totalItems > 0 ? Math.round((checkedItems / totalItems) * 100) : 0;

  return (
    <div className="flex flex-col min-h-screen bg-warm-50">
      {/* Header */}
      <div className="bg-forest-500 px-4 pt-3 pb-3.5">
        <div className="flex items-center justify-between mb-2.5">
          <button onClick={() => navigate('/')} className="flex items-center gap-1 text-white/80 text-sm font-bold">
            <ChevronLeft size={14} /> Lists
          </button>
          <button onClick={() => navigate(`/lists/${id}/items/new`)}
            className="w-9 h-9 rounded-full bg-white/15 flex items-center justify-center">
            <Plus size={15} className="text-white" strokeWidth={2.5} />
          </button>
        </div>
        <div className="flex items-end justify-between">
          <div>
            <h1 className="text-lg font-bold text-white">{list?.name ?? 'List'}</h1>
            <p className="text-white/45 text-xs">{checkedItems} of {totalItems} · {new Date().toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}</p>
          </div>
          <div className="flex -space-x-1">
            {list?.members.slice(0, 3).map((m) => (
              <Avatar key={m.id} name={m.username} size={24} />
            ))}
          </div>
        </div>
        <div className="mt-2.5 h-1 bg-white/18 rounded-full">
          <div className="h-full bg-white/72 rounded-full transition-all" style={{ width: `${progress}%` }} />
        </div>
      </div>

      {/* Pull to refresh indicator */}
      {pullDistance > 0 && (
        <div className="flex items-center justify-center py-2 text-muted text-xs">
          {refreshing ? 'Refreshing...' : pullDistance >= 60 ? 'Release to refresh' : 'Pull to refresh'}
        </div>
      )}

      {/* Items */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-3.5 pt-1 pb-3 scroll-container">
        {isLoading && <div className="text-center text-muted py-8">Loading...</div>}

        {groups.map((group) => (
          <div key={group.category.id}>
            <p className="text-[11px] font-bold tracking-wider uppercase text-forest-500 mt-3.5 mb-1.5">
              {group.category.emoji} {group.category.name}
            </p>
            <div className="bg-white rounded-2xl border border-forest-500/7 overflow-hidden">
              {group.items.map((item, i) => (
                <SwipeToDelete key={item.id} onDelete={() => deleteMutation.mutate(item.id)}>
                  <div
                    onClick={() => toggleMutation.mutate({ itemId: item.id, checked: !item.is_checked })}
                    className={`flex items-center gap-3 px-3.5 py-3 cursor-pointer ${i < group.items.length - 1 ? 'border-b border-forest-500/7' : ''}`}>
                    <div className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 transition-all
                      ${item.is_checked ? 'bg-forest-500 border-2 border-forest-500' : 'border-2 border-forest-100'}`}>
                      {item.is_checked && <Check size={11} className="text-white" strokeWidth={3} />}
                    </div>
                    <span className={`flex-1 text-[15px] transition-all ${item.is_checked ? 'line-through text-muted' : 'text-forest-500'}`}>
                      {item.name}
                    </span>
                    <span className="text-[13px] text-muted">
                      {item.quantity > 1 || item.unit ? `${item.quantity} ${item.unit || 'pcs'}` : ''}
                    </span>
                  </div>
                </SwipeToDelete>
              ))}
            </div>
          </div>
        ))}

        {!isLoading && groups.length === 0 && (
          <div className="text-center py-12">
            <p className="text-muted text-sm">No items yet</p>
            <button onClick={() => navigate(`/lists/${id}/items/new`)}
              className="mt-3 px-5 py-2.5 bg-forest-500 text-white rounded-xl font-bold text-sm">
              Add first item
            </button>
          </div>
        )}
      </div>

      <TabBar />
    </div>
  );
}

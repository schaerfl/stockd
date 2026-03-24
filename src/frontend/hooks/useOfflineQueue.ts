import { useEffect, useCallback, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { getQueue, flushQueue, enqueue, type QueuedAction } from '../lib/offlineQueue';

export function useOfflineQueue() {
  const qc = useQueryClient();
  const [pendingCount, setPendingCount] = useState(0);

  const refreshCount = useCallback(async () => {
    const queue = await getQueue();
    setPendingCount(queue.length);
  }, []);

  const flush = useCallback(async () => {
    const flushed = await flushQueue(async (action: QueuedAction) => {
      const p = action.payload as Record<string, any>;
      switch (action.type) {
        case 'addItem':
          await api.addItem(p.listId, p.data);
          break;
        case 'toggleItem':
          await api.updateItem(p.listId, p.itemId, { is_checked: p.checked });
          break;
        case 'deleteItem':
          await api.deleteItem(p.listId, p.itemId);
          break;
      }
    });
    if (flushed > 0) {
      qc.invalidateQueries({ queryKey: ['items'] });
      qc.invalidateQueries({ queryKey: ['lists'] });
    }
    await refreshCount();
  }, [qc, refreshCount]);

  // Flush when coming back online
  useEffect(() => {
    refreshCount();
    const handleOnline = () => flush();
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [flush, refreshCount]);

  const queueAction = useCallback(async (action: Omit<QueuedAction, 'id' | 'createdAt'>) => {
    await enqueue(action);
    await refreshCount();
  }, [refreshCount]);

  return { pendingCount, flush, queueAction };
}

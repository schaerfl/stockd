import { get, set, del } from 'idb-keyval';

export interface QueuedAction {
  id: string;
  type: 'addItem' | 'toggleItem' | 'deleteItem';
  payload: Record<string, unknown>;
  createdAt: number;
}

const QUEUE_KEY = 'stockd:offlineQueue';

export async function getQueue(): Promise<QueuedAction[]> {
  return (await get<QueuedAction[]>(QUEUE_KEY)) ?? [];
}

export async function enqueue(action: Omit<QueuedAction, 'id' | 'createdAt'>): Promise<void> {
  const queue = await getQueue();
  queue.push({
    ...action,
    id: crypto.randomUUID(),
    createdAt: Date.now(),
  });
  await set(QUEUE_KEY, queue);
}

export async function dequeue(id: string): Promise<void> {
  const queue = await getQueue();
  await set(QUEUE_KEY, queue.filter((a) => a.id !== id));
}

export async function clearQueue(): Promise<void> {
  await del(QUEUE_KEY);
}

export async function flushQueue(
  executor: (action: QueuedAction) => Promise<void>
): Promise<number> {
  const queue = await getQueue();
  let flushed = 0;
  for (const action of queue) {
    try {
      await executor(action);
      await dequeue(action.id);
      flushed++;
    } catch {
      // Stop on first failure — remaining items stay queued
      break;
    }
  }
  return flushed;
}

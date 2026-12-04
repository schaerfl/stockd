import { useEffect, useRef, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';

const RECONNECT_DELAYS = [1000, 2000, 4000, 8000, 16000, 30000];

export function useWebSocket() {
  const qc = useQueryClient();
  const wsRef = useRef<WebSocket | null>(null);
  const retriesRef = useRef(0);
  const mountedRef = useRef(true);

  const connect = useCallback(() => {
    if (!mountedRef.current) return;

    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${location.host}/api/ws`);
    wsRef.current = ws;

    ws.onopen = () => {
      retriesRef.current = 0;
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        switch (msg.type) {
          case 'ITEM_TOGGLED':
            qc.invalidateQueries({ queryKey: ['items', msg.payload.listId] });
            qc.invalidateQueries({ queryKey: ['lists'] });
            // A tick adds to household stock and an untick subtracts, on this
            // device or anyone else's — including the receipt auto-tick, which
            // reaches the client only through this event.
            qc.invalidateQueries({ queryKey: ['stock'] });
            break;
          case 'ITEM_ADDED':
          case 'ITEM_UPDATED':
          case 'ITEM_DELETED':
            // Auto-replenish broadcasts ITEM_ADDED with the row's list_id.
            qc.invalidateQueries({ queryKey: ['items', msg.payload.listId ?? msg.payload.list_id] });
            qc.invalidateQueries({ queryKey: ['lists'] });
            break;
          case 'STOCK_UPDATED':
            qc.invalidateQueries({ queryKey: ['stock'] });
            qc.invalidateQueries({ queryKey: ['searchItems'] });
            break;
          case 'LIST_UPDATED':
            qc.invalidateQueries({ queryKey: ['lists'] });
            qc.invalidateQueries({ queryKey: ['archivedLists'] });
            break;
          case 'LIST_DELETED':
            qc.invalidateQueries({ queryKey: ['lists'] });
            qc.invalidateQueries({ queryKey: ['archivedLists'] });
            qc.invalidateQueries({ queryKey: ['items', msg.payload.id] });
            break;
          case 'TEMPLATES_UPDATED':
            qc.invalidateQueries({ queryKey: ['templates'] });
            break;
          case 'CATEGORIES_UPDATED':
            qc.invalidateQueries({ queryKey: ['categories'] });
            qc.invalidateQueries({ queryKey: ['searchItems'] });
            break;
          case 'STORES_UPDATED':
            qc.invalidateQueries({ queryKey: ['stores'] });
            qc.invalidateQueries({ queryKey: ['lists'] });
            break;
          case 'HOUSEHOLD_UPDATED':
            qc.invalidateQueries({ queryKey: ['household'] });
            qc.invalidateQueries({ queryKey: ['lists'] });
            break;
        }
      } catch { /* ignore */ }
    };

    // Keepalive
    const ping = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'PING' }));
      }
    }, 30_000);

    // Reconnect on close with exponential backoff
    ws.onclose = (ev) => {
      clearInterval(ping);
      if (!mountedRef.current) return;
      // 4001: the server ended this socket because the session ended or the
      // user left the household. Refetch who we are so the app moves to the
      // login or household-setup screen instead of showing stale data.
      if (ev.code === 4001) {
        qc.invalidateQueries({ queryKey: ['auth'] });
        qc.invalidateQueries({ queryKey: ['household'] });
        qc.invalidateQueries({ queryKey: ['lists'] });
      }
      const delay = RECONNECT_DELAYS[Math.min(retriesRef.current, RECONNECT_DELAYS.length - 1)];
      retriesRef.current++;
      setTimeout(connect, delay);
    };

    ws.onerror = () => {
      ws.close();
    };

    return ping;
  }, [qc]);

  useEffect(() => {
    mountedRef.current = true;
    const ping = connect();

    return () => {
      mountedRef.current = false;
      if (ping) clearInterval(ping);
      wsRef.current?.close();
    };
  }, [connect]);
}

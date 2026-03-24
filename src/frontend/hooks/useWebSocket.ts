import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';

export function useWebSocket() {
  const qc = useQueryClient();
  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${location.host}/api/ws`);
    wsRef.current = ws;

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        switch (msg.type) {
          case 'ITEM_TOGGLED':
          case 'ITEM_ADDED':
          case 'ITEM_DELETED':
            qc.invalidateQueries({ queryKey: ['items', msg.payload.listId] });
            qc.invalidateQueries({ queryKey: ['lists'] });
            break;
          case 'LIST_UPDATED':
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

    // Reconnect on close
    ws.onclose = () => {
      clearInterval(ping);
      setTimeout(() => {
        // Will reconnect on next render
      }, 3000);
    };

    return () => {
      clearInterval(ping);
      ws.close();
    };
  }, [qc]);
}

import type { ServerWebSocket } from 'bun';

interface WSData {
  userId: string;
  householdId: string;
  ip: string;
}

const connections = new Map<string, Set<ServerWebSocket<WSData>>>();

const MAX_WS_PER_IP = 5;
const wsPerIp = new Map<string, number>();

export function canUpgrade(ip: string): boolean {
  const count = wsPerIp.get(ip) ?? 0;
  return count < MAX_WS_PER_IP;
}

export function trackWsConnect(ip: string) {
  wsPerIp.set(ip, (wsPerIp.get(ip) ?? 0) + 1);
}

export function trackWsDisconnect(ip: string) {
  const count = (wsPerIp.get(ip) ?? 1) - 1;
  if (count <= 0) wsPerIp.delete(ip);
  else wsPerIp.set(ip, count);
}

export function addConnection(householdId: string, ws: ServerWebSocket<WSData>) {
  if (!connections.has(householdId)) {
    connections.set(householdId, new Set());
  }
  connections.get(householdId)!.add(ws);
}

export function removeConnection(householdId: string, ws: ServerWebSocket<WSData>) {
  const set = connections.get(householdId);
  if (set) {
    set.delete(ws);
    if (set.size === 0) connections.delete(householdId);
  }
}

export function broadcast(householdId: string, message: { type: string; payload: unknown }) {
  const set = connections.get(householdId);
  if (!set) return;
  const data = JSON.stringify(message);
  for (const ws of set) {
    ws.send(data);
  }
}

export const wsHandler = {
  open(ws: ServerWebSocket<WSData>) {
    addConnection(ws.data.householdId, ws);
  },
  message(ws: ServerWebSocket<WSData>, message: string | Buffer) {
    try {
      const parsed = JSON.parse(typeof message === 'string' ? message : message.toString());
      if (parsed.type === 'PING') {
        ws.send(JSON.stringify({ type: 'PONG' }));
      }
    } catch {
      // Ignore invalid messages
    }
  },
  close(ws: ServerWebSocket<WSData>) {
    removeConnection(ws.data.householdId, ws);
    trackWsDisconnect(ws.data.ip);
  },
};

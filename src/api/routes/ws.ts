import type { ServerWebSocket } from 'bun';
import { getRedis, redisGet, redisIncr, redisDecr, redisExpire, redisPublish } from '../lib/redis';

interface WSData {
  userId: string;
  householdId: string;
  ip: string;
}

const connections = new Map<string, Set<ServerWebSocket<WSData>>>();

const MAX_WS_PER_IP = 5;
const wsPerIp = new Map<string, number>();

// Unique id for this pod, stamped on every published WS envelope so a pod can
// skip its own messages coming back over Redis (they were already delivered
// to local connections by broadcast()).
const podId = crypto.randomUUID();

// Safety net for the Redis WS-IP counter: if a pod dies without closing its
// sockets, its INCRs would leak and eventually block the IP on all pods. The
// TTL is refreshed on every connect, so an idle leaked counter expires.
const WS_IP_COUNTER_TTL = 3600;

// @types/bun lags the runtime: psubscribe() exists on Bun.RedisClient
// (verified on Bun 1.3.x) but is missing from the type definitions.
type PatternSubscriber = Bun.RedisClient & {
  psubscribe(pattern: string, listener: (message: string, channel: string) => void): Promise<number>;
};

let subscriber: Bun.RedisClient | null = null;

/**
 * Bridge WS broadcasts across pods via Redis pub/sub. Called once at startup
 * (server.ts). No-op without REDIS_URL — broadcast() then only reaches local
 * connections, exactly as before Redis existed.
 */
export async function initRedisPubSub(): Promise<void> {
  const redis = getRedis();
  if (!redis) return;

  try {
    // A dedicated connection is required: a client in subscriber mode cannot
    // run regular commands.
    const sub = (await redis.duplicate()) as PatternSubscriber;
    await sub.psubscribe('hh:*', (message, channel) => {
      try {
        const envelope = JSON.parse(message) as { podId: string; type: string; payload: unknown };
        if (envelope.podId === podId) return; // own publish — already delivered locally
        fanoutLocal(channel.slice('hh:'.length), JSON.stringify({ type: envelope.type, payload: envelope.payload }));
      } catch {
        // Malformed message — ignore.
      }
    });
    subscriber = sub;
    console.log('[ws] Redis pub/sub enabled (cross-pod broadcasts)');
  } catch (err) {
    console.warn('[ws] Redis pub/sub unavailable — falling back to local broadcasts only:', err);
    subscriber = null;
  }
}

export async function canUpgrade(ip: string): Promise<boolean> {
  const count = await redisGet(`wsip:${ip}`);
  if (count !== null) {
    return Number(count) < MAX_WS_PER_IP;
  }
  // In-memory fallback (no Redis / Redis error)
  return (wsPerIp.get(ip) ?? 0) < MAX_WS_PER_IP;
}

export async function trackWsConnect(ip: string): Promise<void> {
  const count = await redisIncr(`wsip:${ip}`);
  if (count !== null) {
    if (count === 1) await redisExpire(`wsip:${ip}`, WS_IP_COUNTER_TTL);
    return;
  }
  wsPerIp.set(ip, (wsPerIp.get(ip) ?? 0) + 1);
}

export async function trackWsDisconnect(ip: string): Promise<void> {
  const count = await redisDecr(`wsip:${ip}`);
  if (count !== null) {
    return;
  }
  const local = (wsPerIp.get(ip) ?? 1) - 1;
  if (local <= 0) wsPerIp.delete(ip);
  else wsPerIp.set(ip, local);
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

function fanoutLocal(householdId: string, data: string) {
  const set = connections.get(householdId);
  if (!set) return;
  for (const ws of set) {
    ws.send(data);
  }
}

export function broadcast(householdId: string, message: { type: string; payload: unknown }) {
  fanoutLocal(householdId, JSON.stringify(message));
  // Bridge to other pods (no-op without Redis). Fire-and-forget: delivery to
  // local connections must not wait on Redis.
  void redisPublish(`hh:${householdId}`, JSON.stringify({ podId, type: message.type, payload: message.payload }));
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
    void trackWsDisconnect(ws.data.ip);
  },
};

// Referenced so an unused-variable lint doesn't flag it; the subscriber is
// held open for the lifetime of the process.
export function isRedisPubSubActive(): boolean {
  return subscriber !== null;
}

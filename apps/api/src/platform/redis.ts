import { Redis } from 'ioredis';
import { env } from './env.js';
import { logger } from './logger.js';

/**
 * Normalise the Redis URL.
 *
 * Upstash only accepts TLS connections (`rediss://`), but its dashboard and
 * `redis-cli` snippet often show the address as `redis://...`. A single missing
 * "s" makes every command connect in plaintext to a TLS-only port, which the
 * server answers by resetting the socket — the app then loops on `read
 * ECONNRESET` / `write EPIPE` forever. Upgrade Upstash hosts automatically so
 * that misconfiguration cannot happen.
 */
export function resolvedRedisUrl(raw: string = env.REDIS_URL): string {
  const url = new URL(raw);
  if (url.protocol === 'redis:' && /(^|\.)upstash\.io$/i.test(url.hostname)) {
    url.protocol = 'rediss:';
  }
  return url.toString();
}

export interface RedisConnection {
  host: string;
  port: number;
  username?: string;
  password?: string;
  tls?: { servername: string };
  keepAlive: number;
}

/** Shared connection settings for the app client and BullMQ (queues + workers). */
export function redisConnection(raw: string = env.REDIS_URL): RedisConnection {
  const url = new URL(resolvedRedisUrl(raw));
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    username: url.username ? decodeURIComponent(url.username) : undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    tls: url.protocol === 'rediss:' ? { servername: url.hostname } : undefined,
    keepAlive: 15000,
  };
}

let client: Redis | null = null;

export function getRedis(): Redis {
  if (!client) {
    const conn = redisConnection();
    logger.info(
      { tls: Boolean(conn.tls), host: conn.host, port: conn.port },
      'redis client configured',
    );
    client = new Redis({ ...conn, maxRetriesPerRequest: 2, lazyConnect: false });
    client.on('error', (err) => {
      logger.warn({ err: err.message, code: (err as NodeJS.ErrnoException).code }, 'redis error');
    });
  }
  return client;
}

export async function redisPing() {
  try {
    const res = await getRedis().ping();
    return res === 'PONG';
  } catch {
    return false;
  }
}

export async function closeRedis() {
  if (client) {
    await client.quit().catch(() => client?.disconnect());
    client = null;
  }
}

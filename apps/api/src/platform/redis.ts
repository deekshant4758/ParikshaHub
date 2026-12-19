import { Redis } from 'ioredis';
import { env } from './env.js';

let client: Redis | null = null;

export function getRedis(): Redis {
  if (!client) {
    client = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, lazyConnect: false });
    client.on('error', () => undefined);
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

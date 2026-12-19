import { logger } from './platform/logger.js';
import { startWorkers, stopWorkers } from './services/workers.js';
import { closeDb } from './platform/db.js';
import { closeQueues } from './platform/queues.js';
import { closeRedis } from './platform/redis.js';

async function main() {
  await startWorkers();
  logger.info('ParikshaHub worker process ready');
  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    logger.info({ signal }, 'worker shutting down');
    await stopWorkers().catch(() => undefined);
    await closeQueues().catch(() => undefined);
    await closeRedis().catch(() => undefined);
    await closeDb().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.error({ err: err?.message, stack: err?.stack }, 'worker failed to start');
  process.exit(1);
});

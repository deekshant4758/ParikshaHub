import { startServer } from './app.js';
import { logger } from './platform/logger.js';

startServer().catch((err) => {
  logger.error({ err: err?.message, stack: err?.stack }, 'failed to start server');
  process.exit(1);
});

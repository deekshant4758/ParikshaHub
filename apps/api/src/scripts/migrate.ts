import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { db, pool } from '../platform/db.js';
import { logger } from '../platform/logger.js';

function migrationsFolder() {
  const candidates = [
    resolve(process.cwd(), 'drizzle'),
    resolve(process.cwd(), '../../apps/api/drizzle'),
    resolve(process.cwd(), 'apps/api/drizzle'),
    resolve(process.cwd(), 'apps/api/dist/../drizzle'),
  ];
  for (const c of candidates) {
    if (existsSync(resolve(c, 'meta', '_journal.json'))) return c;
  }
  throw new Error(`Could not locate drizzle migrations folder. Tried: ${candidates.join(', ')}`);
}

const folder = migrationsFolder();
await migrate(db, { migrationsFolder: folder });
logger.info({ folder }, 'migrations applied');
await pool.end();

import { eq } from 'drizzle-orm';
import { appClock } from '../db/schema.js';
import { db, type DbLike } from './db.js';

/**
 * Time is injectable. Every deadline, publication minute and expiry in the
 * platform reads the time through this function, so tests can fast-forward
 * without waiting for a wall clock.
 */
export async function getNow(client: DbLike = db): Promise<Date> {
  const [row] = await client.select().from(appClock).where(eq(appClock.id, 1)).limit(1);
  return row?.fixedNow ? new Date(row.fixedNow) : new Date();
}

export async function setClock(fixedNow: Date | null): Promise<Date | null> {
  await db
    .insert(appClock)
    .values({ id: 1, fixedNow })
    .onConflictDoUpdate({ target: appClock.id, set: { fixedNow } });
  return fixedNow;
}

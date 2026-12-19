import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { applicants, auditLog, ingestionBatches, sheets, uploadChunks } from '../db/schema.js';
import { getNow } from '../platform/clock.js';
import { db } from '../platform/db.js';
import { emitEvent } from '../platform/events.js';
import { enqueueProcessSheet } from '../platform/queues.js';
import { storage } from '../platform/storage.js';

export const hubChunkSchema = z.object({
  batchId: z.string().min(3).max(120),
  hubId: z.string().min(2).max(60),
  shiftNo: z.number().int().min(1).max(3),
  chunkIndex: z.number().int().min(0),
  totalChunks: z.number().int().min(1).max(500),
  expectedCount: z.number().int().min(0),
  checksum: z.string().min(4).optional(),
  sheets: z
    .array(
      z.object({
        sheetId: z.string().min(3).max(120),
        applicantId: z.string().uuid(),
        machineReadable: z.boolean().default(true),
        corrupt: z.boolean().default(false),
        responses: z.record(z.string(), z.string().nullable()).optional(),
      }),
    )
    .max(2000),
});

export type HubChunk = z.infer<typeof hubChunkSchema>;

/**
 * Resumable, idempotent hub upload.
 *  - chunks may arrive in any order and may be retried;
 *  - a duplicate chunk or a duplicate entire batch is a no-op;
 *  - corrupt/unreadable sheets are isolated (invalid or manual_review) and never
 *    block sheets behind them;
 *  - sheets become scorable only when every chunk of the batch is present.
 */
export async function ingestHubChunk(input: unknown, traceId: string) {
  const data = hubChunkSchema.parse(input);
  const chunkChecksum =
    data.checksum ?? createHash('sha256').update(JSON.stringify({ shiftNo: data.shiftNo, sheets: data.sheets })).digest('hex').slice(0, 24);
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'ingest:' + data.batchId}))`);
    const [existingBatch] = await tx.select().from(ingestionBatches).where(eq(ingestionBatches.batchId, data.batchId)).limit(1);
    if (existingBatch && (existingBatch.hubId !== data.hubId || existingBatch.shiftNo !== data.shiftNo)) {
      throw Object.assign(new Error('Batch id already belongs to a different hub/shift'), { status: 409 });
    }
    if (existingBatch?.status === 'completed') {
      return { batchId: data.batchId, status: 'completed', duplicateBatch: true, accepted: 0, queued: [] as string[], corrupt: 0, manualReview: 0 };
    }
    const now = await getNow(tx);
    if (!existingBatch) {
      await tx.insert(ingestionBatches).values({
        batchId: data.batchId,
        hubId: data.hubId,
        shiftNo: data.shiftNo,
        totalChunks: data.totalChunks,
        expectedCount: data.expectedCount,
        checksum: chunkChecksum,
        status: 'receiving',
        createdAt: now,
      });
    }

    const [existingChunk] = await tx
      .select()
      .from(uploadChunks)
      .where(and(eq(uploadChunks.batchId, data.batchId), eq(uploadChunks.chunkIndex, data.chunkIndex)))
      .limit(1);
    if (existingChunk) {
      if (existingChunk.checksum !== chunkChecksum) {
        throw Object.assign(new Error('Chunk already received with a different checksum'), { status: 409 });
      }
      // Duplicate chunk: fall through to check whether the batch is now complete
      // (the first attempt may have died after storing the chunk).
    } else {
      await tx.insert(uploadChunks).values({
        batchId: data.batchId,
        chunkIndex: data.chunkIndex,
        checksum: chunkChecksum,
        sheetCount: data.sheets.length,
        createdAt: now,
      });
      for (const s of data.sheets) {
        const bytes = Buffer.from(JSON.stringify({ sheetId: s.sheetId, applicantId: s.applicantId, shiftNo: data.shiftNo, responses: s.responses ?? null }));
        const sha = createHash('sha256').update(bytes).digest('hex');
        const imageKey = `sheets/${data.hubId}/${data.batchId}/${s.sheetId}.img`;
        const status = s.corrupt ? 'invalid' : !s.machineReadable || !s.responses ? 'manual_review' : 'uploaded';
        const [inserted] = await tx
          .insert(sheets)
          .values({
            sheetId: s.sheetId,
            applicantId: s.applicantId,
            shiftNo: data.shiftNo,
            batchId: data.batchId,
            hubId: data.hubId,
            imageKey,
            imageSha256: sha,
            status,
            machineReadable: !s.corrupt && s.machineReadable,
            responses: s.responses ?? null,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing({ target: sheets.sheetId })
          .returning({ sheetId: sheets.sheetId });
        if (!inserted) continue; // duplicate sheet inside or across batches
        await storage.put(imageKey, bytes, 'application/octet-stream');
        if (s.corrupt) {
          await tx.insert(auditLog).values({
            actor: `hub:${data.hubId}`,
            action: 'scan.sheet.corrupt',
            entity: 'sheet',
            entityId: s.sheetId,
            detail: { batchId: data.batchId, message: 'Sheet image could not be decoded; isolated and reported to operations.' },
            traceId,
          });
          await emitEvent(tx, {
            type: 'scan.sheet.corrupt',
            aggregateId: s.sheetId,
            payload: { sheetId: s.sheetId, batchId: data.batchId, hubId: data.hubId },
            traceId,
            dedupeKey: `scan.sheet.corrupt:${s.sheetId}`,
          });
        }
      }
    }

    const [countRow] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(uploadChunks)
      .where(eq(uploadChunks.batchId, data.batchId));
    const chunkCount = Number(countRow?.n ?? 0);
    if (chunkCount < data.totalChunks) {
      return { batchId: data.batchId, status: 'receiving' as const, duplicateBatch: false, accepted: data.sheets.length, queued: [] as string[], corrupt: 0, manualReview: 0 };
    }

    // All chunks present: seal the batch once.
    const sealed = await tx
      .update(ingestionBatches)
      .set({ status: 'completed', completedAt: await getNow(tx) })
      .where(and(eq(ingestionBatches.batchId, data.batchId), eq(ingestionBatches.status, 'receiving')))
      .returning({ batchId: ingestionBatches.batchId });
    void sealed;
    const forBatch = await tx.select().from(sheets).where(eq(sheets.batchId, data.batchId));
    const [{ n: sheetCount }] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(sheets)
      .where(eq(sheets.batchId, data.batchId));
    if (Number(sheetCount) !== data.expectedCount) {
      await tx.insert(auditLog).values({
        actor: `hub:${data.hubId}`,
        action: 'scan.batch.count_mismatch',
        entity: 'ingestion_batch',
        entityId: data.batchId,
        detail: { expected: data.expectedCount, received: Number(sheetCount) },
        traceId,
      });
    }
    const queued = forBatch.filter((s) => s.status === 'uploaded' && s.machineReadable).map((s) => s.sheetId);
    const corrupt = forBatch.filter((s) => s.status === 'invalid').length;
    const manualReview = forBatch.filter((s) => s.status === 'manual_review').length;
    return { batchId: data.batchId, status: 'completed' as const, duplicateBatch: false, accepted: data.sheets.length, queued, corrupt, manualReview };
  });

  // Enqueue only after commit so workers see the sealed batch.
  for (const sheetId of result.queued) {
    await enqueueProcessSheet(sheetId, traceId).catch(() => undefined);
  }
  return { ...result, queued: result.queued.length };
}

export async function registerUploadStart(input: { batchId: string; hubId: string; shiftNo: number; totalChunks: number; expectedCount: number; checksum: string }) {
  await db
    .insert(ingestionBatches)
    .values({ ...input, status: 'receiving' })
    .onConflictDoNothing({ target: ingestionBatches.batchId });
  return { batchId: input.batchId, started: true };
}

export async function getIngestionBatch(batchId: string) {
  const [batch] = await db.select().from(ingestionBatches).where(eq(ingestionBatches.batchId, batchId)).limit(1);
  if (!batch) return null;
  const chunks = await db.select().from(uploadChunks).where(eq(uploadChunks.batchId, batchId));
  const sheetRows = await db.select({ status: sheets.status, n: sql<number>`count(*)::int` }).from(sheets).where(eq(sheets.batchId, batchId)).groupBy(sheets.status);
  return { batch, chunks: chunks.map((c) => c.chunkIndex).sort((a, b) => a - b), sheetStatuses: Object.fromEntries(sheetRows.map((r) => [r.status, Number(r.n)])) };
}

export async function notifyAdminOfCorruptSheet() {
  // placeholder for operations paging integration
  void applicants;
}

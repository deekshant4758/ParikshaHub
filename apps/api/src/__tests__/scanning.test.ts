import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { db, pool } from '../platform/db.js';
import { closeQueues } from '../platform/queues.js';
import { getIngestionBatch, ingestHubChunk } from '../services/scanning.js';
import { addApplicant, resetDb } from '../test/helpers.js';

afterAll(async () => {
  await closeQueues();
  await pool.end();
});

beforeEach(async () => {
  await resetDb();
});

describe('Scenario 5 — resumable, idempotent hub ingestion with poison isolation', () => {
  it('accepts chunks out of order, isolates corrupt/manual sheets, seals once and ignores replays', async () => {
    const a1 = await addApplicant();
    const a2 = await addApplicant();
    const a3 = await addApplicant();
    const a4 = await addApplicant();

    const chunk1 = {
      batchId: 'BATCH-1',
      hubId: 'HUB-01',
      shiftNo: 1,
      chunkIndex: 1,
      totalChunks: 2,
      expectedCount: 5,
      sheets: [
        { sheetId: 'SC-2', applicantId: a2.id, machineReadable: true, responses: { '1': 'A' } },
        { sheetId: 'SC-3', applicantId: a3.id, machineReadable: true },
      ],
    };
    const r1 = await ingestHubChunk(chunk1, 'tr_test');
    expect(r1.status).toBe('receiving');
    expect(r1.queued).toBe(0);

    // Duplicate (retried) chunk is harmless while the batch is incomplete.
    const r1dup = await ingestHubChunk(chunk1, 'tr_test');
    expect(r1dup.status).toBe('receiving');
    expect(r1dup.queued).toBe(0);
    let counts = await db.execute(sql`select count(*)::int as n from sheets where batch_id = 'BATCH-1'`);
    expect((counts.rows[0] as { n: number }).n).toBe(2);

    // Same chunk index, different content → conflict, never silently merged.
    await expect(
      ingestHubChunk({ ...chunk1, sheets: [{ sheetId: 'SC-EVIL', applicantId: a4.id, responses: { '1': 'A' } }] }, 'tr_test'),
    ).rejects.toMatchObject({ status: 409 });

    // Chunk 0 arrives late with one good sheet, one corrupt, one unreadable.
    const chunk0 = {
      batchId: 'BATCH-1',
      hubId: 'HUB-01',
      shiftNo: 1,
      chunkIndex: 0,
      totalChunks: 2,
      expectedCount: 5,
      sheets: [
        { sheetId: 'SC-1', applicantId: a1.id, machineReadable: true, responses: { '1': 'B', '2': 'A' } },
        { sheetId: 'SC-CORRUPT', applicantId: a4.id, machineReadable: true, corrupt: true, responses: { '1': 'A' } },
        { sheetId: 'SC-UNREADABLE', applicantId: a4.id, machineReadable: false },
      ],
    };
    const r0 = await ingestHubChunk(chunk0, 'tr_test');
    expect(r0.status).toBe('completed');
    // Only readable sheets with responses are queued for scoring.
    expect(r0.queued).toBe(2); // SC-1 and SC-2
    expect(r0.corrupt).toBe(1);
    expect(r0.manualReview).toBe(2); // SC-3 (no responses) + SC-UNREADABLE

    const status = await db.execute(sql`select sheet_id, status from sheets where batch_id = 'BATCH-1' order by sheet_id`);
    expect(status.rows).toEqual([
      { sheet_id: 'SC-1', status: 'uploaded' },
      { sheet_id: 'SC-2', status: 'uploaded' },
      { sheet_id: 'SC-3', status: 'manual_review' },
      { sheet_id: 'SC-CORRUPT', status: 'invalid' },
      { sheet_id: 'SC-UNREADABLE', status: 'manual_review' },
    ]);

    const batch = await getIngestionBatch('BATCH-1');
    expect(batch?.batch?.status).toBe('completed');
    expect(batch?.chunks).toEqual([0, 1]);

    // Corrupt sheet is audited, not dropped silently.
    const audit = await db.execute(sql`select count(*)::int as n from audit_log where action = 'scan.sheet.corrupt'`);
    expect((audit.rows[0] as { n: number }).n).toBe(1);

    // Replaying the entire batch after completion changes nothing and queues nothing.
    const replay = await ingestHubChunk(chunk0, 'tr_test');
    expect(replay.status).toBe('completed');
    expect(replay.duplicateBatch).toBe(true);
    expect(replay.queued).toBe(0);
    counts = await db.execute(sql`select count(*)::int as n from sheets`);
    expect((counts.rows[0] as { n: number }).n).toBe(5);
    const chunks = await db.execute(sql`select count(*)::int as n from upload_chunks where batch_id = 'BATCH-1'`);
    expect((chunks.rows[0] as { n: number }).n).toBe(2);
  });

  it('does not queue sheets from a batch until every chunk is present', async () => {
    const a1 = await addApplicant();
    const a2 = await addApplicant();
    const r = await ingestHubChunk(
      {
        batchId: 'BATCH-2',
        hubId: 'HUB-02',
        shiftNo: 2,
        chunkIndex: 0,
        totalChunks: 3,
        expectedCount: 2,
        sheets: [
          { sheetId: 'D-1', applicantId: a1.id, responses: { '1': 'A' } },
          { sheetId: 'D-2', applicantId: a2.id, responses: { '2': 'B' } },
        ],
      },
      'tr_test',
    );
    expect(r.status).toBe('receiving');
    expect(r.queued).toBe(0);
    const b = await getIngestionBatch('BATCH-2');
    expect(b?.batch?.status).toBe('receiving');
    // A mismatched hub id for an existing batch id is rejected.
    await expect(
      ingestHubChunk({ batchId: 'BATCH-2', hubId: 'HUB-99', shiftNo: 2, chunkIndex: 1, totalChunks: 3, expectedCount: 2, sheets: [] }, 'tr_test'),
    ).rejects.toMatchObject({ status: 409 });
  });
});

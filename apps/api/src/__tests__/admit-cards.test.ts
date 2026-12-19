import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { db, pool } from '../platform/db.js';
import { closeQueues } from '../platform/queues.js';
import { publishOutboxBatch } from '../platform/events.js';
import { storage } from '../platform/storage.js';
import {
  dispatchAdmitBatch,
  generateCardForApplicant,
  getActiveCardPdf,
  getAdmitCardStatus,
  requestBulkAdmitCards,
  requestReissue,
  verifyCardByToken,
} from '../services/admit-cards.js';
import { runAllocation } from '../services/allocation.js';
import { updateApplicantPhoto } from '../services/applications.js';
import { registerEventConsumers } from '../services/workers.js';
import { addApplicant, addCentre, resetDb } from '../test/helpers.js';

beforeEach(async () => {
  await resetDb();
  await storage.ensureBucket();
});

afterAll(async () => {
  await closeQueues();
  await pool.end();
});

async function allocateOne(applicationNo = 'AP-26-700001') {
  const applicant = await addApplicant({ applicationNo, name: 'Admit Card Candidate', dob: '1995-06-15', accessibleSeat: false });
  await addCentre('SGP-014', 'Sri Venkateswara Degree College', 'Vijayawada', [{ shiftNo: 1, capacity: 5, accessibleCapacity: 1 }]);
  const paid = await db.execute(sql`
    insert into payments (applicant_id, amount_paise, status, paid_at)
    values (${applicant.id}, 50000, 'paid', now())
  `);
  void paid;
  await runAllocation('tr_test');
  return applicant;
}

describe('Scenario 10 — admit cards, photo change, QR validity and old-card invalidation', () => {
  it('invalidates the old card, creates an urgent reissue, and verifies only the new QR token', async () => {
    registerEventConsumers();
    const applicant = await allocateOne();
    const { card: v1, reused } = await generateCardForApplicant(applicant.id, { reason: 'initial', traceId: 'tr_test' });
    expect(reused).toBe(false);
    expect(v1.version).toBe(1);
    expect(v1.status).toBe('active');

    const pdf1 = await storage.get(v1.objectKey);
    expect(pdf1.subarray(0, 5).toString()).toBe('%PDF-');
    const valid1 = await verifyCardByToken(v1.qrToken);
    expect(valid1.valid).toBe(true);
    expect(valid1.status).toBe('valid');
    expect(valid1.applicationNo).toBe(applicant.applicationNo);

    // Candidate changes photo → event invalidates v1 and requests a reissue.
    await updateApplicantPhoto(applicant.id, 'tr_test');
    await publishOutboxBatch(1000);
    await publishOutboxBatch(1000);

    const oldCheck = await verifyCardByToken(v1.qrToken);
    expect(oldCheck.valid).toBe(false);
    expect(oldCheck.status).toBe('invalid');
    expect(await getActiveCardPdf(applicant.applicationNo, applicant.dob)).toBeNull();

    const status = await getAdmitCardStatus(applicant.applicationNo, applicant.dob);
    expect(status?.card).toBeNull();
    expect(status?.lastInvalidated?.version).toBe(1);
    expect(status?.lastInvalidated?.reason).toBe('photo_updated');
    expect(status?.applicant.photoVersion).toBe(2);

    const batch = await db.execute(sql`
      select b.kind, b.status, b.total, i.status as item_status, i.applicant_id
      from admit_card_batches b join admit_card_items i on i.batch_id = b.id
    `);
    expect(batch.rows.length).toBe(1);
    const b = batch.rows[0] as { kind: string; status: string; total: number; item_status: string; applicant_id: string };
    expect(b.kind).toBe('reissue');
    expect(b.total).toBe(1);
    expect(b.item_status).toBe('pending');
    expect(b.applicant_id).toBe(applicant.id);

    // Requesting reissue again while the batch is pending does not create a second batch.
    await requestReissue(applicant.id, 'manual', 'tr_test');
    const batches = await db.execute(sql`select count(*)::int as n from admit_card_batches`);
    expect((batches.rows[0] as { n: number }).n).toBe(1);

    // Worker would run generateCardForApplicant for the pending batch item.
    const batchId = (await db.execute(sql`select id from admit_card_batches limit 1`)).rows[0] as { id: string };
    const { card: v2 } = await generateCardForApplicant(applicant.id, {
      reason: 'photo_updated',
      traceId: 'tr_test',
      batchId: batchId.id,
    });
    expect(v2.version).toBe(2);
    expect(v2.photoVersion).toBe(2);
    expect(v2.qrToken).not.toBe(v1.qrToken);

    const newCheck = await verifyCardByToken(v2.qrToken);
    expect(newCheck.valid).toBe(true);
    expect(newCheck.version).toBe(2);
    expect((await verifyCardByToken(v1.qrToken)).valid).toBe(false);

    const active = await getActiveCardPdf(applicant.applicationNo, applicant.dob);
    expect(active?.card.version).toBe(2);
    expect(active?.pdf.subarray(0, 5).toString()).toBe('%PDF-');

    const rows = await db.execute(sql`select version, status from admit_cards where applicant_id = ${applicant.id} order by version`);
    expect(rows.rows).toEqual([
      { version: 1, status: 'invalid' },
      { version: 2, status: 'active' },
    ]);
    const item = await db.execute(sql`select status from admit_card_items where batch_id = ${batchId.id}`);
    expect((item.rows[0] as { status: string }).status).toBe('done');
    const batchRow = await db.execute(sql`select status from admit_card_batches where id = ${batchId.id}`);
    expect((batchRow.rows[0] as { status: string }).status).toBe('completed');
  });

  it('finishes a bulk run after a worker is killed halfway with no gaps and no duplicates', async () => {
    await addCentre('SGP-014', 'Sri Venkateswara Degree College', 'Vijayawada', [{ shiftNo: 1, capacity: 10, accessibleCapacity: 2 }]);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const a = await addApplicant({ applicationNo: `AP-26-71000${i}`, createdAt: new Date(Date.now() - (5000 - i) * 1000) });
      await db.execute(sql`insert into payments (applicant_id, amount_paise, status, paid_at) values (${a.id}, 50000, 'paid', now())`);
      ids.push(a.id);
    }
    await runAllocation('tr_test');
    const created = await requestBulkAdmitCards('tr_test', 'admin');
    expect(created.total).toBe(5);

    // Worker starts the batch and generates two cards, then is killed.
    await dispatchAdmitBatch(created.batchId, 'tr_test');
    for (const id of ids.slice(0, 2)) {
      await generateCardForApplicant(id, { reason: 'bulk release', traceId: 'tr_test', batchId: created.batchId });
    }
    const midway = await db.execute(sql`select status from admit_card_batches where id = ${created.batchId}`);
    expect((midway.rows[0] as { status: string }).status).toBe('running');
    const doneMidway = await db.execute(sql`select count(*)::int as n from admit_card_items where batch_id = ${created.batchId} and status = 'done'`);
    expect((doneMidway.rows[0] as { n: number }).n).toBe(2);

    // A new worker resumes the batch from the queue; it only has pending items to do,
    // and replaying a completed item is a harmless no-op.
    await dispatchAdmitBatch(created.batchId, 'tr_test');
    const pending = await db.execute(sql`select applicant_id from admit_card_items where batch_id = ${created.batchId} and status = 'pending'`);
    expect(pending.rows.length).toBe(3);
    for (const id of ids) {
      // The first two are replayed as well, as a retried job would.
      await generateCardForApplicant(id, { reason: 'bulk release', traceId: 'tr_test', batchId: created.batchId });
    }
    await dispatchAdmitBatch(created.batchId, 'tr_test'); // no pending items left → seals the batch

    const batch = await db.execute(sql`select status, total from admit_card_batches where id = ${created.batchId}`);
    expect(batch.rows[0]).toEqual({ status: 'completed', total: 5 });
    const items = await db.execute(sql`select status, count(*)::int as n from admit_card_items where batch_id = ${created.batchId} group by status`);
    expect(items.rows).toEqual([{ status: 'done', n: 5 }]);
    const cards = await db.execute(sql`select applicant_id, count(*)::int as n from admit_cards group by applicant_id order by applicant_id`);
    expect(cards.rows.length).toBe(5);
    expect((cards.rows as Array<{ n: number }>).every((c) => c.n === 1)).toBe(true);
    const totalCards = await db.execute(sql`select count(*)::int as n from admit_cards`);
    expect((totalCards.rows[0] as { n: number }).n).toBe(5);
    // Every candidate can find an active PDF card — no gaps.
    for (const id of ids) {
      const [a] = (await db.execute(sql`select application_no, dob from applicants where id = ${id}`)).rows as Array<{ application_no: string; dob: string }>;
      const active = await getActiveCardPdf(a.application_no, a.dob);
      expect(active?.card.status).toBe('active');
      expect(active?.pdf.subarray(0, 5).toString()).toBe('%PDF-');
    }
  });

  it('returns no active card before generation and refuses to generate for an unpaid applicant', async () => {
    const applicant = await allocateOne('AP-26-700002');
    const before = await getAdmitCardStatus(applicant.applicationNo, applicant.dob);
    expect(before?.card).toBeNull();
    expect(before?.feeStatus).toBe('paid');

    const unpaid = await addApplicant({ applicationNo: 'AP-26-700003', dob: '1995-06-15' });
    await expect(generateCardForApplicant(unpaid.id, { traceId: 'tr_test' })).rejects.toThrow(/not eligible/i);
  });
});

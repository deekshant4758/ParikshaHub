import { createHash, randomBytes } from 'node:crypto';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import QRCode from 'qrcode';
import {
  admitCardBatches,
  admitCardItems,
  admitCards,
  allocations,
  applicants,
  centreShifts,
  centres,
  payments,
} from '../db/schema.js';
import { getNow } from '../platform/clock.js';
import { db, type Tx } from '../platform/db.js';
import { env } from '../platform/env.js';
import { emitEvent } from '../platform/events.js';
import { enqueueAdmitBulk, enqueueAdmitOne } from '../platform/queues.js';
import { storage } from '../platform/storage.js';

const PRIORITY_BULK = 10;
const PRIORITY_URGENT = 1;

function publicBase() {
  return (env.PUBLIC_BASE_URL || `http://localhost:${env.PORT}`).replace(/\/$/, '');
}

async function eligibleApplicantIds(tx: Tx) {
  const rows = await tx
    .select({ applicantId: applicants.id })
    .from(applicants)
    .innerJoin(payments, eq(payments.applicantId, applicants.id))
    .innerJoin(allocations, eq(allocations.applicantId, applicants.id))
    .where(inArray(payments.status, ['paid', 'waived']))
    .orderBy(asc(applicants.createdAt), asc(applicants.id));
  return rows.map((r) => r.applicantId);
}

/** Admin action: create a batch + work items and announce it. */
export async function requestBulkAdmitCards(traceId: string, actor: string) {
  return db.transaction(async (tx) => {
    const ids = await eligibleApplicantIds(tx);
    const now = await getNow(tx);
    const [batch] = await tx
      .insert(admitCardBatches)
      .values({ kind: 'bulk', total: ids.length, status: ids.length === 0 ? 'completed' : 'pending', reason: 'bulk release', completedAt: ids.length === 0 ? now : null })
      .returning();
    for (let i = 0; i < ids.length; i += 1000) {
      await tx
        .insert(admitCardItems)
        .values(ids.slice(i, i + 1000).map((applicantId) => ({ batchId: batch.id, applicantId })))
        .onConflictDoNothing();
    }
    if (ids.length > 0) {
      await emitEvent(tx, {
        type: 'admit.batch.created',
        aggregateId: batch.id,
        payload: { batchId: batch.id, kind: 'bulk', total: ids.length },
        traceId,
        dedupeKey: `admit.batch.created:${batch.id}`,
      });
    }
    return { batchId: batch.id, total: ids.length, actor };
  });
}

/** Create a one-applicant reissue batch (urgent lane). */
async function createReissueBatch(tx: Tx, applicantId: string, reason: string, traceId: string) {
  const [existing] = await tx
    .select({ id: admitCardItems.batchId })
    .from(admitCardItems)
    .innerJoin(admitCardBatches, eq(admitCardBatches.id, admitCardItems.batchId))
    .where(
      and(
        eq(admitCardItems.applicantId, applicantId),
        eq(admitCardItems.status, 'pending'),
        eq(admitCardBatches.kind, 'reissue'),
      ),
    )
    .limit(1);
  if (existing) return existing.id;
  const [batch] = await tx
    .insert(admitCardBatches)
    .values({ kind: 'reissue', total: 1, reason })
    .returning();
  await tx.insert(admitCardItems).values({ batchId: batch.id, applicantId });
  await emitEvent(tx, {
    type: 'admit.reissue.requested',
    aggregateId: applicantId,
    payload: { applicantId, batchId: batch.id, reason },
    traceId,
    dedupeKey: `admit.reissue.requested:${batch.id}`,
  });
  return batch.id;
}

/** Invalidate a candidate's active card (if any) and request a reissue. */
async function invalidateActiveAndReissue(tx: Tx, applicantId: string, reason: string, traceId: string) {
  const now = await getNow(tx);
  const invalidated = await tx
    .update(admitCards)
    .set({ status: 'invalid', invalidatedAt: now, reason })
    .where(and(eq(admitCards.applicantId, applicantId), eq(admitCards.status, 'active')))
    .returning({ id: admitCards.id });
  if (invalidated.length > 0) {
    await emitEvent(tx, {
      type: 'admit.card.invalidated',
      aggregateId: applicantId,
      payload: { applicantId, reason, invalidatedCardIds: invalidated.map((r) => r.id) },
      traceId,
      dedupeKey: `admit.card.invalidated:${invalidated[0].id}`,
    });
  }
  await createReissueBatch(tx, applicantId, reason, traceId);
}

/** Event consumer body (runs inside the consumer's DB transaction). */
export async function handleApplicantPhotoUpdated(applicantId: string, traceId: string, tx: Tx) {
  const [alloc] = await tx.select().from(allocations).where(eq(allocations.applicantId, applicantId)).limit(1);
  if (!alloc) return;
  await invalidateActiveAndReissue(tx, applicantId, 'photo_updated', traceId);
}

export async function handleAllocationReassigned(applicantId: string, traceId: string, tx: Tx) {
  await invalidateActiveAndReissue(tx, applicantId, 'centre_cancelled', traceId);
}

export async function markItemFailed(batchId: string, applicantId: string, error: string) {
  await db.transaction(async (tx) => {
    await tx
      .update(admitCardItems)
      .set({ status: 'failed', error, updatedAt: new Date() })
      .where(and(eq(admitCardItems.batchId, batchId), eq(admitCardItems.applicantId, applicantId)));
    await refreshBatch(tx, batchId);
  });
}

async function refreshBatch(tx: Tx, batchId: string) {
  // Two workers finishing the last two items can otherwise each read the
  // other's update as uncommitted and both leave the batch "running" forever.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'batch:' + batchId}))`);
  const [counts] = await tx
    .select({
      finished: sql<number>`count(*) filter (where ${admitCardItems.status} in ('done','failed'))::int`,
      total: sql<number>`count(*)::int`,
    })
    .from(admitCardItems)
    .where(eq(admitCardItems.batchId, batchId));
  const done = Number(counts?.finished ?? 0);
  const total = Number(counts?.total ?? 0);
  const now = await getNow(tx);
  await tx
    .update(admitCardBatches)
    .set({
      status: total > 0 && done >= total ? 'completed' : 'running',
      completedAt: total > 0 && done >= total ? now : null,
    })
    .where(eq(admitCardBatches.id, batchId));
}

async function markItemDone(tx: Tx, batchId: string, applicantId: string) {
  const updated = await tx
    .update(admitCardItems)
    .set({ status: 'done', error: null, updatedAt: new Date() })
    .where(and(eq(admitCardItems.batchId, batchId), eq(admitCardItems.applicantId, applicantId)))
    .returning({ applicantId: admitCardItems.applicantId });
  if (updated.length === 0) {
    // The batch was announced in an outbox event; its transaction may not be
    // visible yet to this worker. Throwing makes BullMQ retry with backoff.
    throw new Error(`Admit card batch item ${batchId}/${applicantId} is not visible yet`);
  }
  await refreshBatch(tx, batchId);
}

/* ------------------------------------------------------------------ */
/* PDF render                                                          */
/* ------------------------------------------------------------------ */
async function renderCardPdf(data: {
  name: string;
  applicationNo: string;
  postName: string;
  district: string;
  dob: string;
  centreCode: string;
  centreName: string;
  shiftNo: number;
  examDate: string;
  seatType: string;
  qrToken: string;
  photoVersion: number;
}) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595.28, 841.89]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const mono = await pdf.embedFont(StandardFonts.Courier);
  const primary = rgb(0.1, 0.32, 0.52);
  const ink = rgb(0.12, 0.14, 0.18);
  const muted = rgb(0.42, 0.46, 0.52);

  page.drawRectangle({ x: 0, y: 761.89, width: 595.28, height: 80, color: primary });
  page.drawText('ParikshaHub', { x: 40, y: 800, size: 24, font: bold, color: rgb(1, 1, 1) });
  page.drawText('Saptagiri State Recruitment Board', { x: 40, y: 782, size: 11, font, color: rgb(0.9, 0.94, 1) });
  page.drawText('ADMIT CARD · Recruitment 2026–27', { x: 350, y: 800, size: 11, font: bold, color: rgb(1, 1, 1) });
  page.drawText('Written Examination', { x: 350, y: 784, size: 10, font, color: rgb(0.9, 0.94, 1) });

  const rows: Array<[string, string]> = [
    ['Candidate name', data.name],
    ['Application number', data.applicationNo],
    ['Post applied for', data.postName],
    ['Date of birth', data.dob],
    ['District', data.district],
    ['Centre code', data.centreCode],
    ['Centre name', data.centreName],
    ['Shift', `Shift ${data.shiftNo}`],
    ['Exam date', data.examDate],
    ['Seat category', data.seatType === 'accessible' ? 'Accessible (ground floor)' : 'General'],
  ];
  let y = 720;
  for (const [label, value] of rows) {
    page.drawText(label.toUpperCase(), { x: 40, y, size: 8, font: bold, color: muted });
    page.drawText(value, { x: 190, y: y - 2, size: 12, font: label.includes('Application') ? mono : font, color: ink });
    page.drawLine({ start: { x: 40, y: y - 13 }, end: { x: 430, y: y - 13 }, thickness: 0.5, color: rgb(0.88, 0.9, 0.93) });
    y -= 38;
  }

  // Photo placeholder (no real candidate photos in this demo).
  page.drawRectangle({ x: 450, y: 566, width: 100, height: 124, borderColor: rgb(0.8, 0.83, 0.87), borderWidth: 1, color: rgb(0.96, 0.97, 0.98) });
  page.drawText('PHOTO', { x: 480, y: 632, size: 10, font: bold, color: muted });
  page.drawText(`v${data.photoVersion}`, { x: 490, y: 616, size: 9, font: mono, color: muted });

  const qrPayload = `${publicBase()}/verify/${data.qrToken}`;
  const qrDataUrl = await QRCode.toDataURL(qrPayload, { margin: 1, width: 260 });
  const qrPng = await pdf.embedPng(Buffer.from(qrDataUrl.split(',')[1], 'base64'));
  page.drawImage(qrPng, { x: 452, y: 300, width: 132, height: 132 });
  page.drawText('Scan to verify', { x: 486, y: 286, size: 8, font, color: muted });
  page.drawText(`token ${data.qrToken.slice(0, 12)}…`, { x: 467, y: 274, size: 6.5, font: mono, color: muted });

  page.drawText('Instructions', { x: 40, y: 250, size: 11, font: bold, color: ink });
  const instructions = [
    '1. Carry this admit card and a valid photo ID to the centre.',
    '2. Reach the centre 45 minutes before the shift begins.',
    '3. Electronic devices are not permitted in the examination hall.',
    '4. This card is valid only while the QR code verifies as VALID.',
    '5. Any reissued card invalidates all earlier versions immediately.',
  ];
  let iy = 230;
  for (const line of instructions) {
    page.drawText(line, { x: 40, y: iy, size: 9.5, font, color: muted });
    iy -= 17;
  }
  page.drawText(`Issued ${new Date().toISOString()} · card version ${data.photoVersion} · synthetic demo document`, {
    x: 40,
    y: 46,
    size: 7.5,
    font: mono,
    color: muted,
  });
  return Buffer.from(await pdf.save());
}

/** Generate (or reuse) the active admit card for one applicant. */
export async function generateCardForApplicant(
  applicantId: string,
  opts: { reason?: string; traceId: string; batchId?: string; force?: boolean } = { traceId: 'tr_manual' },
) {
  const [existing] = await db
    .select({
      card: admitCards,
      applicant: applicants,
    })
    .from(admitCards)
    .innerJoin(applicants, eq(applicants.id, admitCards.applicantId))
    .where(and(eq(admitCards.applicantId, applicantId), eq(admitCards.status, 'active')))
    .limit(1);

  const [data] = await db
    .select({
      applicant: applicants,
      centreCode: centres.code,
      centreName: centres.name,
      district: centres.district,
      shiftNo: centreShifts.shiftNo,
      examDate: centreShifts.examDate,
      seatType: allocations.seatType,
      paymentStatus: payments.status,
      shiftStatus: centreShifts.status,
    })
    .from(applicants)
    .innerJoin(payments, eq(payments.applicantId, applicants.id))
    .innerJoin(allocations, eq(allocations.applicantId, applicants.id))
    .innerJoin(centreShifts, eq(centreShifts.id, allocations.centreShiftId))
    .innerJoin(centres, eq(centres.id, centreShifts.centreId))
    .where(eq(applicants.id, applicantId))
    .limit(1);
  if (!data) throw new Error('Applicant is not eligible for an admit card (fee or allocation missing)');
  if (!['paid', 'waived'].includes(data.paymentStatus)) throw new Error('Fee not paid');
  if (data.shiftStatus !== 'active') throw new Error('Allocated centre shift is cancelled');

  if (existing && existing.card.photoVersion === data.applicant.photoVersion && !opts.force) {
    if (opts.batchId) {
      await db.transaction((tx) => markItemDone(tx, opts.batchId!, applicantId));
    }
    return { card: existing.card, reused: true };
  }

  const [maxVersionRow] = await db
    .select({ max: sql<number>`coalesce(max(${admitCards.version}), 0)::int` })
    .from(admitCards)
    .where(eq(admitCards.applicantId, applicantId));
  const nextVersion = Number(maxVersionRow?.max ?? 0) + 1;
  const qrToken = `ac_${randomBytes(16).toString('hex')}`;
  const pdf = await renderCardPdf({
    name: data.applicant.name,
    applicationNo: data.applicant.applicationNo,
    postName: data.applicant.postName,
    district: data.applicant.district,
    dob: data.applicant.dob,
    centreCode: data.centreCode,
    centreName: data.centreName,
    shiftNo: data.shiftNo,
    examDate: data.examDate,
    seatType: data.seatType,
    qrToken,
    photoVersion: data.applicant.photoVersion,
  });
  const sha256 = createHash('sha256').update(pdf).digest('hex');
  const objectKey = `admit-cards/${data.applicant.applicationNo}/v${nextVersion}.pdf`;
  await storage.put(objectKey, pdf, 'application/pdf');

  const card = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'admit:' + applicantId}))`);
    const now = await getNow(tx);
    const [currentApplicant] = await tx.select().from(applicants).where(eq(applicants.id, applicantId)).limit(1);
    const [active] = await tx
      .select()
      .from(admitCards)
      .where(and(eq(admitCards.applicantId, applicantId), eq(admitCards.status, 'active')))
      .limit(1);
    if (active && currentApplicant && active.photoVersion === currentApplicant.photoVersion && !opts.force) {
      if (opts.batchId) await markItemDone(tx, opts.batchId, applicantId);
      return active;
    }
    if (active) {
      await tx
        .update(admitCards)
        .set({ status: 'invalid', invalidatedAt: now, reason: opts.reason ?? 'reissued' })
        .where(eq(admitCards.id, active.id));
    }
    const [maxRow] = await tx
      .select({ max: sql<number>`coalesce(max(${admitCards.version}), 0)::int` })
      .from(admitCards)
      .where(eq(admitCards.applicantId, applicantId));
    const version = Number(maxRow?.max ?? 0) + 1;
    const [inserted] = await tx
      .insert(admitCards)
      .values({
        applicantId,
        batchId: opts.batchId ?? null,
        version,
        photoVersion: currentApplicant?.photoVersion ?? data.applicant.photoVersion,
        status: 'active',
        objectKey: version === nextVersion ? objectKey : `admit-cards/${data.applicant.applicationNo}/v${version}.pdf`,
        sha256,
        qrToken: version === nextVersion ? qrToken : `ac_${randomBytes(16).toString('hex')}`,
        issuedAt: now,
        reason: opts.reason ?? '',
      })
      .returning();
    if (opts.batchId) await markItemDone(tx, opts.batchId, applicantId);
    await emitEvent(tx, {
      type: 'admit.card.issued',
      aggregateId: applicantId,
      payload: { applicantId, cardId: inserted.id, version: inserted.version, photoVersion: inserted.photoVersion },
      traceId: opts.traceId,
      dedupeKey: `admit.card.issued:${inserted.id}`,
    });
    return inserted;
  });
  return { card, reused: false };
}

/** Worker: fan a batch out into one low-priority job per applicant. */
export async function dispatchAdmitBatch(batchId: string, traceId: string) {
  const [batch] = await db.select().from(admitCardBatches).where(eq(admitCardBatches.id, batchId)).limit(1);
  if (!batch) return;
  if (batch.status === 'completed') return;
  await db.update(admitCardBatches).set({ status: 'running' }).where(eq(admitCardBatches.id, batchId));
  const items = await db
    .select({ applicantId: admitCardItems.applicantId })
    .from(admitCardItems)
    .where(and(eq(admitCardItems.batchId, batchId), eq(admitCardItems.status, 'pending')))
    .orderBy(asc(admitCardItems.applicantId));
  if (items.length === 0) {
    await db.transaction((tx) => refreshBatch(tx, batchId));
    return;
  }
  const priority = batch.kind === 'reissue' ? PRIORITY_URGENT : PRIORITY_BULK;
  for (let i = 0; i < items.length; i += 1000) {
    const chunk = items.slice(i, i + 1000);
    await Promise.all(
      chunk.map((item) =>
        enqueueAdmitOne(item.applicantId, batch.reason || batch.kind, traceId, batchId).catch(() => {
          // enqueueAdmitOne uses a jobId so repeated dispatch is deduplicated; a
          // duplicate jobId rejection is harmless.
        }),
      ),
    );
  }
  void priority;
}

/** Read model for the candidate portal: where is my card? */
export async function getAdmitCardStatus(applicationNo: string, dob: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
  const [applicant] = await db
    .select()
    .from(applicants)
    .where(and(eq(applicants.applicationNo, applicationNo), eq(applicants.dob, dob)))
    .limit(1);
  if (!applicant) return null;
  const [active] = await db
    .select()
    .from(admitCards)
    .where(and(eq(admitCards.applicantId, applicant.id), eq(admitCards.status, 'active')))
    .limit(1);
  const [item] = await db
    .select({
      status: admitCardItems.status,
      batchId: admitCardItems.batchId,
      kind: admitCardBatches.kind,
      total: admitCardBatches.total,
      batchStatus: admitCardBatches.status,
    })
    .from(admitCardItems)
    .innerJoin(admitCardBatches, eq(admitCardBatches.id, admitCardItems.batchId))
    .where(eq(admitCardItems.applicantId, applicant.id))
    .orderBy(desc(admitCardItems.updatedAt))
    .limit(1);
  const [alloc] = await db
    .select({
      centreCode: centres.code,
      centreName: centres.name,
      shiftNo: centreShifts.shiftNo,
      examDate: centreShifts.examDate,
      seatType: allocations.seatType,
    })
    .from(allocations)
    .innerJoin(centreShifts, eq(centreShifts.id, allocations.centreShiftId))
    .innerJoin(centres, eq(centres.id, centreShifts.centreId))
    .where(eq(allocations.applicantId, applicant.id))
    .limit(1);
  const [payment] = await db.select().from(payments).where(eq(payments.applicantId, applicant.id)).limit(1);
  const [latestInvalid] = await db
    .select()
    .from(admitCards)
    .where(and(eq(admitCards.applicantId, applicant.id), eq(admitCards.status, 'invalid')))
    .orderBy(desc(admitCards.version))
    .limit(1);
  return {
    applicant: { id: applicant.id, applicationNo: applicant.applicationNo, name: applicant.name, photoVersion: applicant.photoVersion },
    feeStatus: payment?.status ?? 'not_started',
    allocation: alloc ?? null,
    card: active
      ? { id: active.id, version: active.version, issuedAt: active.issuedAt, photoVersion: active.photoVersion }
      : null,
    lastInvalidated: latestInvalid ? { version: latestInvalid.version, reason: latestInvalid.reason, invalidatedAt: latestInvalid.invalidatedAt } : null,
    generation: item ? { status: item.status, kind: item.kind, batchId: item.batchId, batchStatus: item.batchStatus } : null,
  };
}

export async function getActiveCardPdf(applicationNo: string, dob: string) {
  const [row] = await db
    .select({ card: admitCards, applicant: applicants })
    .from(applicants)
    .innerJoin(admitCards, eq(admitCards.applicantId, applicants.id))
    .where(and(eq(applicants.applicationNo, applicationNo), eq(applicants.dob, dob), eq(admitCards.status, 'active')))
    .limit(1);
  if (!row) return null;
  return { card: row.card, applicant: row.applicant, pdf: await storage.get(row.card.objectKey) };
}

/** Public QR verification: old/replaced cards always answer invalid. */
export async function verifyCardByToken(token: string) {
  const [row] = await db
    .select({ card: admitCards, applicant: applicants })
    .from(admitCards)
    .innerJoin(applicants, eq(applicants.id, admitCards.applicantId))
    .where(eq(admitCards.qrToken, token))
    .limit(1);
  if (!row) return { valid: false, status: 'not_found' as const };
  const active = row.card.status === 'active';
  const [alloc] = active
    ? await db
        .select({ centreCode: centres.code, centreName: centres.name, shiftNo: centreShifts.shiftNo, examDate: centreShifts.examDate })
        .from(allocations)
        .innerJoin(centreShifts, eq(centreShifts.id, allocations.centreShiftId))
        .innerJoin(centres, eq(centres.id, centreShifts.centreId))
        .where(eq(allocations.applicantId, row.applicant.id))
        .limit(1)
    : [];
  return {
    valid: active,
    status: active ? ('valid' as const) : ('invalid' as const),
    version: row.card.version,
    applicationNo: row.applicant.applicationNo,
    name: row.applicant.name,
    issuedAt: row.card.issuedAt,
    invalidatedAt: row.card.invalidatedAt,
    centre: alloc ?? null,
  };
}

export async function getBatch(batchId: string) {
  const [batch] = await db.select().from(admitCardBatches).where(eq(admitCardBatches.id, batchId)).limit(1);
  return batch ?? null;
}

export async function requestReissue(applicantId: string, reason: string, traceId: string) {
  return db.transaction(async (tx) => {
    await invalidateActiveAndReissue(tx, applicantId, reason, traceId);
    return { requested: true };
  });
}

export async function admitCardStats() {
  const [cards] = await db
    .select({
      active: sql<number>`count(*) filter (where ${admitCards.status} = 'active')::int`,
      invalid: sql<number>`count(*) filter (where ${admitCards.status} = 'invalid')::int`,
    })
    .from(admitCards);
  const [batches] = await db
    .select({ batchId: admitCardBatches.id, total: admitCardBatches.total, status: admitCardBatches.status })
    .from(admitCardBatches)
    .orderBy(desc(admitCardBatches.createdAt))
    .limit(1);
  return { active: cards?.active ?? 0, invalid: cards?.invalid ?? 0, latestBatch: batches ?? null };
}

export async function shutdownReissueCheck() {
  /* placeholder for workers to call on boot if needed */
  void enqueueAdmitBulk;
}

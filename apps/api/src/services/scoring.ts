import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  answerKeyVersions,
  applicants,
  attendance,
  auditLog,
  normalisationVersions,
  processedEvents,
  scoreHistory,
  scores,
  sheets,
} from '../db/schema.js';
import { getNow } from '../platform/clock.js';
import { db, type Tx } from '../platform/db.js';
import { emitEvent } from '../platform/events.js';
import { enqueueNormalise, enqueueProcessSheet, enqueueRescoreShift } from '../platform/queues.js';

export const QUESTION_COUNT = 150;
export type KeyQuestion = { q: number; correct: string[]; dropped?: boolean };

/** Pure raw-mark calculation. +1 correct, -0.25 wrong, 0 blank; dropped +1 to all. */
export function rawScore(
  responses: Record<string, string | null> | null | undefined,
  questions: KeyQuestion[],
): { raw: number; correct: number; wrong: number; blank: number } {
  let raw = 0;
  let correct = 0;
  let wrong = 0;
  let blank = 0;
  const byQ = new Map(questions.map((q) => [q.q, q]));
  for (const q of questions) {
    const answer = responses?.[String(q.q)] ?? null;
    if (q.dropped) {
      raw += 1;
      continue;
    }
    if (answer == null || answer === '') {
      blank += 1;
      continue;
    }
    if (q.correct.includes(answer)) {
      raw += 1;
      correct += 1;
    } else {
      raw -= 0.25;
      wrong += 1;
    }
  }
  // Responses for questions missing from the key are ignored, never guessed.
  void byQ;
  return { raw: Math.round(raw * 100) / 100, correct, wrong, blank };
}

function round2(n: number) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

async function latestKey(tx: Tx | typeof db, shiftNo: number, onlyFinal = false) {
  const rows = await tx
    .select()
    .from(answerKeyVersions)
    .where(
      onlyFinal
        ? and(eq(answerKeyVersions.shiftNo, shiftNo), eq(answerKeyVersions.status, 'final'))
        : eq(answerKeyVersions.shiftNo, shiftNo),
    )
    .orderBy(desc(answerKeyVersions.version))
    .limit(1);
  return rows[0] ?? null;
}

/** All immutable key versions, newest first within each shift (history retained). */
export async function getAnswerKeys() {
  return db
    .select()
    .from(answerKeyVersions)
    .orderBy(asc(answerKeyVersions.shiftNo), desc(answerKeyVersions.version));
}

export const keyQuestionSchema = z.object({
  q: z.number().int().min(1).max(150),
  correct: z.array(z.string().min(1).max(4)).min(0),
  dropped: z.boolean().optional(),
});

export async function createAnswerKey(input: { shiftNo: number; version: number; status: 'provisional' | 'final'; questions: KeyQuestion[]; createdBy?: string }) {
  const [row] = await db
    .insert(answerKeyVersions)
    .values({
      shiftNo: input.shiftNo,
      version: input.version,
      status: input.status,
      questions: input.questions,
      createdBy: input.createdBy ?? 'system',
    })
    .onConflictDoNothing({ target: [answerKeyVersions.shiftNo, answerKeyVersions.version] })
    .returning();
  return row ?? null;
}

export const reviseKeySchema = z.object({
  shiftNo: z.number().int().min(1).max(3),
  reason: z.string().min(3).max(500),
  changes: z
    .array(z.object({ questionNo: z.number().int().min(1).max(150), correct: z.array(z.string().min(1).max(4)).min(1) }))
    .default([]),
  droppedQuestion: z.number().int().min(1).max(150).nullable().optional(),
});

/**
 * Publish a revised answer key for a shift as a new immutable version. Every
 * sheet in the shift is re-scored through an event, then normalisation is
 * recomputed. The previous key is retained for audit.
 */
export async function reviseAnswerKey(input: z.infer<typeof reviseKeySchema>, actor: string, traceId: string) {
  const data = reviseKeySchema.parse(input);
  const result = await db.transaction(async (tx) => {
    const base = await latestKey(tx, data.shiftNo);
    if (!base) throw Object.assign(new Error(`No answer key exists for shift ${data.shiftNo}`), { status: 404 });
    const byQ = new Map<number, KeyQuestion>();
    for (const q of base.questions) byQ.set(q.q, { ...q, correct: [...q.correct] });
    for (const change of data.changes) {
      const q = byQ.get(change.questionNo);
      if (!q) throw Object.assign(new Error(`Question ${change.questionNo} not in shift ${data.shiftNo}`), { status: 400 });
      q.correct = change.correct;
      delete q.dropped;
    }
    if (data.droppedQuestion != null) {
      const q = byQ.get(data.droppedQuestion);
      if (!q) throw Object.assign(new Error(`Question ${data.droppedQuestion} not in shift ${data.shiftNo}`), { status: 400 });
      q.dropped = true;
      q.correct = [];
    }
    const questions = [...byQ.values()].sort((a, b) => a.q - b.q);
    const [maxRow] = await tx
      .select({ max: sql<number>`coalesce(max(${answerKeyVersions.version}), 0)::int` })
      .from(answerKeyVersions)
      .where(eq(answerKeyVersions.shiftNo, data.shiftNo));
    const version = Number(maxRow?.max ?? 0) + 1;
    await tx
      .update(answerKeyVersions)
      .set({ status: 'superseded' })
      .where(and(eq(answerKeyVersions.shiftNo, data.shiftNo), inArray(answerKeyVersions.status, ['provisional', 'final'])));
    const [created] = await tx
      .insert(answerKeyVersions)
      .values({ shiftNo: data.shiftNo, version, status: 'final', questions, createdBy: actor })
      .returning();
    await tx.insert(auditLog).values({
      actor,
      action: 'answer_key.revised',
      entity: 'answer_key_version',
      entityId: created.id,
      detail: { shiftNo: data.shiftNo, version, changes: data.changes, droppedQuestion: data.droppedQuestion ?? null, reason: data.reason },
      traceId,
    });
    await emitEvent(tx, {
      type: 'key.revised',
      version: 2,
      aggregateId: created.id,
      payload: {
        shiftNo: data.shiftNo,
        newKeyVersionId: created.id,
        keyVersion: version,
        changedQuestions: data.changes.map((c) => ({ questionNo: c.questionNo, correct: c.correct })),
        droppedQuestion: data.droppedQuestion ?? null,
        reason: data.reason,
      },
      traceId,
      dedupeKey: `key.revised:${created.id}`,
    });
    return { key: created, version };
  });
  return result;
}

export async function finaliseKey(shiftNo: number, actor: string, traceId: string) {
  return db.transaction(async (tx) => {
    const base = await latestKey(tx, shiftNo);
    if (!base) throw Object.assign(new Error('No key for shift'), { status: 404 });
    const [updated] = await tx
      .update(answerKeyVersions)
      .set({ status: 'final' })
      .where(eq(answerKeyVersions.id, base.id))
      .returning();
    await tx.insert(auditLog).values({
      actor,
      action: 'answer_key.finalised',
      entity: 'answer_key_version',
      entityId: base.id,
      detail: { shiftNo, version: base.version },
      traceId,
    });
    return updated;
  });
}

/* ------------------------------------------------------------------ */
/* Scoring one sheet                                                   */
/* ------------------------------------------------------------------ */
export async function processSheet(sheetId: string, traceId: string, reason = 'initial_score') {
  const [sheet] = await db.select().from(sheets).where(eq(sheets.sheetId, sheetId)).limit(1);
  if (!sheet) return { status: 'missing' as const };
  if (sheet.status === 'invalid' || sheet.status === 'absent') return { status: sheet.status };
  // Offline attendance can arrive before the sheet is scored. A candidate
  // recorded absent is flagged and never scored, whatever order the two arrive.
  const [att] = await db
    .select()
    .from(attendance)
    .where(and(eq(attendance.applicantId, sheet.applicantId), eq(attendance.shiftNo, sheet.shiftNo)))
    .limit(1);
  if (att?.status === 'absent') {
    await db.update(sheets).set({ status: 'absent', updatedAt: new Date() }).where(eq(sheets.sheetId, sheetId));
    return { status: 'absent' as const };
  }
  if (!sheet.machineReadable || !sheet.responses) {
    if (sheet.status !== 'manual_review') {
      await db.update(sheets).set({ status: 'manual_review', updatedAt: new Date() }).where(eq(sheets.sheetId, sheetId));
    }
    return { status: 'manual_review' as const };
  }
  const key = await latestKey(db, sheet.shiftNo);
  if (!key) return { status: 'no_key' as const };
  const { raw, correct, wrong, blank } = rawScore(sheet.responses, key.questions);

  await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(scores).where(eq(scores.sheetId, sheetId)).limit(1);
    await tx
      .insert(scores)
      .values({
        sheetId,
        applicantId: sheet.applicantId,
        shiftNo: sheet.shiftNo,
        keyVersionId: key.id,
        rawMarks: raw.toFixed(2),
        correctCount: correct,
        wrongCount: wrong,
        blankCount: blank,
        status: 'scored',
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: scores.sheetId,
        set: {
          applicantId: sheet.applicantId,
          shiftNo: sheet.shiftNo,
          keyVersionId: key.id,
          rawMarks: raw.toFixed(2),
          correctCount: correct,
          wrongCount: wrong,
          blankCount: blank,
          status: 'scored',
          updatedAt: new Date(),
        },
      });
    await tx.update(sheets).set({ status: 'scored', updatedAt: new Date() }).where(eq(sheets.sheetId, sheetId));
    const same = existing && existing.keyVersionId === key.id && Number(existing.rawMarks) === raw;
    if (!same) {
      await tx.insert(scoreHistory).values({
        sheetId,
        applicantId: sheet.applicantId,
        shiftNo: sheet.shiftNo,
        keyVersionId: key.id,
        rawMarks: raw.toFixed(2),
        reason,
        createdAt: await getNow(tx),
      });
    }
    await emitEvent(tx, {
      type: 'score.sheet.scored',
      aggregateId: sheetId,
      payload: { sheetId, applicantId: sheet.applicantId, shiftNo: sheet.shiftNo, keyVersionId: key.id, rawMarks: raw },
      traceId,
      dedupeKey: `score.sheet.scored:${sheetId}:${key.id}:${raw}`,
    });
  });
  return { status: 'scored' as const, raw };
}

/** Called after each sheet scores. Queues normalisation once nothing readable is pending. */
export async function tryScheduleNormalisation(traceId: string, reason = 'normalisation') {
  const [pending] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(sheets)
    .where(and(eq(sheets.status, 'uploaded'), eq(sheets.machineReadable, true)));
  const [scored] = await db.select({ n: sql<number>`count(*)::int` }).from(scores);
  if (Number(pending?.n ?? 0) === 0 && Number(scored?.n ?? 0) > 0) {
    await enqueueNormalise(reason, traceId);
  }
}

/* ------------------------------------------------------------------ */
/* Rescore a shift after a key revision                                */
/* ------------------------------------------------------------------ */
export async function rescoreShift(shiftNo: number, keyVersionId: string, reason: string, traceId: string) {
  const [key] = await db.select().from(answerKeyVersions).where(eq(answerKeyVersions.id, keyVersionId)).limit(1);
  if (!key) throw new Error('Key version not found');
  const sheetRows = await db
    .select()
    .from(sheets)
    .where(and(eq(sheets.shiftNo, shiftNo), eq(sheets.status, 'scored'), eq(sheets.machineReadable, true)));
  let changed = 0;
  for (const sheet of sheetRows) {
    if (!sheet.responses) continue;
    const { raw, correct, wrong, blank } = rawScore(sheet.responses, key.questions);
    await db.transaction(async (tx) => {
      const [existing] = await tx.select().from(scores).where(eq(scores.sheetId, sheet.sheetId)).limit(1);
      await tx
        .insert(scores)
        .values({
          sheetId: sheet.sheetId,
          applicantId: sheet.applicantId,
          shiftNo,
          keyVersionId,
          rawMarks: raw.toFixed(2),
          correctCount: correct,
          wrongCount: wrong,
          blankCount: blank,
          normalisedMarks: null,
          normalisationVersionId: null,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: scores.sheetId,
          set: {
            keyVersionId,
            rawMarks: raw.toFixed(2),
            correctCount: correct,
            wrongCount: wrong,
            blankCount: blank,
            normalisedMarks: null,
            normalisationVersionId: null,
            updatedAt: new Date(),
          },
        });
      if (!existing || existing.keyVersionId !== keyVersionId || Number(existing.rawMarks) !== raw) {
        changed++;
        await tx.insert(scoreHistory).values({
          sheetId: sheet.sheetId,
          applicantId: sheet.applicantId,
          shiftNo,
          keyVersionId,
          rawMarks: raw.toFixed(2),
          reason: `rescore:${reason}`,
          createdAt: await getNow(tx),
        });
      }
    });
  }
  await enqueueNormalise(`rescore:${reason}`, traceId);
  return { shiftNo, keyVersionId, sheets: sheetRows.length, changed };
}

/* ------------------------------------------------------------------ */
/* Normalisation                                                       */
/* ------------------------------------------------------------------ */
function stats(values: number[]) {
  const count = values.length;
  const mean = values.reduce((a, b) => a + b, 0) / count;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / count; // population variance
  return { mean, stddev: Math.sqrt(variance), count };
}

export function computeNormalised(raw: number, shift: { mean: number; stddev: number }, overall: { mean: number; stddev: number }) {
  if (shift.stddev === 0) return round2(overall.mean);
  return round2(((raw - shift.mean) / shift.stddev) * overall.stddev + overall.mean);
}

export async function normaliseScores(reason: string, traceId: string) {
  const scoreRows = await db.select().from(scores).where(eq(scores.status, 'scored'));
  if (scoreRows.length === 0) return { version: null, count: 0 };
  const signature = createHash('sha256')
    .update(
      scoreRows
        .map((s) => `${s.sheetId}:${s.keyVersionId}:${Number(s.rawMarks).toFixed(2)}`)
        .sort()
        .join('|'),
    )
    .digest('hex');
  const [existing] = await db
    .select()
    .from(normalisationVersions)
    .where(eq(normalisationVersions.signature, signature))
    .orderBy(desc(normalisationVersions.version))
    .limit(1);
  if (existing) {
    // Re-apply the version computed for exactly this score set. Used when a
    // bad normalisation is corrected back to the known-good version.
    const overall = { mean: Number(existing.overallMean), stddev: Number(existing.overallStddev) };
    for (const s of scoreRows) {
      const st = existing.shiftStats[String(s.shiftNo)];
      if (!st) continue;
      const normalised = computeNormalised(Number(s.rawMarks), st, overall);
      await db
        .update(scores)
        .set({ normalisedMarks: normalised.toFixed(2), normalisationVersionId: existing.id })
        .where(eq(scores.sheetId, s.sheetId));
    }
    return { version: existing.version, normalisationVersionId: existing.id, count: scoreRows.length, reused: true };
  }

  const byShift = new Map<number, number[]>();
  for (const s of scoreRows) {
    const arr = byShift.get(s.shiftNo) ?? [];
    arr.push(Number(s.rawMarks));
    byShift.set(s.shiftNo, arr);
  }
  const shiftStats: Record<string, { mean: number; stddev: number; count: number }> = {};
  for (const [shiftNo, vals] of [...byShift.entries()].sort((a, b) => a[0] - b[0])) {
    const st = stats(vals);
    shiftStats[String(shiftNo)] = { mean: round4(st.mean), stddev: round4(st.stddev), count: st.count };
  }
  const overall = stats(scoreRows.map((s) => Number(s.rawMarks)));
  const overallClean = { mean: round4(overall.mean), stddev: round4(overall.stddev) };

  const result = await db.transaction(async (tx) => {
    // Serialise version numbering across concurrent normalise jobs/replicas.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('parikshahub.normalise'))`);
    const [maxRow] = await tx
      .select({ max: sql<number>`coalesce(max(${normalisationVersions.version}), 0)::int` })
      .from(normalisationVersions);
    const version = Number(maxRow?.max ?? 0) + 1;
    const [norm] = await tx
      .insert(normalisationVersions)
      .values({
        version,
        overallMean: overallClean.mean.toFixed(4),
        overallStddev: overallClean.stddev.toFixed(4),
        shiftStats,
        signature,
        reason,
        createdAt: await getNow(tx),
      })
      .returning();

    for (const s of scoreRows) {
      const st = shiftStats[String(s.shiftNo)]!;
      const normalised = computeNormalised(Number(s.rawMarks), st, overallClean);
      await tx
        .update(scores)
        .set({ normalisedMarks: normalised.toFixed(2), normalisationVersionId: norm.id })
        .where(eq(scores.sheetId, s.sheetId));
      const [hist] = await tx
        .select()
        .from(scoreHistory)
        .where(and(eq(scoreHistory.sheetId, s.sheetId), eq(scoreHistory.keyVersionId, s.keyVersionId)))
        .orderBy(desc(scoreHistory.createdAt))
        .limit(1);
      if (hist) {
        await tx
          .update(scoreHistory)
          .set({ normalisationVersionId: norm.id, normalisedMarks: normalised.toFixed(2) })
          .where(eq(scoreHistory.id, hist.id));
      } else {
        await tx.insert(scoreHistory).values({
          sheetId: s.sheetId,
          applicantId: s.applicantId,
          shiftNo: s.shiftNo,
          keyVersionId: s.keyVersionId,
          normalisationVersionId: norm.id,
          rawMarks: s.rawMarks,
          normalisedMarks: normalised.toFixed(2),
          reason,
          createdAt: await getNow(tx),
        });
      }
    }
    await tx.insert(auditLog).values({
      actor: 'system',
      action: 'scores.normalised',
      entity: 'normalisation_version',
      entityId: norm.id,
      detail: { version, reason, count: scoreRows.length, overall: overallClean },
      traceId,
    });
    await emitEvent(tx, {
      type: 'scores.normalised',
      aggregateId: norm.id,
      payload: { normalisationVersionId: norm.id, version, count: scoreRows.length, reason },
      traceId,
      dedupeKey: `scores.normalised:${norm.id}`,
    });
    return norm;
  });
  return { version: result.version, normalisationVersionId: result.id, count: scoreRows.length, reused: false };
}

function round4(n: number) {
  return Math.round((n + Number.EPSILON) * 10000) / 10000;
}

/* ------------------------------------------------------------------ */
/* Manual review of unreadable sheets                                  */
/* ------------------------------------------------------------------ */
export const manualReviewSchema = z.object({
  responses: z.record(z.string(), z.string().nullable()),
});

export async function submitManualReview(sheetId: string, responses: Record<string, string | null>, actor: string, traceId: string) {
  const [sheet] = await db.select().from(sheets).where(eq(sheets.sheetId, sheetId)).limit(1);
  if (!sheet) throw Object.assign(new Error('Sheet not found'), { status: 404 });
  if (sheet.status === 'absent') throw Object.assign(new Error('Candidate was marked absent; sheet cannot be scored'), { status: 409 });
  if (sheet.status === 'invalid') throw Object.assign(new Error('Corrupt sheet cannot be scored'), { status: 409 });
  await db.transaction(async (tx) => {
    await tx
      .update(sheets)
      .set({ responses, machineReadable: true, status: 'uploaded', updatedAt: new Date() })
      .where(eq(sheets.sheetId, sheetId));
    await tx.insert(auditLog).values({
      actor,
      action: 'sheet.manual_review_submitted',
      entity: 'sheet',
      entityId: sheetId,
      detail: { reviewedResponses: Object.keys(responses).length },
      traceId,
    });
  });
  await enqueueProcessSheet(sheetId, traceId);
  return { sheetId, status: 'queued_for_scoring' };
}

/* ------------------------------------------------------------------ */
/* Consumer bodies                                                     */
/* ------------------------------------------------------------------ */
export async function handleKeyRevised(payload: { shiftNo: number; newKeyVersionId: string; reason?: string }, traceId: string) {
  if (!payload.newKeyVersionId) return;
  await enqueueRescoreShift(payload.shiftNo, payload.newKeyVersionId, payload.reason ?? 'key_revision', traceId);
}

export async function recordAttendance(input: {
  eventId: string;
  applicantId: string;
  shiftNo: number;
  centreCode?: string;
  status: 'present' | 'absent';
  occurredAt: string;
}) {
  const result = await db.transaction(async (tx) => {
    const seen = await tx
      .insert(processedEvents)
      .values({ consumer: 'attendance', eventId: input.eventId })
      .onConflictDoNothing()
      .returning();
    if (seen.length === 0) return { duplicate: true, applied: false, toRescore: [] as string[] };
    const occurredAt = new Date(input.occurredAt);
    // Out-of-order events are compared by occurrence time, not arrival time.
    const { attendance } = await import('../db/schema.js');
    const [current] = await tx
      .select()
      .from(attendance)
      .where(and(eq(attendance.applicantId, input.applicantId), eq(attendance.shiftNo, input.shiftNo)))
      .limit(1)
      .for('update');
    if (current && new Date(current.occurredAt).getTime() > occurredAt.getTime()) {
      return { duplicate: false, applied: false, stale: true, toRescore: [] as string[] };
    }
    await tx
      .insert(attendance)
      .values({
        applicantId: input.applicantId,
        shiftNo: input.shiftNo,
        centreCode: input.centreCode ?? null,
        status: input.status,
        occurredAt,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [attendance.applicantId, attendance.shiftNo],
        set: { status: input.status, occurredAt, centreCode: input.centreCode ?? null, updatedAt: new Date() },
      });
    const sheetRows = await tx
      .select()
      .from(sheets)
      .where(and(eq(sheets.applicantId, input.applicantId), eq(sheets.shiftNo, input.shiftNo)));
    const toRescore: string[] = [];
    for (const sheet of sheetRows) {
      if (input.status === 'absent') {
        await tx.update(sheets).set({ status: 'absent', updatedAt: new Date() }).where(eq(sheets.sheetId, sheet.sheetId));
        await tx.delete(scores).where(eq(scores.sheetId, sheet.sheetId));
      } else if (sheet.status === 'absent') {
        await tx.update(sheets).set({ status: sheet.responses ? 'uploaded' : 'manual_review', updatedAt: new Date() }).where(eq(sheets.sheetId, sheet.sheetId));
        if (sheet.responses) toRescore.push(sheet.sheetId);
      }
    }
    await tx.insert(auditLog).values({
      actor: 'hub',
      action: input.status === 'absent' ? 'attendance.absent_flagged' : 'attendance.present',
      entity: 'applicant',
      entityId: input.applicantId,
      detail: { shiftNo: input.shiftNo, occurredAt: input.occurredAt, affectedSheets: sheetRows.length },
      traceId: input.eventId,
    });
    return { duplicate: false, applied: true, toRescore };
  });
  // A present-after-absent correction must be re-scored, not just flipped back
  // to 'uploaded' (which would strand it in the publication gate).
  for (const sheetId of result.toRescore ?? []) {
    await enqueueProcessSheet(sheetId, `tr_att_${input.eventId}`).catch(() => undefined);
  }
  // Removing a scored sheet changes the shift distribution; recompute normalisation.
  if (result.applied && input.status === 'absent') {
    await enqueueNormalise('attendance:absent', input.eventId).catch(() => undefined);
  }
  return result;
}

export async function scoreOverview() {
  const [sheetCounts] = await db
    .select({
      total: sql<number>`count(*)::int`,
      scored: sql<number>`count(*) filter (where ${sheets.status} = 'scored')::int`,
      manualReview: sql<number>`count(*) filter (where ${sheets.status} = 'manual_review')::int`,
      absent: sql<number>`count(*) filter (where ${sheets.status} = 'absent')::int`,
      invalid: sql<number>`count(*) filter (where ${sheets.status} = 'invalid')::int`,
    })
    .from(sheets);
  const [norm] = await db.select().from(normalisationVersions).orderBy(desc(normalisationVersions.version)).limit(1);
  const keys = await getAnswerKeys();
  const latestByShift = new Map<number, (typeof keys)[number]>();
  for (const k of keys) if (!latestByShift.has(k.shiftNo)) latestByShift.set(k.shiftNo, k);
  return {
    sheets: sheetCounts,
    normalisation: norm ?? null,
    keys: [...latestByShift.values()].sort((a, b) => a.shiftNo - b.shiftNo).map((k) => ({ shiftNo: k.shiftNo, version: k.version, status: k.status, id: k.id })),
  };
}

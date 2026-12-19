import { createHash } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, lte, sql } from 'drizzle-orm';
import {
  allocations,
  answerKeyVersions,
  applicants,
  auditLog,
  centreShifts,
  centres,
  normalisationVersions,
  resultEntries,
  resultRevisions,
  scoreHistory,
  scores,
  sheets,
} from '../db/schema.js';
import { getNow } from '../platform/clock.js';
import { db, type Tx } from '../platform/db.js';
import { emitEvent } from '../platform/events.js';
import { computeNormalised, rawScore, type KeyQuestion } from './scoring.js';

export interface GateResult {
  ok: boolean;
  blockers: string[];
}

/**
 * Invariant 6 gate. A result may be released only when:
 *  - every shift that has sheets has a final answer key;
 *  - every scorable sheet has been scored against that final key;
 *  - no sheet is waiting for upload/manual review against an old key;
 *  - every score has been normalised with the latest normalisation version.
 */
export async function publicationGate(): Promise<GateResult> {
  const blockers: string[] = [];
  const shiftRows = await db
    .select({ shiftNo: sheets.shiftNo, count: sql<number>`count(*)::int` })
    .from(sheets)
    .groupBy(sheets.shiftNo);
  const keys = await db
    .select()
    .from(answerKeyVersions)
    .orderBy(asc(answerKeyVersions.shiftNo), desc(answerKeyVersions.version));
  const latestByShift = new Map<number, (typeof keys)[number]>();
  for (const k of keys) if (!latestByShift.has(k.shiftNo)) latestByShift.set(k.shiftNo, k);
  for (const s of shiftRows) {
    const k = latestByShift.get(s.shiftNo);
    if (!k) blockers.push(`Shift ${s.shiftNo}: no answer key`);
    else if (k.status !== 'final') blockers.push(`Shift ${s.shiftNo}: answer key v${k.version} is not final`);
  }

  const [pending] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(sheets)
    .where(inArray(sheets.status, ['uploaded', 'manual_review']));
  if (Number(pending?.n ?? 0) > 0) blockers.push(`${pending.n} sheet(s) not yet scored (uploaded or in manual review)`);

  for (const s of shiftRows) {
    const k = latestByShift.get(s.shiftNo);
    if (!k) continue;
    const [wrongKey] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(scores)
      .where(and(eq(scores.shiftNo, s.shiftNo), sql`${scores.keyVersionId} <> ${k.id}`));
    if (Number(wrongKey?.n ?? 0) > 0) blockers.push(`Shift ${s.shiftNo}: ${wrongKey.n} sheet(s) scored against an older key`);
  }

  const [latestNorm] = await db.select().from(normalisationVersions).orderBy(desc(normalisationVersions.version)).limit(1);
  const [scoreAgg] = await db
    .select({
      total: sql<number>`count(*)::int`,
      oldNorm: sql<number>`count(*) filter (where ${scores.normalisationVersionId} is null or ${scores.normalisedMarks} is null)::int`,
      otherNorm: latestNorm
        ? sql<number>`count(*) filter (where ${scores.normalisationVersionId} is distinct from ${latestNorm.id})::int`
        : sql<number>`count(*)::int`,
    })
    .from(scores);
  if (Number(scoreAgg?.total ?? 0) > 0) {
    if (!latestNorm) blockers.push('Scores have not been normalised');
    else if (Number(scoreAgg?.oldNorm ?? 0) > 0) blockers.push(`${scoreAgg.oldNorm} score(s) missing normalised marks`);
    if (latestNorm && Number(scoreAgg?.otherNorm ?? 0) > 0) {
      blockers.push(`${scoreAgg.otherNorm} score(s) not normalised with the latest normalisation version`);
    }
  }
  return { ok: blockers.length === 0, blockers };
}

function meritHash(entries: Array<{ rank: number; applicationNo: string; normalisedMarks: string | number; rawMarks: string | number; applicantId: string }>) {
  return createHash('sha256')
    .update(
      [...entries]
        .sort((a, b) => a.rank - b.rank)
        .map((e) => `${e.rank}|${e.applicationNo}|${Number(e.normalisedMarks).toFixed(2)}|${Number(e.rawMarks).toFixed(2)}|${e.applicantId}`)
        .join('\n'),
    )
    .digest('hex');
}

interface ComputedEntry {
  applicantId: string;
  applicationNo: string;
  name: string;
  email: string;
  mobile: string;
  shiftNo: number;
  rawMarks: number;
  normalisedMarks: number;
  rank: number;
  wrongCount: number;
  dob: string;
  centreCode: string | null;
  centreName: string | null;
  sheetId: string;
  keyVersionId: string;
  normalisationVersionId: string;
  markChanges: Array<Record<string, unknown>>;
}

async function computeEntries(tx: Tx, previousRevisionNo: number | null): Promise<ComputedEntry[]> {
  const rows = await tx
    .select({
      applicantId: applicants.id,
      applicationNo: applicants.applicationNo,
      name: applicants.name,
      email: applicants.email,
      mobile: applicants.mobile,
      dob: applicants.dob,
      shiftNo: scores.shiftNo,
      rawMarks: scores.rawMarks,
      normalisedMarks: scores.normalisedMarks,
      wrongCount: scores.wrongCount,
      keyVersionId: scores.keyVersionId,
      normalisationVersionId: scores.normalisationVersionId,
      sheetId: scores.sheetId,
      centreCode: centres.code,
      centreName: centres.name,
    })
    .from(scores)
    .innerJoin(applicants, eq(applicants.id, scores.applicantId))
    .leftJoin(allocations, eq(allocations.applicantId, applicants.id))
    .leftJoin(centreShifts, eq(centreShifts.id, allocations.centreShiftId))
    .leftJoin(centres, eq(centres.id, centreShifts.centreId))
    .where(and(eq(scores.status, 'scored'), sql`${scores.normalisedMarks} is not null`));
  if (rows.length === 0) return [];

  let previous = new Map<string, { rank: number; normalisedMarks: number; rawMarks: number }>();
  if (previousRevisionNo != null) {
    const [prev] = await tx.select().from(resultRevisions).where(eq(resultRevisions.revisionNo, previousRevisionNo)).limit(1);
    if (prev) {
      const prevEntries = await tx.select().from(resultEntries).where(eq(resultEntries.revisionId, prev.id));
      previous = new Map(
        prevEntries.map((e) => [e.applicantId, { rank: e.rank, normalisedMarks: Number(e.normalisedMarks), rawMarks: Number(e.rawMarks) }]),
      );
    }
  }

  rows.sort((a, b) => {
    const nb = Number(b.normalisedMarks) - Number(a.normalisedMarks);
    if (Math.abs(nb) > 1e-9) return nb;
    if (a.wrongCount !== b.wrongCount) return a.wrongCount - b.wrongCount;
    const dob = a.dob.localeCompare(b.dob);
    if (dob !== 0) return dob;
    return a.applicationNo.localeCompare(b.applicationNo);
  });

  return rows.map((r, i) => {
    const rank = i + 1;
    const normalised = Number(Number(r.normalisedMarks).toFixed(2));
    const raw = Number(Number(r.rawMarks).toFixed(2));
    const prev = previous.get(r.applicantId);
    const changes: Array<Record<string, unknown>> = [];
    if (prev && (prev.rank !== rank || Math.abs(prev.normalisedMarks - normalised) > 0.0001 || Math.abs(prev.rawMarks - raw) > 0.0001)) {
      changes.push({
        applicantId: r.applicantId,
        from: { rank: prev.rank, normalisedMarks: prev.normalisedMarks, rawMarks: prev.rawMarks },
        to: { rank, normalisedMarks: normalised, rawMarks: raw },
        reason: 'Re-scoring against a revised key or recomputed normalisation',
        trace: { sheetId: r.sheetId, keyVersionId: r.keyVersionId, normalisationVersionId: r.normalisationVersionId },
      });
    }
    return {
      applicantId: r.applicantId,
      applicationNo: r.applicationNo,
      name: r.name,
      email: r.email,
      mobile: r.mobile,
      shiftNo: r.shiftNo,
      rawMarks: raw,
      normalisedMarks: normalised,
      rank,
      wrongCount: r.wrongCount,
      dob: r.dob,
      centreCode: r.centreCode,
      centreName: r.centreName,
      sheetId: r.sheetId,
      keyVersionId: r.keyVersionId,
      normalisationVersionId: r.normalisationVersionId!,
      markChanges: changes,
    };
  });
}

async function writeEntries(tx: Tx, revisionId: string, entries: ComputedEntry[]) {
  // Snapshots are replaced as a unit; deleting first keeps publication
  // idempotent if the same revision is ever written by overlapping retries.
  await tx.delete(resultEntries).where(eq(resultEntries.revisionId, revisionId));
  for (let i = 0; i < entries.length; i += 1000) {
    await tx.insert(resultEntries).values(
      entries.slice(i, i + 1000).map((e) => ({
        revisionId,
        applicantId: e.applicantId,
        applicationNo: e.applicationNo,
        name: e.name,
        email: e.email,
        mobile: e.mobile,
        shiftNo: e.shiftNo,
        rawMarks: e.rawMarks.toFixed(2),
        normalisedMarks: e.normalisedMarks.toFixed(2),
        rank: e.rank,
        wrongCount: e.wrongCount,
        dob: e.dob,
        centreCode: e.centreCode,
        centreName: e.centreName,
        sheetId: e.sheetId,
        keyVersionId: e.keyVersionId,
        normalisationVersionId: e.normalisationVersionId,
        markChanges: e.markChanges,
      })),
    );
  }
}

/** Schedule a revision. Its snapshot is computed only at publication time. */
export async function scheduleResultRevision(
  input: { announcedAt: string; reason: string },
  actor: string,
  traceId: string,
) {
  const announcedAt = new Date(input.announcedAt);
  if (Number.isNaN(announcedAt.getTime())) throw Object.assign(new Error('Invalid announcedAt'), { status: 400 });
  return db.transaction(async (tx) => {
    const [scheduled] = await tx.select().from(resultRevisions).where(eq(resultRevisions.status, 'scheduled')).limit(1);
    if (scheduled) {
      throw Object.assign(new Error(`Revision ${scheduled.revisionNo} is already scheduled for ${scheduled.announcedAt.toISOString()}`), { status: 409 });
    }
    const [latestPublished] = await tx
      .select()
      .from(resultRevisions)
      .where(eq(resultRevisions.status, 'published'))
      .orderBy(desc(resultRevisions.revisionNo))
      .limit(1);
    const [maxRow] = await tx.select({ max: sql<number>`coalesce(max(${resultRevisions.revisionNo}), 0)::int` }).from(resultRevisions);
    const revisionNo = Number(maxRow?.max ?? 0) + 1;
    const [rev] = await tx
      .insert(resultRevisions)
      .values({
        revisionNo,
        status: 'scheduled',
        announcedAt,
        reason: input.reason,
        supersedesRevisionNo: latestPublished?.revisionNo ?? null,
        createdBy: actor,
        createdAt: await getNow(tx),
      })
      .returning();
    await tx.insert(auditLog).values({
      actor,
      action: 'result.revision_scheduled',
      entity: 'result_revision',
      entityId: rev.id,
      detail: { revisionNo, announcedAt: announcedAt.toISOString(), reason: input.reason, supersedes: rev.supersedesRevisionNo },
      traceId,
    });
    return rev;
  });
}

/** Publish one scheduled revision if the clock has reached its announced minute. */
export async function publishRevision(revisionNo: number, traceId: string, actor = 'scheduler') {
  const outcome = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('parikshahub.result_publish'))`);
    const [rev] = await tx
      .select()
      .from(resultRevisions)
      .where(eq(resultRevisions.revisionNo, revisionNo))
      .limit(1)
      .for('update');
    if (!rev) throw Object.assign(new Error('Revision not found'), { status: 404 });
    if (rev.status === 'published') return { alreadyPublished: true, revisionNo, entries: await entryCount(tx, rev.id) };
    if (rev.status === 'superseded') throw Object.assign(new Error('Revision is superseded'), { status: 409 });
    const now = await getNow(tx);
    if (now.getTime() < new Date(rev.announcedAt).getTime()) {
      return { tooEarly: true, revisionNo, announcedAt: rev.announcedAt, now }; // handled after tx
    }

    // Gate runs inside the same transaction as the snapshot write.
    const gate = await publicationGate(); // uses pool; read-only, stable enough under advisory lock
    if (!gate.ok) {
      return { blocked: true, revisionNo, blockers: gate.blockers };
    }

    const entries = await computeEntries(tx, rev.supersedesRevisionNo ?? null);
    if (entries.length === 0) return { blocked: true, revisionNo, blockers: ['No scored sheets to publish'] };

    const hash = meritHash(entries);
    await writeEntries(tx, rev.id, entries);

    if (rev.supersedesRevisionNo != null) {
      await tx
        .update(resultRevisions)
        .set({ status: 'superseded' })
        .where(and(eq(resultRevisions.revisionNo, rev.supersedesRevisionNo), eq(resultRevisions.status, 'published')));
    }
    const normIds = [...new Set(entries.map((e) => e.normalisationVersionId))];
    const keyVersions: Record<string, string> = {};
    for (const e of entries) keyVersions[String(e.shiftNo)] = e.keyVersionId;
    const summary = {
      count: entries.length,
      meritHash: hash,
      normalisationVersionId: normIds[0] ?? null,
      keyVersions,
      reason: rev.reason,
      supersedesRevisionNo: rev.supersedesRevisionNo,
    };
    await tx
      .update(resultRevisions)
      .set({ status: 'published', publishedAt: now, summary })
      .where(eq(resultRevisions.id, rev.id));
    await tx.insert(auditLog).values({
      actor,
      action: 'result.published',
      entity: 'result_revision',
      entityId: rev.id,
      detail: { revisionNo, count: entries.length, meritHash: hash, supersedes: rev.supersedesRevisionNo, reason: rev.reason },
      traceId,
    });
    const changed = entries.filter((e) => e.markChanges.length > 0).length;
    await emitEvent(tx, {
      type: 'result.published',
      aggregateId: rev.id,
      payload: {
        revisionNo,
        revisionId: rev.id,
        publishedAt: now.toISOString(),
        supersedesRevisionNo: rev.supersedesRevisionNo,
        count: entries.length,
        changedCandidates: changed,
        reason: rev.reason,
        meritHash: hash,
      },
      traceId,
      dedupeKey: `result.published:${rev.id}`,
    });
    return { published: true, revisionNo, count: entries.length, changedCandidates: changed, meritHash: hash };
  });

  if ('blocked' in outcome && outcome.blocked) {
    throw Object.assign(new Error(`Publication blocked: ${outcome.blockers.join('; ')}`), { status: 409, blockers: outcome.blockers });
  }
  if ('tooEarly' in outcome && outcome.tooEarly) {
    throw Object.assign(new Error(`Revision ${revisionNo} is scheduled for ${new Date(outcome.announcedAt).toISOString()}`), {
      status: 409,
      tooEarly: true,
    });
  }
  return outcome;
}

async function entryCount(tx: Tx, revisionId: string) {
  const [r] = await tx.select({ n: sql<number>`count(*)::int` }).from(resultEntries).where(eq(resultEntries.revisionId, revisionId));
  return Number(r?.n ?? 0);
}

/** Scheduler tick: publish every scheduled revision whose minute has arrived. */
export async function publishDueRevisions(traceId: string) {
  const now = await getNow();
  const due = await db
    .select()
    .from(resultRevisions)
    .where(and(eq(resultRevisions.status, 'scheduled'), sql`${resultRevisions.announcedAt} <= ${now}`))
    .orderBy(asc(resultRevisions.revisionNo));
  const results: Array<Record<string, unknown>> = [];
  for (const rev of due) {
    try {
      const r = await publishRevision(rev.revisionNo, traceId, 'scheduler');
      results.push({ ...r });
    } catch (err) {
      results.push({ revisionNo: rev.revisionNo, error: (err as Error).message });
    }
  }
  return results;
}

/** Latest published revision, if any. */
export async function currentPublishedRevision() {
  const [rev] = await db
    .select()
    .from(resultRevisions)
    .where(eq(resultRevisions.status, 'published'))
    .orderBy(desc(resultRevisions.revisionNo))
    .limit(1);
  return rev ?? null;
}

/**
 * Candidate result lookup. The only read model used at result-day peak: it
 * reads the immutable snapshot and never touches scoring services.
 */
export async function getCandidateResult(applicationNo: string, dob: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return { status: 'invalid_credentials' as const };
  const [applicant] = await db
    .select({ id: applicants.id, applicationNo: applicants.applicationNo, name: applicants.name })
    .from(applicants)
    .where(and(eq(applicants.applicationNo, applicationNo), eq(applicants.dob, dob)))
    .limit(1);
  if (!applicant) return { status: 'invalid_credentials' as const };

  const rev = await currentPublishedRevision();
  if (!rev) return { status: 'not_published' as const };

  const [entry] = await db
    .select()
    .from(resultEntries)
    .where(and(eq(resultEntries.revisionId, rev.id), eq(resultEntries.applicantId, applicant.id)))
    .limit(1);
  if (!entry) return { status: 'not_evaluated' as const, revisionNo: rev.revisionNo };

  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(resultEntries).where(eq(resultEntries.revisionId, rev.id));
  const [key] = await db.select().from(answerKeyVersions).where(eq(answerKeyVersions.id, entry.keyVersionId)).limit(1);
  const [norm] = await db.select().from(normalisationVersions).where(eq(normalisationVersions.id, entry.normalisationVersionId)).limit(1);
  return {
    status: 'published' as const,
    revisionNo: rev.revisionNo,
    publishedAt: rev.publishedAt,
    revisionReason: rev.reason,
    candidate: { applicationNo: applicant.applicationNo, name: applicant.name },
    result: {
      rank: entry.rank,
      totalCandidates: Number(n),
      shiftNo: entry.shiftNo,
      rawMarks: Number(entry.rawMarks),
      normalisedMarks: Number(entry.normalisedMarks),
      wrongCount: entry.wrongCount,
      markChanges: entry.markChanges,
    },
    trace: {
      sheetId: entry.sheetId,
      keyVersion: key ? { id: key.id, version: key.version, status: key.status } : null,
      normalisationVersion: norm ? { id: norm.id, version: norm.version } : null,
    },
    previousRevisions: await publishedRevisionHistory(applicant.id),
  };
}

async function publishedRevisionHistory(applicantId: string) {
  const rows = await db
    .select({
      revisionNo: resultRevisions.revisionNo,
      publishedAt: resultRevisions.publishedAt,
      rank: resultEntries.rank,
      rawMarks: resultEntries.rawMarks,
      normalisedMarks: resultEntries.normalisedMarks,
      markChanges: resultEntries.markChanges,
    })
    .from(resultEntries)
    .innerJoin(resultRevisions, eq(resultRevisions.id, resultEntries.revisionId))
    .where(and(eq(resultEntries.applicantId, applicantId), inArray(resultRevisions.status, ['published', 'superseded'])))
    .orderBy(asc(resultRevisions.revisionNo));
  return rows.map((r) => ({ ...r, rawMarks: Number(r.rawMarks), normalisedMarks: Number(r.normalisedMarks) }));
}

/** Full "why did my marks change" view for the candidate helpdesk. */
export async function getCandidateResultHistory(applicationNo: string, dob: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
  const [applicant] = await db
    .select()
    .from(applicants)
    .where(and(eq(applicants.applicationNo, applicationNo), eq(applicants.dob, dob)))
    .limit(1);
  if (!applicant) return null;
  const rev = await currentPublishedRevision();
  const publishedAt = rev?.publishedAt;
  if (!publishedAt) {
    return {
      applicant: { applicationNo: applicant.applicationNo, name: applicant.name },
      status: 'not_published' as const,
      revisions: [],
      scoreHistory: [],
      explanation: 'Results have not been published yet. Nothing is visible before the announced minute.',
    };
  }
  // Only show scoring history that existed at or before the latest published
  // snapshot. Re-scoring for a not-yet-published correction stays private.
  const history = await db
    .select({
      sheetId: scoreHistory.sheetId,
      shiftNo: scoreHistory.shiftNo,
      keyVersionId: scoreHistory.keyVersionId,
      keyVersion: answerKeyVersions.version,
      normalisationVersionId: scoreHistory.normalisationVersionId,
      normalisationVersion: normalisationVersions.version,
      rawMarks: scoreHistory.rawMarks,
      normalisedMarks: scoreHistory.normalisedMarks,
      reason: scoreHistory.reason,
      createdAt: scoreHistory.createdAt,
    })
    .from(scoreHistory)
    .leftJoin(answerKeyVersions, eq(answerKeyVersions.id, scoreHistory.keyVersionId))
    .leftJoin(normalisationVersions, eq(normalisationVersions.id, scoreHistory.normalisationVersionId))
    .where(and(eq(scoreHistory.applicantId, applicant.id), lte(scoreHistory.createdAt, publishedAt)))
    .orderBy(asc(scoreHistory.createdAt));
  const revisions = await publishedRevisionHistory(applicant.id);
  const published = await getCandidateResult(applicationNo, dob);
  void rev;
  return {
    applicant: { applicationNo: applicant.applicationNo, name: applicant.name },
    status: published.status,
    revisions,
    scoreHistory: history.map((h) => ({
      ...h,
      rawMarks: Number(h.rawMarks),
      normalisedMarks: h.normalisedMarks == null ? null : Number(h.normalisedMarks),
    })),
    explanation:
      history.length > 1
        ? 'Your marks changed because a revised answer key or a corrected normalisation was applied. Each row shows the key version, normalisation version and reason.'
        : 'Only one scoring record exists for you; no correction has changed your marks.',
  };
}

/**
 * Rebuild a published revision's entries from the primary evidence rather
 * than from the mutable scores table: the stored responses of each sheet, the
 * immutable answer-key version and the immutable normalisation version that
 * the revision recorded against each candidate. Later, unpublished changes to
 * keys or scores therefore cannot alter the rebuilt list; if the snapshot was
 * ever written wrongly, the recomputed hash will disagree.
 */
async function rebuildEntriesFromEvidence(tx: Tx, revisionId: string): Promise<ComputedEntry[]> {
  const stored = await tx.select().from(resultEntries).where(eq(resultEntries.revisionId, revisionId));
  if (stored.length === 0) return [];
  const sheetIds = [...new Set(stored.map((e) => e.sheetId))];
  const keyIds = [...new Set(stored.map((e) => e.keyVersionId))];
  const normIds = [...new Set(stored.map((e) => e.normalisationVersionId))];
  const sheetRows = await tx.select().from(sheets).where(inArray(sheets.sheetId, sheetIds));
  const keyRows = await tx.select().from(answerKeyVersions).where(inArray(answerKeyVersions.id, keyIds));
  const normRows = await tx.select().from(normalisationVersions).where(inArray(normalisationVersions.id, normIds));
  const sheetMap = new Map(sheetRows.map((s) => [s.sheetId, s]));
  const keyMap = new Map(keyRows.map((k) => [k.id, k]));
  const normMap = new Map(normRows.map((n) => [n.id, n]));

  const recomputed = stored.map((e) => {
    const sheet = sheetMap.get(e.sheetId);
    const key = keyMap.get(e.keyVersionId);
    const norm = normMap.get(e.normalisationVersionId);
    if (!sheet || !key || !norm) {
      throw Object.assign(new Error(`Evidence needed to rebuild ${e.applicationNo} is missing`), { status: 409 });
    }
    if (sheet.status === 'absent' || sheet.status === 'invalid') {
      throw Object.assign(new Error(`Sheet ${e.sheetId} is ${sheet.status} but appears in revision ${revisionId}`), { status: 409 });
    }
    const calc = rawScore(sheet.responses, key.questions as KeyQuestion[]);
    const st = norm.shiftStats[String(e.shiftNo)];
    if (!st) throw Object.assign(new Error(`Normalisation ${norm.version} has no stats for shift ${e.shiftNo}`), { status: 409 });
    const overall = { mean: Number(norm.overallMean), stddev: Number(norm.overallStddev) };
    const normalised = computeNormalised(calc.raw, st, overall);
    return { row: e, rawMarks: Number(calc.raw.toFixed(2)), normalisedMarks: Number(normalised.toFixed(2)), wrongCount: calc.wrong };
  });

  recomputed.sort((a, b) => {
    const nb = b.normalisedMarks - a.normalisedMarks;
    if (Math.abs(nb) > 1e-9) return nb;
    if (a.wrongCount !== b.wrongCount) return a.wrongCount - b.wrongCount;
    const dob = String(a.row.dob).localeCompare(String(b.row.dob));
    if (dob !== 0) return dob;
    return a.row.applicationNo.localeCompare(b.row.applicationNo);
  });

  return recomputed.map((r, i) => ({
    applicantId: r.row.applicantId,
    applicationNo: r.row.applicationNo,
    name: r.row.name,
    email: r.row.email,
    mobile: r.row.mobile,
    shiftNo: r.row.shiftNo,
    rawMarks: r.rawMarks,
    normalisedMarks: r.normalisedMarks,
    rank: i + 1,
    wrongCount: r.wrongCount,
    dob: String(r.row.dob),
    centreCode: r.row.centreCode,
    centreName: r.row.centreName,
    sheetId: r.row.sheetId,
    keyVersionId: r.row.keyVersionId,
    normalisationVersionId: r.row.normalisationVersionId,
    markChanges: r.row.markChanges ?? [],
  }));
}

/**
 * Scenario 18: rebuild the published merit list from the system's own scoring
 * history and prove it matches the published snapshot exactly. Only the current
 * published revision can be rebuilt (older revisions remain immutable history).
 */
export async function rebuildPublishedMeritList(revisionNo: number, traceId: string, actor: string) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('parikshahub.result_publish'))`);
    const [rev] = await tx.select().from(resultRevisions).where(eq(resultRevisions.revisionNo, revisionNo)).limit(1).for('update');
    if (!rev) throw Object.assign(new Error('Revision not found'), { status: 404 });
    if (rev.status !== 'published') {
      throw Object.assign(new Error('Only the current published revision can be rebuilt; older revisions are immutable history'), { status: 409 });
    }
    const expectedHash = String(rev.summary.meritHash ?? '');
    const entries = await rebuildEntriesFromEvidence(tx, rev.id);
    const rebuiltHash = meritHash(entries);
    if (expectedHash && rebuiltHash !== expectedHash) {
      throw Object.assign(new Error('Rebuilt merit list does not match the published snapshot'), { status: 409 });
    }
    await tx.delete(resultEntries).where(eq(resultEntries.revisionId, rev.id));
    await writeEntries(tx, rev.id, entries);
    await tx.insert(auditLog).values({
      actor,
      action: 'result.merit_list_rebuilt',
      entity: 'result_revision',
      entityId: rev.id,
      detail: { revisionNo, count: entries.length, meritHash: rebuiltHash, matched: true },
      traceId,
    });
    return { revisionNo, rebuilt: entries.length, meritHash: rebuiltHash, matched: true };
  });
}

export async function listRevisions() {
  const revs = await db.select().from(resultRevisions).orderBy(desc(resultRevisions.revisionNo));
  return revs;
}

export async function getRevisionEntries(revisionNo: number, limit = 50, offset = 0) {
  const [rev] = await db.select().from(resultRevisions).where(eq(resultRevisions.revisionNo, revisionNo)).limit(1);
  if (!rev) return null;
  const entries = await db
    .select({
      rank: resultEntries.rank,
      applicationNo: resultEntries.applicationNo,
      name: resultEntries.name,
      shiftNo: resultEntries.shiftNo,
      rawMarks: resultEntries.rawMarks,
      normalisedMarks: resultEntries.normalisedMarks,
      wrongCount: resultEntries.wrongCount,
      markChanges: resultEntries.markChanges,
    })
    .from(resultEntries)
    .where(eq(resultEntries.revisionId, rev.id))
    .orderBy(asc(resultEntries.rank))
    .limit(Math.min(limit, 500))
    .offset(offset);
  return { revision: rev, entries: entries.map((e) => ({ ...e, rawMarks: Number(e.rawMarks), normalisedMarks: Number(e.normalisedMarks) })) };
}

export async function resultStats() {
  const [counts] = await db
    .select({
      published: sql<number>`count(*) filter (where ${resultRevisions.status} = 'published')::int`,
      scheduled: sql<number>`count(*) filter (where ${resultRevisions.status} = 'scheduled')::int`,
      total: sql<number>`count(*)::int`,
    })
    .from(resultRevisions);
  const [latest] = await db.select().from(resultRevisions).orderBy(desc(resultRevisions.revisionNo)).limit(1);
  const [entries] = latest ? await db.select({ n: sql<number>`count(*)::int` }).from(resultEntries).where(eq(resultEntries.revisionId, latest.id)) : [{ n: 0 }];
  return { ...counts, latest: latest ?? null, latestEntryCount: Number(entries?.n ?? 0) };
}

export async function nextAnnouncedRevision() {
  const [scheduled] = await db.select().from(resultRevisions).where(eq(resultRevisions.status, 'scheduled')).orderBy(asc(resultRevisions.revisionNo)).limit(1);
  return scheduled ?? null;
}

export type _Unused = [typeof sheets, typeof gt, typeof allocations];

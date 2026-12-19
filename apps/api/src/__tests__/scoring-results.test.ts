import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { db, pool } from '../platform/db.js';
import { closeQueues } from '../platform/queues.js';
import { setClock } from '../platform/clock.js';
import { computeNormalised, normaliseScores, processSheet, rawScore, rescoreShift, reviseAnswerKey } from '../services/scoring.js';
import {
  getCandidateResult,
  getCandidateResultHistory,
  publicationGate,
  publishRevision,
  rebuildPublishedMeritList,
  scheduleResultRevision,
} from '../services/results.js';
import {
  addApplicant,
  addKey,
  addSheet,
  makeKeyQuestions,
  resetDb,
  responsesWithCorrect,
} from '../test/helpers.js';

const T0 = new Date('2027-01-20T09:00:00.000Z');
const mins = (n: number) => new Date(T0.getTime() + n * 60_000);

afterAll(async () => {
  await closeQueues();
  await pool.end();
});

beforeEach(async () => {
  await resetDb();
});

describe('scoring rules (pure)', () => {
  it('awards +1 correct, -0.25 wrong, 0 blank, +1 for dropped and ignores unknown responses', () => {
    const questions = Array.from({ length: 20 }, (_, i) => ({ q: i + 1, correct: ['A'], dropped: i === 19 }));
    const responses: Record<string, string | null> = {};
    for (let q = 1; q <= 10; q++) responses[String(q)] = 'A'; // 10 correct
    for (let q = 11; q <= 14; q++) responses[String(q)] = 'B'; // 4 wrong
    responses['15'] = ''; // blank
    responses['999'] = 'A'; // not in key: ignored
    const r = rawScore(responses, questions);
    // 10*1 + 4*(-0.25) + dropped (+1) = 10
    expect(r.raw).toBe(10);
    expect(r.correct).toBe(10);
    expect(r.wrong).toBe(4);
    expect(r.blank).toBe(5);
  });

  it('uses the z-score formula with population stddev and 2-decimal rounding', () => {
    const shift = { mean: 40, stddev: 5 };
    const overall = { mean: 45, stddev: 8 };
    const expected = Math.round((((60 - 40) / 5) * 8 + 45 + Number.EPSILON) * 100) / 100;
    expect(computeNormalised(60, shift, overall)).toBe(expected);
    // Zero shift variance: everyone maps to the overall mean (no NaN).
    expect(computeNormalised(50, { mean: 50, stddev: 0 }, overall)).toBe(45);
  });
});

describe('Scenario 4 & 12 — key revision, historical marks, normalisation', () => {
  it('keeps immutable keys, rescores sheets and records score history', async () => {
    const key = makeKeyQuestions(1);
    const baseKey = await addKey(1, 'final', key);
    const a = await addApplicant();
    const sheet = await addSheet({
      sheetId: 'S-1',
      applicantId: a.id,
      shiftNo: 1,
      responses: responsesWithCorrect(key, 100),
    });
    const first = await processSheet(sheet.sheetId, 'tr_test');
    expect(first.status).toBe('scored');
    expect(first.raw).toBe(100);

    // Revise Q1 to a different option and drop Q2. Old key must remain in history.
    const oldAnswer = key[0]!.correct[0]!;
    const newAnswer = ['A', 'B', 'C', 'D'].find((x) => x !== oldAnswer)!;
    const revised = await reviseAnswerKey(
      { shiftNo: 1, reason: 'Q1 answer key typo', changes: [{ questionNo: 1, correct: [newAnswer] }], droppedQuestion: 2 },
      'examiner',
      'tr_test',
    );
    expect(revised.version).toBe(2);
    const oldRow = await db.execute(sql`select status, questions from answer_key_versions where id = ${baseKey.id}`);
    expect((oldRow.rows[0] as { status: string }).status).toBe('superseded');

    const rescored = await rescoreShift(1, revised.key.id, 'key_revision', 'tr_test');
    expect(rescored.sheets).toBe(1);
    // Candidate had 100 correct (0 wrong); after the revision Q1 is wrong and Q2
    // is dropped, so raw = 99 correct - 0.25 + 1 dropped = 98.75.
    expect(rescored.changed).toBe(1);
    const scoreRow = await db.execute(sql`select raw_marks, key_version_id from scores where sheet_id = 'S-1'`);
    expect(Number((scoreRow.rows[0] as { raw_marks: string }).raw_marks)).toBe(98.75);
    expect((scoreRow.rows[0] as { key_version_id: string }).key_version_id).toBe(revised.key.id);

    const hist = await db.execute(sql`select raw_marks, reason, key_version_id from score_history where sheet_id = 'S-1' order by created_at`);
    expect(hist.rows.length).toBe(2);
    expect(Number((hist.rows[0] as { raw_marks: string }).raw_marks)).toBe(100);
    expect(Number((hist.rows[1] as { raw_marks: string }).raw_marks)).toBe(98.75);
    expect((hist.rows[1] as { reason: string }).reason).toBe('rescore:key_revision');
  });

  it('recomputes normalisation deterministically and reuses a cached signature', async () => {
    await addKey(1, 'final');
    await addKey(2, 'final');
    // three candidates per shift with different raw scores
    const counts: Array<[number, number]> = [
      [1, 120],
      [1, 110],
      [1, 100],
      [2, 115],
      [2, 105],
      [2, 95],
    ];
    let i = 0;
    for (const [shiftNo, correct] of counts) {
      const a = await addApplicant({ dob: `1995-01-0${(i % 9) + 1}` });
      i++;
      const key = (await db.execute(sql`select questions from answer_key_versions where shift_no = ${shiftNo} order by version desc limit 1`)).rows[0] as { questions: ReturnType<typeof makeKeyQuestions> };
      await addSheet({ sheetId: `N-${i}`, applicantId: a.id, shiftNo, responses: responsesWithCorrect(key.questions, correct) });
      await processSheet(`N-${i}`, 'tr_test');
    }
    const v1 = await normaliseScores('first pass', 'tr_test');
    expect(v1.version).toBe(1);
    const scores1 = (await db.execute(sql`select sheet_id, normalised_marks, normalisation_version_id from scores order by sheet_id`)).rows;
    expect(scores1.every((r) => Number((r as { normalised_marks: string }).normalised_marks) !== 0)).toBe(true);
    const again = await normaliseScores('second pass, same scores', 'tr_test');
    expect(again.reused).toBe(true);
    expect(again.version).toBe(1);
    const scores2 = (await db.execute(sql`select sheet_id, normalised_marks, normalisation_version_id from scores order by sheet_id`)).rows;
    expect(scores2).toEqual(scores1);
  });
});

describe('Scenario 7 & 18 — gated publication, snapshots, privacy and rebuild', () => {
  async function setupThree() {
    const key1 = makeKeyQuestions(1);
    const key2 = makeKeyQuestions(2);
    await addKey(1, 'final', key1);
    await addKey(2, 'final', key2);
    const a1 = await addApplicant({ applicationNo: 'AP-26-900001', name: 'Alpha', dob: '1994-01-01', createdAt: new Date(Date.now() - 5000) });
    const a2 = await addApplicant({ applicationNo: 'AP-26-900002', name: 'Beta', dob: '1994-01-02', createdAt: new Date(Date.now() - 4000) });
    const a3 = await addApplicant({ applicationNo: 'AP-26-900003', name: 'Gamma', dob: '1994-01-03', createdAt: new Date(Date.now() - 3000) });
    await addSheet({ sheetId: 'R-1', applicantId: a1.id, shiftNo: 1, responses: responsesWithCorrect(key1, 120) });
    await addSheet({ sheetId: 'R-2', applicantId: a2.id, shiftNo: 1, responses: responsesWithCorrect(key1, 110) });
    await addSheet({ sheetId: 'R-3', applicantId: a3.id, shiftNo: 2, responses: responsesWithCorrect(key2, 100) });
    for (const id of ['R-1', 'R-2', 'R-3']) await processSheet(id, 'tr_test');
    await normaliseScores('initial', 'tr_test');
    return { a1, a2, a3, key1, key2 };
  }

  it('returns 409 before the announced minute and stays invisible to candidates until published', async () => {
    const { a1 } = await setupThree();
    await setClock(T0);
    const rev = await scheduleResultRevision({ announcedAt: mins(10).toISOString(), reason: 'First result' }, 'admin', 'tr_test');
    expect(rev.status).toBe('scheduled');

    await expect(publishRevision(rev.revisionNo, 'tr_test')).rejects.toMatchObject({ status: 409, tooEarly: true });
    const before = await getCandidateResult(a1.applicationNo, a1.dob);
    expect(before.status).toBe('not_published');
    const publishedCount = await db.execute(sql`select count(*)::int as n from result_revisions where status = 'published'`);
    expect((publishedCount.rows[0] as { n: number }).n).toBe(0);
    const entryCount = await db.execute(sql`select count(*)::int as n from result_entries`);
    expect((entryCount.rows[0] as { n: number }).n).toBe(0);

    await setClock(mins(11));
    const pub = await publishRevision(rev.revisionNo, 'tr_test');
    expect(pub.published).toBe(true);
    const after = await getCandidateResult(a1.applicationNo, a1.dob);
    expect(after.status).toBe('published');
    if (after.status === 'published') {
      expect(after.revisionNo).toBe(1);
      expect(after.result.rank).toBe(1);
      expect(after.result.totalCandidates).toBe(3);
      expect(after.result.rawMarks).toBe(120);
    }
    // credentials check: wrong dob gets nothing
    const bad = await getCandidateResult(a1.applicationNo, '1900-01-01');
    expect(bad.status).toBe('invalid_credentials');
  });

  it('keeps published snapshot immutable after rescue rescoring, then publishes a correction revision with history', async () => {
    const { a1, a2, key1 } = await setupThree();
    await setClock(T0);
    const rev1 = await scheduleResultRevision({ announcedAt: mins(10).toISOString(), reason: 'Initial' }, 'admin', 'tr_test');
    await setClock(mins(11));
    await publishRevision(rev1.revisionNo, 'tr_test');
    const firstView = await getCandidateResult(a1.applicationNo, a1.dob);
    if (firstView.status !== 'published') throw new Error('expected published');
    expect(firstView.result.rawMarks).toBe(120);
    const firstNormalised = firstView.result.normalisedMarks;

    // Correct a key after publication without announcing the correction yet.
    await setClock(mins(12));
    const oldAnswer = key1[0]!.correct[0]!;
    const newAnswer = ['A', 'B', 'C', 'D'].find((x) => x !== oldAnswer)!;
    const revised = await reviseAnswerKey(
      { shiftNo: 1, reason: 'Q1 key correction', changes: [{ questionNo: 1, correct: [newAnswer] }] },
      'examiner',
      'tr_test',
    );
    await rescoreShift(1, revised.key.id, 'key_revision', 'tr_test');
    await normaliseScores('after key revision', 'tr_test');
    const gate = await publicationGate();
    expect(gate.ok).toBe(true);

    // The public snapshot and candidate-visible history must NOT change yet.
    const stillOld = await getCandidateResult(a1.applicationNo, a1.dob);
    if (stillOld.status !== 'published') throw new Error('expected published');
    expect(stillOld.revisionNo).toBe(1);
    expect(stillOld.result.rawMarks).toBe(120);
    expect(stillOld.result.normalisedMarks).toBe(firstNormalised);
    const historyBefore = await getCandidateResultHistory(a1.applicationNo, a1.dob);
    expect(historyBefore?.scoreHistory.length).toBe(1);
    expect(historyBefore?.scoreHistory[0]?.rawMarks).toBe(120);
    expect(historyBefore?.revisions.length).toBe(1);

    // Now announce and publish revision 2.
    const rev2 = await scheduleResultRevision({ announcedAt: mins(20).toISOString(), reason: 'Q1 key correction' }, 'admin', 'tr_test');
    await expect(scheduleResultRevision({ announcedAt: mins(25).toISOString(), reason: 'double schedule' }, 'admin', 'tr_test')).rejects.toMatchObject({ status: 409 });
    await setClock(mins(21));
    const pub2 = await publishRevision(rev2.revisionNo, 'tr_test');
    expect(pub2.published).toBe(true);
    expect(pub2.changedCandidates).toBeGreaterThan(0);

    const newView = await getCandidateResult(a1.applicationNo, a1.dob);
    if (newView.status !== 'published') throw new Error('expected published rev 2');
    expect(newView.revisionNo).toBe(2);
    // Q1 was correct (+1) and is now wrong (-0.25): 120 → 118.75.
    expect(newView.result.rawMarks).toBe(118.75);
    expect(newView.result.markChanges.length).toBeGreaterThan(0);
    expect(newView.previousRevisions.length).toBe(2);
    expect(newView.result.wrongCount).toBe(1);

    // Both revisions remain immutable in history; the latest is visible.
    const rows = await db.execute(sql`select revision_no, status from result_revisions order by revision_no`);
    expect(rows.rows).toEqual([
      { revision_no: 1, status: 'superseded' },
      { revision_no: 2, status: 'published' },
    ]);

    // Helpdesk history explains the change.
    const history = await getCandidateResultHistory(a1.applicationNo, a1.dob);
    expect(history?.scoreHistory.length).toBe(2);
    expect(history?.scoreHistory.map((h) => h.rawMarks)).toEqual([120, 118.75]);
    expect(history?.revisions.length).toBe(2);

    // Scenario 18: rebuild the published merit list from scoring history → identical hash.
    const rebuilt = await rebuildPublishedMeritList(2, 'tr_test', 'admin');
    expect(rebuilt.matched).toBe(true);
    expect(rebuilt.rebuilt).toBe(3);
    await expect(rebuildPublishedMeritList(1, 'tr_test', 'admin')).rejects.toMatchObject({ status: 409 });
    // Rebuild must not change what candidates see.
    const afterRebuild = await getCandidateResult(a2.applicationNo, a2.dob);
    if (afterRebuild.status !== 'published') throw new Error('expected published');
    expect(afterRebuild.revisionNo).toBe(2);
  });
});

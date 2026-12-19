import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { db, pool } from '../platform/db.js';
import { closeQueues } from '../platform/queues.js';
import { upcast, type EventEnvelope } from '../platform/events.js';
import { processSheet, recordAttendance } from '../services/scoring.js';
import { addApplicant, addKey, addSheet, makeKeyQuestions, resetDb, responsesWithCorrect } from '../test/helpers.js';

afterAll(async () => {
  await closeQueues();
  await pool.end();
});

beforeEach(async () => {
  await resetDb();
});

describe('Scenario 15 — late, out-of-order offline attendance', () => {
  it('flags a sheet absent even when attendance arrives after scoring, and ignores stale updates', async () => {
    const key = makeKeyQuestions(1);
    await addKey(1, 'final', key);
    const a = await addApplicant({ applicationNo: 'ATT-1' });
    await addSheet({ sheetId: 'ATT-S1', applicantId: a.id, shiftNo: 1, responses: responsesWithCorrect(key, 100) });
    const scored = await processSheet('ATT-S1', 'tr_test');
    expect(scored).toMatchObject({ status: 'scored', raw: 100 });

    // Attendance from the offline centre arrives hours later: the candidate was absent.
    const absent = await recordAttendance({
      eventId: 'centre-1-evt-2',
      applicantId: a.id,
      shiftNo: 1,
      centreCode: 'SGP-014',
      status: 'absent',
      occurredAt: '2027-01-17T10:05:00.000Z',
    });
    expect(absent).toMatchObject({ duplicate: false, applied: true });
    const sheet = await db.execute(sql`select status from sheets where sheet_id = 'ATT-S1'`);
    expect((sheet.rows[0] as { status: string }).status).toBe('absent');
    const scoreCount = await db.execute(sql`select count(*)::int as n from scores where sheet_id = 'ATT-S1'`);
    expect((scoreCount.rows[0] as { n: number }).n).toBe(0);
    const audit = await db.execute(sql`select count(*)::int as n from audit_log where action = 'attendance.absent_flagged'`);
    expect((audit.rows[0] as { n: number }).n).toBe(1);

    // Replaying the same event is a no-op.
    const dup = await recordAttendance({
      eventId: 'centre-1-evt-2',
      applicantId: a.id,
      shiftNo: 1,
      centreCode: 'SGP-014',
      status: 'absent',
      occurredAt: '2027-01-17T10:05:00.000Z',
    });
    expect(dup).toMatchObject({ duplicate: true, applied: false });

    // An older "present" event arrives even later (out of order) — it must not override.
    const stale = await recordAttendance({
      eventId: 'centre-1-evt-1',
      applicantId: a.id,
      shiftNo: 1,
      centreCode: 'SGP-014',
      status: 'present',
      occurredAt: '2027-01-17T10:00:00.000Z',
    });
    expect(stale).toMatchObject({ stale: true, applied: false });
    const afterStale = await db.execute(sql`select status from sheets where sheet_id = 'ATT-S1'`);
    expect((afterStale.rows[0] as { status: string }).status).toBe('absent');
    const att = await db.execute(sql`select status from attendance where applicant_id = ${a.id}`);
    expect((att.rows[0] as { status: string }).status).toBe('absent');

    // A newer correction ("present" after "absent") restores the sheet for rescoring.
    const corrected = await recordAttendance({
      eventId: 'centre-1-evt-3',
      applicantId: a.id,
      shiftNo: 1,
      centreCode: 'SGP-014',
      status: 'present',
      occurredAt: '2027-01-17T11:00:00.000Z',
    });
    expect(corrected).toMatchObject({ duplicate: false, applied: true });
    expect(corrected.toRescore).toContain('ATT-S1');
    const restored = await db.execute(sql`select status from sheets where sheet_id = 'ATT-S1'`);
    expect((restored.rows[0] as { status: string }).status).toBe('uploaded');
    const rescored = await processSheet('ATT-S1', 'tr_test');
    expect(rescored).toMatchObject({ status: 'scored', raw: 100 });
  });

  it('never scores a sheet that was uploaded after an absent attendance record and still counts it as flagged', async () => {
    const key = makeKeyQuestions(2);
    await addKey(2, 'final', key);
    const a = await addApplicant({ applicationNo: 'ATT-2' });
    // Attendance arrives first (centre was offline, sheet reaches the hub later).
    await recordAttendance({
      eventId: 'centre-2-evt-1',
      applicantId: a.id,
      shiftNo: 2,
      centreCode: 'SGP-021',
      status: 'absent',
      occurredAt: '2027-01-17T14:00:00.000Z',
    });
    await addSheet({ sheetId: 'ATT-S2', applicantId: a.id, shiftNo: 2, responses: responsesWithCorrect(key, 90) });
    const result = await processSheet('ATT-S2', 'tr_test');
    expect(result.status).toBe('absent');
    const sheet = await db.execute(sql`select status from sheets where sheet_id = 'ATT-S2'`);
    expect((sheet.rows[0] as { status: string }).status).toBe('absent');
    const scoreCount = await db.execute(sql`select count(*)::int as n from scores where sheet_id = 'ATT-S2'`);
    expect((scoreCount.rows[0] as { n: number }).n).toBe(0);
  });
});

describe('Scenario 17 — event schema evolution (upcasting alongside old producers)', () => {
  it('upcasts a v1 key.revised into the v2 shape while passing v2 through unchanged', () => {
    const base: Omit<EventEnvelope, 'payload' | 'version'> = {
      id: 'evt-1',
      type: 'key.revised',
      aggregateId: 'key-1',
      traceId: 'tr-1',
      occurredAt: '2027-01-19T10:00:00.000Z',
      producer: 'scoring',
    };
    const v1: EventEnvelope = {
      ...base,
      version: 1,
      payload: {
        shiftNo: 2,
        keyVersionId: 'key-1',
        changes: { '5': ['A', 'C'], '9': ['B'] },
        droppedQuestion: 12,
        reason: 'expert review',
      },
    };
    const upcasted = upcast(v1);
    expect(upcasted.version).toBe(2);
    expect(upcasted.payload).toMatchObject({
      shiftNo: 2,
      newKeyVersionId: 'key-1',
      changedQuestions: [
        { questionNo: 5, correct: ['A', 'C'] },
        { questionNo: 9, correct: ['B'] },
      ],
      droppedQuestion: 12,
      reason: 'expert review',
    });
    // The original envelope is not mutated for consumers still expecting v1 fields.
    expect(v1.payload.keyVersionId).toBe('key-1');

    const v2: EventEnvelope = {
      ...base,
      id: 'evt-2',
      version: 2,
      payload: {
        shiftNo: 2,
        newKeyVersionId: 'key-1',
        changedQuestions: [{ questionNo: 5, correct: ['A', 'C'] }],
        droppedQuestion: null,
        reason: 'expert review',
      },
    };
    expect(upcast(v2)).toBe(v2);

    // Other event types at any version are untouched.
    const other: EventEnvelope = { ...base, id: 'evt-3', type: 'result.published', version: 1, payload: { revisionNo: 1 } };
    expect(upcast(other)).toBe(other);
  });
});

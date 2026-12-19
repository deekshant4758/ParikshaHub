import { sql } from 'drizzle-orm';
import { db, pool } from '../platform/db.js';
import { setClock } from '../platform/clock.js';
import {
  applicants,
  answerKeyVersions,
  centres,
  centreShifts,
  departments,
  payments,
  sheets,
} from '../db/schema.js';
import { createAnswerKey, type KeyQuestion } from '../services/scoring.js';
import { ensureFeePayment, handleGatewayCallback } from '../services/payments.js';

const TABLES = [
  'result_entries',
  'result_revisions',
  'notifications',
  'department_deliveries',
  'admit_card_items',
  'admit_cards',
  'admit_card_batches',
  'scores',
  'score_history',
  'sheets',
  'ingestion_batches',
  'upload_chunks',
  'allocations',
  'allocation_runs',
  'objection_fees',
  'objections',
  'payments',
  'applicants',
  'centre_shifts',
  'centres',
  'answer_key_versions',
  'normalisation_versions',
  'departments',
  'attendance',
  'outbox',
  'processed_events',
  'audit_log',
  'simulator_config',
  'app_clock',
];

export async function resetDb() {
  await db.execute(sql.raw(`truncate table ${TABLES.join(', ')} restart identity cascade`));
  await setClock(null);
}

const DISTRICTS = ['Vijayawada', 'Guntur', 'Visakhapatnam', 'Kurnool', 'Tirupati', 'Nellore', 'Rajahmundry', 'Anantapur'] as const;
export { DISTRICTS };

let appCounter = 0;

export async function addApplicant(
  overrides: Partial<{
    applicationNo: string;
    name: string;
    district: (typeof DISTRICTS)[number];
    preferences: string[];
    postName: string;
    accessibleSeat: boolean;
    feeWaived: boolean;
    createdAt: Date;
    dob: string;
  }> = {},
) {
  appCounter++;
  const i = appCounter;
  const district = overrides.district ?? DISTRICTS[i % DISTRICTS.length]!;
  const [row] = await db
    .insert(applicants)
    .values({
      applicationNo: overrides.applicationNo ?? `T-APP-${String(i).padStart(5, '0')}`,
      name: overrides.name ?? `Test Candidate ${i}`,
      email: `candidate${i}@example.test`,
      mobile: `98765${String(10000 + i).slice(-5)}`,
      dob: overrides.dob ?? '1995-06-15',
      district,
      postName: overrides.postName ?? 'Junior Assistant',
      preferences: overrides.preferences ?? [district, DISTRICTS[(i + 3) % DISTRICTS.length]!, DISTRICTS[(i + 5) % DISTRICTS.length]!],
      accessibleSeat: overrides.accessibleSeat ?? false,
      scribeRequired: overrides.accessibleSeat ?? false,
      feeWaived: overrides.feeWaived ?? false,
      createdAt: overrides.createdAt ?? new Date(Date.now() - (100000 - i) * 1000),
    })
    .returning();
  return row!;
}

export async function payApplicant(applicant: { id: string; applicationNo: string; feeWaived?: boolean }) {
  const p = await ensureFeePayment(applicant.id, 'tr_test');
  if (p.status === 'created') {
    await handleGatewayCallback(
      {
        eventId: `evt_${applicant.applicationNo}`,
        gatewayPaymentId: `pay_${applicant.applicationNo}`,
        applicantId: applicant.id,
        status: 'success',
        amountPaise: p.amountPaise,
      },
      'tr_test',
    );
  }
  return p;
}

export async function addCentre(code: string, name: string, district: string, shifts: Array<{ shiftNo: number; capacity: number; accessibleCapacity: number }>) {
  const [centre] = await db.insert(centres).values({ code, name, district }).returning();
  for (const s of shifts) {
    await db.insert(centreShifts).values({
      centreId: centre!.id,
      shiftNo: s.shiftNo,
      examDate: '2027-01-17',
      capacity: s.capacity,
      accessibleCapacity: s.accessibleCapacity,
      status: 'active',
    });
  }
  return centre!;
}

export function makeKeyQuestions(shiftNo: number, count = 150): KeyQuestion[] {
  return Array.from({ length: count }, (_, idx) => {
    const q = idx + 1;
    return { q, correct: [['A', 'B', 'C', 'D'][(shiftNo + q) % 4]!] };
  });
}

export async function addKey(shiftNo: number, status: 'final' | 'provisional' = 'final', questions = makeKeyQuestions(shiftNo)) {
  const row = await createAnswerKey({ shiftNo, version: await nextKeyVersion(shiftNo), status, questions, createdBy: 'test' });
  return row!;
}

async function nextKeyVersion(shiftNo: number) {
  const rows = await db.select().from(answerKeyVersions).where(sql`${answerKeyVersions.shiftNo} = ${shiftNo}`);
  return rows.length + 1;
}

export async function addSheet(opts: {
  sheetId: string;
  applicantId: string;
  shiftNo: number;
  responses?: Record<string, string | null> | null;
  status?: string;
  machineReadable?: boolean;
}) {
  const [row] = await db
    .insert(sheets)
    .values({
      sheetId: opts.sheetId,
      applicantId: opts.applicantId,
      shiftNo: opts.shiftNo,
      status: opts.status ?? 'uploaded',
      machineReadable: opts.machineReadable ?? true,
      responses: opts.responses ?? null,
    })
    .returning();
  return row!;
}

/** Build responses scoring exactly `correct` correct answers, no wrong, rest blank. */
export function responsesWithCorrect(key: KeyQuestion[], correct: number): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  key.forEach((q, i) => {
    out[String(q.q)] = i < correct ? q.correct[0]! : null;
  });
  return out;
}

export async function addDepartment(code: string, name: string, postNames: string[], webhookUrl: string, secret = `secret-${code}`) {
  const [row] = await db.insert(departments).values({ code, name, postNames, webhookUrl, secret }).returning();
  return row!;
}

/** Poll until a condition is true, or fail after timeout. */
export async function waitFor<T>(fn: () => Promise<T | undefined | false | null>, timeoutMs = 12000, intervalMs = 100): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

export { db, pool, payments };

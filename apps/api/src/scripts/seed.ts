import { sql } from 'drizzle-orm';
import {
  allocations,
  applicants,
  centres,
  centreShifts,
  departments,
  payments,
  sheets,
} from '../db/schema.js';
import { db, pool } from '../platform/db.js';
import { setClock, getNow } from '../platform/clock.js';
import { logger } from '../platform/logger.js';
import { webhookBaseUrl } from '../services/departments.js';
import { createAnswerKey, processSheet } from '../services/scoring.js';
import { ensureFeePayment, handleGatewayCallback } from '../services/payments.js';
import { runAllocation } from '../services/allocation.js';
import { generateCardForApplicant } from '../services/admit-cards.js';
import { publishRevision, scheduleResultRevision } from '../services/results.js';
import { storage } from '../platform/storage.js';
import { env } from '../platform/env.js';

/** Tiny deterministic hash → 32-bit unsigned. */
function h(input: string): number {
  let x = 2166136261;
  for (let i = 0; i < input.length; i++) {
    x ^= input.charCodeAt(i);
    x = Math.imul(x, 16777619);
  }
  return x >>> 0;
}

const DISTRICTS = ['Vijayawada', 'Guntur', 'Visakhapatnam', 'Kurnool', 'Tirupati', 'Nellore', 'Rajahmundry', 'Anantapur'] as const;
const FIRST = ['Aarav', 'Ananya', 'Bhavya', 'Charan', 'Deepika', 'Eshaan', 'Farah', 'Gaurav', 'Harini', 'Ishaan', 'Jahnavi', 'Karthik', 'Lakshmi', 'Manish', 'Nandini', 'Omkar', 'Pranavi', 'Rahul', 'Sahiti', 'Tejaswi', 'Uday', 'Varun', 'Yamini', 'Zoya'];
const LAST = ['Reddy', 'Naidu', 'Rao', 'Sharma', 'Iyer', 'Khan', 'Patel', 'Verma', 'Das', 'Prasad', 'Murthy', 'Chowdary'];

const POSTS_BY_DEPT: Record<string, string[]> = {
  REV: ['Junior Assistant', 'Revenue Inspector'],
  HOME: ['Sub-Inspector (Civil)', 'Constable'],
  HLT: ['Staff Nurse', 'Pharmacist'],
  RD: ['Assistant Engineer', 'Village Secretary'],
};
const ALL_POSTS = Object.values(POSTS_BY_DEPT).flat();

export function answerForQuestion(shiftNo: number, q: number): string {
  return ['A', 'B', 'C', 'D'][h(`key:${shiftNo}:${q}`) % 4]!;
}

function buildKeyQuestions(shiftNo: number) {
  return Array.from({ length: 150 }, (_, idx) => {
    const q = idx + 1;
    return { q, correct: [answerForQuestion(shiftNo, q)] };
  });
}

function buildResponses(seed: number, shiftNo: number): Record<string, string | null> {
  const responses: Record<string, string | null> = {};
  for (let q = 1; q <= 150; q++) {
    const r = h(`resp:${seed}:${q}`) % 100;
    if (r < 18) responses[String(q)] = null;
    else if (r < 62) responses[String(q)] = answerForQuestion(shiftNo, q);
    else {
      const correct = answerForQuestion(shiftNo, q);
      const others = ['A', 'B', 'C', 'D'].filter((x) => x !== correct);
      responses[String(q)] = others[h(`wrong:${seed}:${q}`) % 3]!;
    }
  }
  return responses;
}

const CENTRE_SEED: Array<{
  code: string;
  name: string;
  district: (typeof DISTRICTS)[number];
  shifts: Array<{ shiftNo: number; capacity: number; accessibleCapacity: number; examDate: string }>;
}> = [
  { code: 'SGP-014', name: 'Sri Venkateswara Degree College', district: 'Vijayawada', shifts: [{ shiftNo: 1, capacity: 8, accessibleCapacity: 2, examDate: '2027-01-17' }, { shiftNo: 2, capacity: 7, accessibleCapacity: 2, examDate: '2027-01-17' }] },
  { code: 'SGP-021', name: 'Government Polytechnic College', district: 'Guntur', shifts: [{ shiftNo: 1, capacity: 7, accessibleCapacity: 2, examDate: '2027-01-17' }, { shiftNo: 2, capacity: 7, accessibleCapacity: 1, examDate: '2027-01-17' }] },
  { code: 'SGP-028', name: 'Andhra Loyola College', district: 'Visakhapatnam', shifts: [{ shiftNo: 1, capacity: 8, accessibleCapacity: 2, examDate: '2027-01-18' }, { shiftNo: 2, capacity: 7, accessibleCapacity: 2, examDate: '2027-01-18' }] },
  { code: 'SGP-033', name: 'Rayalaseema Degree College', district: 'Kurnool', shifts: [{ shiftNo: 1, capacity: 8, accessibleCapacity: 2, examDate: '2027-01-18' }] },
  { code: 'SGP-041', name: 'Sri Padmavathi Women\u2019s College', district: 'Tirupati', shifts: [{ shiftNo: 1, capacity: 8, accessibleCapacity: 2, examDate: '2027-01-19' }, { shiftNo: 2, capacity: 7, accessibleCapacity: 2, examDate: '2027-01-19' }] },
  { code: 'SGP-052', name: 'DNR Government Degree College', district: 'Rajahmundry', shifts: [{ shiftNo: 1, capacity: 8, accessibleCapacity: 2, examDate: '2027-01-19' }] },
];

export async function seedIfEmpty() {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(applicants);
  if (Number(n) > 0) {
    logger.info({ applicants: Number(n) }, 'seed skipped: applicants already present');
    return { seeded: false, applicants: Number(n) };
  }
  return seedDemo();
}

export async function seedDemo() {
  const trace = 'tr_seed';
  await setClock(null);
  const now = await getNow();
  await storage.ensureBucket();

  // 1. Departments
  const deptDefs: Array<{ code: string; name: string; postNames: string[] }> = [
    { code: 'REV', name: 'Revenue Department', postNames: POSTS_BY_DEPT.REV! },
    { code: 'HOME', name: 'Home Department', postNames: POSTS_BY_DEPT.HOME! },
    { code: 'HLT', name: 'Health & Family Welfare', postNames: POSTS_BY_DEPT.HLT! },
    { code: 'RD', name: 'Rural Development', postNames: POSTS_BY_DEPT.RD! },
  ];
  await db
    .insert(departments)
    .values(
      deptDefs.map((d) => ({
        code: d.code,
        name: d.name,
        postNames: d.postNames,
        webhookUrl: `${webhookBaseUrl()}/api/sim/departments/${d.code}/webhook`,
        secret: `local-demo-secret-${d.code}`,
      })),
    )
    .onConflictDoNothing();

  // 2. Centres + shifts
  for (const c of CENTRE_SEED) {
    const [centre] = await db
      .insert(centres)
      .values({ code: c.code, name: c.name, district: c.district })
      .onConflictDoNothing()
      .returning();
    const centreRow = centre ?? (await db.select().from(centres).where(sql`${centres.code} = ${c.code}`).limit(1))[0]!;
    await db
      .insert(centreShifts)
      .values(
        c.shifts.map((s) => ({
          centreId: centreRow.id,
          shiftNo: s.shiftNo,
          examDate: s.examDate,
          capacity: s.capacity,
          accessibleCapacity: s.accessibleCapacity,
          status: 'active',
        })),
      )
      .onConflictDoNothing();
  }

  // 3. Applicants
  const TOTAL = 72;
  const appRows = Array.from({ length: TOTAL }, (_, i) => {
    const name = `${FIRST[i % FIRST.length]} ${LAST[(i * 5 + Math.floor(i / FIRST.length)) % LAST.length]}`;
    const district = DISTRICTS[i % DISTRICTS.length]!;
    const prefs = [district, DISTRICTS[(i + 3) % DISTRICTS.length]!, DISTRICTS[(i + 5) % DISTRICTS.length]!];
    const postName = ALL_POSTS[i % ALL_POSTS.length]!;
    const dob = `${1994 + (i % 9)}-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 27) + 1).padStart(2, '0')}`;
    return {
      applicationNo: `AP-26-${100001 + i}`,
      name,
      email: `${name.toLowerCase().replace(/[^a-z]+/g, '.')}${i}@example.test`,
      mobile: `9${String(800000000 + i * 7919).slice(0, 9)}`,
      dob,
      district,
      postName,
      preferences: prefs,
      accessibleSeat: i % 17 === 0,
      scribeRequired: i % 17 === 0,
      feeWaived: i % 11 === 0,
      createdAt: new Date(now.getTime() - (TOTAL - i) * 60_000),
    };
  });
  const createdApplicants: Array<typeof applicants.$inferSelect> = [];
  for (const row of appRows) {
    const [created] = await db.insert(applicants).values(row).returning();
    createdApplicants.push(created!);
  }

  // 4. Payments: waive or pay all demo applicants.
  for (let i = 0; i < createdApplicants.length; i++) {
    const a = createdApplicants[i]!;
    const payment = await ensureFeePayment(a.id, trace);
    if (payment.status === 'created') {
      await handleGatewayCallback(
        {
          eventId: `seed_gw_evt_${a.applicationNo}`,
          gatewayPaymentId: `seed_pay_${a.applicationNo}`,
          applicantId: a.id,
          status: 'success',
          amountPaise: payment.amountPaise,
        },
        trace,
      );
    }
  }

  // 5. Answer keys (all final) + scanned sheets + scoring
  for (const shiftNo of [1, 2, 3]) {
    await createAnswerKey({ shiftNo, version: 1, status: 'final', questions: buildKeyQuestions(shiftNo), createdBy: 'seed' });
  }
  for (let i = 0; i < createdApplicants.length; i++) {
    const a = createdApplicants[i]!;
    const shiftNo = (i % 3) + 1;
    const sheetId = `SEED-${String(i + 1).padStart(4, '0')}`;
    await db
      .insert(sheets)
      .values({
        sheetId,
        applicantId: a.id,
        shiftNo,
        batchId: `seed-batch-${shiftNo}`,
        hubId: `HUB-0${shiftNo}`,
        status: 'uploaded',
        machineReadable: true,
        responses: buildResponses(i, shiftNo),
      })
      .onConflictDoNothing({ target: sheets.sheetId });
    await processSheet(sheetId, trace, 'seed_initial_score');
  }

  // 6. Normalise + allocate + admit cards
  const { normaliseScores } = await import('../services/scoring.js');
  await normaliseScores('seed normalisation', trace);
  const allocation = await runAllocation(trace, 'seed');

  const eligible = await db
    .select({ applicantId: allocations.applicantId })
    .from(allocations)
    .innerJoin(payments, sql`${payments.applicantId} = ${allocations.applicantId}`)
    .where(sql`${payments.status} in ('paid', 'waived')`);
  let cards = 0;
  for (const e of eligible) {
    await generateCardForApplicant(e.applicantId, { reason: 'seed_initial_release', traceId: trace });
    cards++;
  }

  // 7. Schedule + publish the first result revision.
  const announcedAt = new Date(Date.now() - 5 * 60_000).toISOString();
  const rev = await scheduleResultRevision({ announcedAt, reason: 'Initial result publication (demo data)' }, 'seed', trace);
  const published = await publishRevision(rev.revisionNo, trace, 'seed');

  logger.info(
    { applicants: createdApplicants.length, allocation, cards, revision: rev.revisionNo, published: Boolean(published) },
    'demo data seeded',
  );
  return { seeded: true, applicants: createdApplicants.length, allocation, cards, revisionNo: rev.revisionNo };
}

const runDirectly = process.argv[1] && /seed\.(ts|js)$/.test(process.argv[1].replace(/\\/g, '/'));
if (runDirectly) {
  const force = process.env.FORCE_SEED === '1';
  if (force) {
    // Destructive reseed used only by developers.
    await db.execute(sql`truncate table result_entries, result_revisions, notifications, department_deliveries, admit_card_items, admit_cards, admit_card_batches, scores, score_history, sheets, ingestion_batches, upload_chunks, allocations, allocation_runs, objection_fees, objections, payments, applicants, centre_shifts, centres, answer_key_versions, normalisation_versions, departments, outbox, processed_events, audit_log, simulator_config, app_clock restart identity cascade`);
  }
  seedIfEmpty()
    .then(async (r) => {
      logger.info(r, 'seed finished');
      await pool.end();
      void env;
    })
    .catch(async (err) => {
      logger.error({ err: err?.message, stack: err?.stack }, 'seed failed');
      await pool.end();
      process.exit(1);
    });
}

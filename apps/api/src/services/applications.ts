import { randomInt } from 'node:crypto';
import { and, asc, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  admitCards,
  allocations,
  applicants,
  auditLog,
  centreShifts,
  centres,
  payments,
} from '../db/schema.js';
import { db } from '../platform/db.js';
import { emitEvent } from '../platform/events.js';

const districts = [
  'Vijayawada',
  'Guntur',
  'Visakhapatnam',
  'Kurnool',
  'Tirupati',
  'Nellore',
  'Rajahmundry',
  'Anantapur',
] as const;

export const createApplicantSchema = z.object({
  name: z.string().min(2).max(120),
  email: z.string().email(),
  mobile: z.string().min(10).max(15),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  district: z.enum(districts),
  postName: z.string().min(2).max(120),
  preferences: z.array(z.enum(districts)).length(3),
  accessibleSeat: z.boolean().default(false),
  scribeRequired: z.boolean().default(false),
  feeWaived: z.boolean().default(false),
});

function statusOf(row: {
  paymentStatus: string | null;
  allocationId: string | null;
  activeCardVersion: number | null;
  photoVersion: number;
  cardPhotoVersion: number | null;
}) {
  if (!row.paymentStatus || row.paymentStatus === 'created') return 'Action required';
  if (!row.allocationId) return 'Under review';
  if (row.activeCardVersion != null && row.cardPhotoVersion != null && row.cardPhotoVersion < row.photoVersion) return 'Action required';
  if (row.activeCardVersion != null) return 'Verified';
  return 'Under review';
}

export async function listCandidates(opts: { search?: string; status?: string; limit?: number; offset?: number }) {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);
  const where = [];
  if (opts.search?.trim()) {
    const q = `%${opts.search.trim()}%`;
    where.push(or(ilike(applicants.name, q), ilike(applicants.applicationNo, q), ilike(applicants.mobile, q), ilike(applicants.email, q)));
  }
  const rows = await db
    .select({
      id: applicants.id,
      applicationNo: applicants.applicationNo,
      name: applicants.name,
      email: applicants.email,
      mobile: applicants.mobile,
      postName: applicants.postName,
      district: applicants.district,
      dob: applicants.dob,
      createdAt: applicants.createdAt,
      accessibleSeat: applicants.accessibleSeat,
      photoVersion: applicants.photoVersion,
      paymentStatus: payments.status,
      allocationId: allocations.applicantId,
      centreCode: centres.code,
      centreName: centres.name,
      shiftNo: centreShifts.shiftNo,
      activeCardVersion: admitCards.version,
      cardPhotoVersion: admitCards.photoVersion,
    })
    .from(applicants)
    .leftJoin(payments, eq(payments.applicantId, applicants.id))
    .leftJoin(allocations, eq(allocations.applicantId, applicants.id))
    .leftJoin(centreShifts, eq(centreShifts.id, allocations.centreShiftId))
    .leftJoin(centres, eq(centres.id, centreShifts.centreId))
    .leftJoin(admitCards, and(eq(admitCards.applicantId, applicants.id), eq(admitCards.status, 'active')))
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(applicants.createdAt), asc(applicants.applicationNo))
    .limit(2000);
  const mapped = rows.map((r) => ({
    ...r,
    status: statusOf(r),
  }));
  const filtered = opts.status && opts.status !== 'All statuses' ? mapped.filter((r) => r.status === opts.status) : mapped;
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(applicants);
  return {
    total: Number(total),
    filteredTotal: filtered.length,
    limit,
    offset,
    records: filtered.slice(offset, offset + limit),
  };
}

export async function createApplicant(input: unknown) {
  const data = createApplicantSchema.parse(input);
  return db.transaction(async (tx) => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const applicationNo = `AP-26-${String(randomInt(100000, 999999))}`;
      const [created] = await tx
        .insert(applicants)
        .values({
          applicationNo,
          name: data.name,
          email: data.email,
          mobile: data.mobile,
          dob: data.dob,
          district: data.district,
          postName: data.postName,
          preferences: data.preferences,
          accessibleSeat: data.accessibleSeat,
          scribeRequired: data.scribeRequired,
          feeWaived: data.feeWaived,
          createdAt: new Date(),
        })
        .onConflictDoNothing({ target: applicants.applicationNo })
        .returning();
      if (created) {
        await tx.insert(auditLog).values({
          actor: 'admin',
          action: 'applicant.created',
          entity: 'applicant',
          entityId: created.id,
          detail: { applicationNo, postName: data.postName, district: data.district },
        });
        return created;
      }
    }
    throw Object.assign(new Error('Could not allocate a unique application number'), { status: 500 });
  });
}

export async function updateApplicantPhoto(applicantId: string, traceId: string) {
  return db.transaction(async (tx) => {
    const [updated] = await tx
      .update(applicants)
      .set({ photoVersion: sql`${applicants.photoVersion} + 1`, photoKey: `photos/${applicantId}/v${Date.now()}.jpg` })
      .where(eq(applicants.id, applicantId))
      .returning();
    if (!updated) throw Object.assign(new Error('Applicant not found'), { status: 404 });
    await emitEvent(tx, {
      type: 'applicant.photo_updated',
      aggregateId: applicantId,
      payload: { applicantId, photoVersion: updated.photoVersion },
      traceId,
      dedupeKey: `applicant.photo_updated:${applicantId}:v${updated.photoVersion}`,
    });
    await tx.insert(auditLog).values({
      actor: 'candidate',
      action: 'applicant.photo_updated',
      entity: 'applicant',
      entityId: applicantId,
      detail: { photoVersion: updated.photoVersion },
      traceId,
    });
    return { applicantId, photoVersion: updated.photoVersion };
  });
}

export async function getApplicantProfile(applicantId: string) {
  const [row] = await db
    .select({
      applicant: applicants,
      paymentStatus: payments.status,
      paymentAmountPaise: payments.amountPaise,
      waived: payments.waived,
      refundStatus: payments.refundStatus,
      centreCode: centres.code,
      centreName: centres.name,
      centreDistrict: centres.district,
      shiftNo: centreShifts.shiftNo,
      examDate: centreShifts.examDate,
      seatType: allocations.seatType,
      cardVersion: admitCards.version,
      cardPhotoVersion: admitCards.photoVersion,
      cardIssuedAt: admitCards.issuedAt,
    })
    .from(applicants)
    .leftJoin(payments, eq(payments.applicantId, applicants.id))
    .leftJoin(allocations, eq(allocations.applicantId, applicants.id))
    .leftJoin(centreShifts, eq(centreShifts.id, allocations.centreShiftId))
    .leftJoin(centres, eq(centres.id, centreShifts.centreId))
    .leftJoin(admitCards, and(eq(admitCards.applicantId, applicants.id), eq(admitCards.status, 'active')))
    .where(eq(applicants.id, applicantId))
    .limit(1);
  if (!row) return null;
  return {
    ...row,
    status: statusOf({
      paymentStatus: row.paymentStatus,
      allocationId: row.centreCode,
      activeCardVersion: row.cardVersion,
      photoVersion: row.applicant.photoVersion,
      cardPhotoVersion: row.cardPhotoVersion,
    }),
  };
}

export async function overviewStats() {
  const [app] = await db.select({ total: sql<number>`count(*)::int` }).from(applicants);
  const [pay] = await db
    .select({
      paid: sql<number>`count(*) filter (where ${payments.status} in ('paid','waived'))::int`,
      pending: sql<number>`count(*) filter (where ${payments.status} = 'created')::int`,
    })
    .from(payments);
  const [alloc] = await db.select({ total: sql<number>`count(*)::int` }).from(allocations);
  const [cards] = await db
    .select({
      active: sql<number>`count(*) filter (where ${admitCards.status} = 'active')::int`,
      invalid: sql<number>`count(*) filter (where ${admitCards.status} = 'invalid')::int`,
    })
    .from(admitCards);
  return {
    applications: Number(app?.total ?? 0),
    feesConfirmed: Number(pay?.paid ?? 0),
    feesPending: Number(pay?.pending ?? 0),
    allocated: Number(alloc?.total ?? 0),
    cardsActive: Number(cards?.active ?? 0),
    cardsInvalid: Number(cards?.invalid ?? 0),
  };
}

export const DISTRICTS = districts;

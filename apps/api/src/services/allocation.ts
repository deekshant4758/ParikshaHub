import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { allocations, allocationRuns, applicants, auditLog, centreShifts, centres } from '../db/schema.js';
import { getNow } from '../platform/clock.js';
import { db, type Tx } from '../platform/db.js';
import { emitEvent } from '../platform/events.js';

const ALLOCATION_LOCK = 'parikshahub.allocation';

export interface AllocationSummary {
  runNo: string;
  inputHash: string;
  eligible: number;
  allocated: number;
  unallocated: number;
  accessibleCandidates: number;
  accessibleAllocated: number;
  byPreference: { 1: number; 2: number; 3: number; fallback: number };
  overCapacity: number;
  reused?: boolean;
}

type ShiftState = {
  id: string;
  code: string;
  name: string;
  district: string;
  shiftNo: number;
  examDate: string;
  capacity: number;
  accessibleCapacity: number;
  accUsed: number;
  genUsed: number;
};

type AppRow = typeof applicants.$inferSelect;

function initShifts(rows: Array<Omit<ShiftState, 'accUsed' | 'genUsed'>>): ShiftState[] {
  return rows
    .map((r) => ({ ...r, accUsed: 0, genUsed: 0 }))
    .sort((a, b) => a.code.localeCompare(b.code) || a.shiftNo - b.shiftNo || a.id.localeCompare(b.id));
}

function accessibleLeft(s: ShiftState) {
  return s.accessibleCapacity - s.accUsed;
}
function generalLeft(s: ShiftState) {
  return s.capacity - s.accessibleCapacity - s.genUsed;
}

function pickSeat(
  shifts: ShiftState[],
  districts: string[] | null,
  needAccessible: boolean,
): { shift: ShiftState; seatType: 'general' | 'accessible' } | null {
  const candidates = shifts.filter(
    (s) => (!districts || districts.includes(s.district)) && s.accUsed + s.genUsed < s.capacity,
  );
  if (needAccessible) {
    const acc = candidates.find((s) => accessibleLeft(s) > 0);
    if (acc) return { shift: acc, seatType: 'accessible' };
    // Accessibility need is a hard constraint: fall through to an unreserved
    // general seat only when no reserved seat exists in the chosen district(s).
  }
  const gen = candidates.find((s) => generalLeft(s) > 0);
  if (gen) return { shift: gen, seatType: 'general' };
  return null;
}

function takeSeat(seat: { shift: ShiftState; seatType: 'general' | 'accessible' }) {
  if (seat.seatType === 'accessible') seat.shift.accUsed += 1;
  else seat.shift.genUsed += 1;
}

function inputHash(apps: AppRow[], shifts: Array<Omit<ShiftState, 'accUsed' | 'genUsed'>>) {
  const payload = {
    v: 1,
    applicants: apps.map((a) => ({
      id: a.id,
      at: a.createdAt.toISOString(),
      prefs: a.preferences,
      accessible: a.accessibleSeat,
    })),
    shifts: shifts.map((s) => ({
      id: s.id,
      code: s.code,
      district: s.district,
      shiftNo: s.shiftNo,
      cap: s.capacity,
      acc: s.accessibleCapacity,
    })),
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

async function loadApplicants(tx: Tx) {
  return tx.select().from(applicants).orderBy(asc(applicants.createdAt), asc(applicants.id));
}

async function loadActiveShifts(tx: Tx) {
  const rows = await tx
    .select({
      id: centreShifts.id,
      code: centres.code,
      name: centres.name,
      district: centres.district,
      shiftNo: centreShifts.shiftNo,
      examDate: centreShifts.examDate,
      capacity: centreShifts.capacity,
      accessibleCapacity: centreShifts.accessibleCapacity,
    })
    .from(centreShifts)
    .innerJoin(centres, eq(centres.id, centreShifts.centreId))
    .where(eq(centreShifts.status, 'active'));
  return rows;
}

async function loadUsage(tx: Tx) {
  const rows = await tx
    .select({
      centreShiftId: allocations.centreShiftId,
      seatType: allocations.seatType,
      count: sql<number>`count(*)::int`,
    })
    .from(allocations)
    .groupBy(allocations.centreShiftId, allocations.seatType);
  return rows;
}

function summaryFromDb(
  run: { runNo: string; inputHash: string; summary: Record<string, unknown> },
  reused: boolean,
): AllocationSummary {
  return { ...(run.summary as unknown as AllocationSummary), runNo: run.runNo, inputHash: run.inputHash, reused };
}

/**
 * Deterministic allocation.
 *
 * Rules, in order:
 *  1. Each applicant gets at most one seat (allocations.applicant_id is the PK).
 *  2. A cancelled centre is never used.
 *  3. Applicants are processed by preference round (1st, 2nd, 3rd district),
 *     and within a round by application time, then applicant id as a tiebreak.
 *  4. Accessible seats are reserved: general candidates can never consume them.
 *     An accessibility need is met first from reserved seats.
 *  5. After preference rounds, leftover candidates fall back to any district
 *     that still has a legal seat, accessible candidates first.
 *
 * The same applicants + shifts always produce the same assignments. A rerun
 * with the same input hash returns the stored run without touching a seat.
 */
export async function runAllocation(traceId: string, actor = 'system') {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${ALLOCATION_LOCK}))`);
    const apps = await loadApplicants(tx);
    const shiftRows = await loadActiveShifts(tx);
    const hash = inputHash(apps, shiftRows);

    const [previous] = await tx
      .select()
      .from(allocationRuns)
      .where(eq(allocationRuns.inputHash, hash))
      .orderBy(desc(allocationRuns.createdAt))
      .limit(1);
    if (previous) {
      return summaryFromDb(previous, true);
    }

    const states = initShifts(shiftRows);
    const stateById = new Map(states.map((s) => [s.id, s]));

    const existing = await tx.select().from(allocations);
    const allocatedIds = new Set(existing.map((a) => a.applicantId));
    for (const row of existing) {
      const s = stateById.get(row.centreShiftId);
      if (!s) continue; // allocation on a cancelled shift is handled by reassignment
      if (row.seatType === 'accessible') s.accUsed += 1;
      else s.genUsed += 1;
    }

    const pending = apps.filter((a) => !allocatedIds.has(a.id));
    const pendingById = new Map(pending.map((a) => [a.id, a]));
    const byTime = [...pending].sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
    );
    const placements: Array<{ applicantId: string; shiftId: string; seatType: 'general' | 'accessible'; pref: number }> = [];
    const placed = new Set<string>();

    const place = (app: AppRow, districts: string[] | null): boolean => {
      if (placed.has(app.id)) return true;
      const seat = pickSeat(states, districts, app.accessibleSeat);
      if (!seat) return false;
      takeSeat(seat);
      placed.add(app.id);
      placements.push({ applicantId: app.id, shiftId: seat.shift.id, seatType: seat.seatType, pref: 0 });
      return true;
    };

    // Preference rounds, oldest application first within each round.
    for (let pref = 0; pref < 3; pref++) {
      for (const app of byTime) {
        if (placed.has(app.id)) continue;
        const district = app.preferences[pref];
        if (!district) continue;
        const before = placements.length;
        if (place(app, [district])) placements[before].pref = pref + 1;
      }
    }

    // Fallback: accessible needs first, then everyone else, preferring preferred districts then any.
    const allDistricts = [...new Set(states.map((s) => s.district))].sort();
    for (const app of byTime) {
      if (placed.has(app.id) || !app.accessibleSeat) continue;
      for (const d of app.preferences.filter(Boolean)) {
        if (place(app, [d])) break;
      }
      if (!placed.has(app.id)) place(app, allDistricts);
      const p = placements.find((x) => x.applicantId === app.id);
      if (p) p.pref = 0;
    }
    for (const app of byTime) {
      if (placed.has(app.id)) continue;
      for (const d of app.preferences.filter(Boolean)) {
        if (place(app, [d])) break;
      }
      if (!placed.has(app.id)) place(app, allDistricts);
      const p = placements.find((x) => x.applicantId === app.id);
      if (p) p.pref = 0;
    }

    const now = await getNow(tx);
    const ymd = now.toISOString().slice(0, 10).replace(/-/g, '');
    const [{ count }] = await tx.select({ count: sql<number>`count(*)::int` }).from(allocationRuns);
    const runNo = `AL-${ymd}-${String(Number(count) + 1).padStart(2, '0')}`;
    const [run] = await tx
      .insert(allocationRuns)
      .values({ runNo, inputHash: hash, status: 'completed', completedAt: now })
      .returning();

    for (let i = 0; i < placements.length; i += 1000) {
      const chunk = placements.slice(i, i + 1000);
      await tx
        .insert(allocations)
        .values(
          chunk.map((p) => ({
            applicantId: p.applicantId,
            runId: run.id,
            centreShiftId: p.shiftId,
            seatType: p.seatType,
            createdAt: now,
            updatedAt: now,
          })),
        )
        .onConflictDoNothing({ target: allocations.applicantId });
    }

    // Preference breakdown is a property of the resulting assignment set, not
    // only of the placements made in this invocation: a rerun after new
    // applications arrive keeps already-allocated candidates in the totals.
    const finalRows = await tx
      .select({
        applicantId: allocations.applicantId,
        district: centres.district,
        accessible: applicants.accessibleSeat,
        preferences: applicants.preferences,
      })
      .from(allocations)
      .innerJoin(applicants, eq(applicants.id, allocations.applicantId))
      .innerJoin(centreShifts, eq(centreShifts.id, allocations.centreShiftId))
      .innerJoin(centres, eq(centres.id, centreShifts.centreId));
    const byPreference = { 1: 0, 2: 0, 3: 0, fallback: 0 };
    for (const r of finalRows) {
      const idx = (r.preferences ?? []).indexOf(r.district);
      if (idx === 0) byPreference[1]++;
      else if (idx === 1) byPreference[2]++;
      else if (idx === 2) byPreference[3]++;
      else byPreference.fallback++;
    }
    const overCapacity = states.filter((s) => s.accUsed + s.genUsed > s.capacity).length;
    if (overCapacity > 0) throw new Error('Allocation invariant violated: centre over capacity');

    const allocatedTotal = finalRows.length;
    const summary: AllocationSummary = {
      runNo,
      inputHash: hash,
      eligible: apps.length,
      allocated: allocatedTotal,
      unallocated: apps.length - allocatedTotal,
      accessibleCandidates: apps.filter((a) => a.accessibleSeat).length,
      accessibleAllocated: finalRows.filter((r) => r.accessible).length,
      byPreference,
      overCapacity,
    };
    const summaryRecord = summary as unknown as Record<string, unknown>;
    await tx.update(allocationRuns).set({ summary: summaryRecord }).where(eq(allocationRuns.id, run.id));
    await emitEvent(tx, {
      type: 'allocation.completed',
      aggregateId: run.id,
      payload: { runId: run.id, ...summaryRecord },
      traceId,
      dedupeKey: `allocation.completed:${run.id}`,
    });
    await tx.insert(auditLog).values({
      actor,
      action: 'allocation.run',
      entity: 'allocation_run',
      entityId: run.id,
      detail: summaryRecord,
      traceId,
    });
    return summary;
  });
}

/**
 * Cancel a centre shift and move only its candidates. No unaffected candidate
 * is touched. Every moved candidate emits one allocation.reassigned event in
 * the same transaction; the admit-card and notification consumers react to it.
 */
export async function cancelCentreShift(code: string, traceId: string, actor: string) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${ALLOCATION_LOCK}))`);
    // A centre cancellation cancels every active shift at that centre.
    const shifts = await tx
      .select({
        id: centreShifts.id,
        code: centres.code,
        name: centres.name,
        district: centres.district,
        shiftNo: centreShifts.shiftNo,
        capacity: centreShifts.capacity,
        accessibleCapacity: centreShifts.accessibleCapacity,
        status: centreShifts.status,
      })
      .from(centreShifts)
      .innerJoin(centres, eq(centres.id, centreShifts.centreId))
      .where(and(eq(centres.code, code), eq(centreShifts.status, 'active')))
      .orderBy(asc(centreShifts.shiftNo));
    const shift = shifts[0];
    const shiftIds = shifts.map((s) => s.id);
    if (!shift) {
      const [already] = await tx
        .select({ id: centreShifts.id, status: centreShifts.status })
        .from(centreShifts)
        .innerJoin(centres, eq(centres.id, centreShifts.centreId))
        .where(eq(centres.code, code))
        .limit(1);
      if (already?.status === 'cancelled') return { cancelled: false, alreadyCancelled: true, affected: 0, reassigned: 0, unassigned: 0 };
      throw Object.assign(new Error(`Centre shift ${code} not found`), { status: 404 });
    }

    const now = await getNow(tx);
    await tx.update(centreShifts).set({ status: 'cancelled', updatedAt: now }).where(inArray(centreShifts.id, shiftIds));

    const affected = await tx
      .select({
        applicantId: allocations.applicantId,
        oldSeatType: allocations.seatType,
        oldShiftId: allocations.centreShiftId,
        oldShiftNo: centreShifts.shiftNo,
        accessibleSeat: applicants.accessibleSeat,
        name: applicants.name,
        createdAt: applicants.createdAt,
        preferences: applicants.preferences,
      })
      .from(allocations)
      .innerJoin(applicants, eq(applicants.id, allocations.applicantId))
      .innerJoin(centreShifts, eq(centreShifts.id, allocations.centreShiftId))
      .where(inArray(allocations.centreShiftId, shiftIds))
      .orderBy(asc(applicants.createdAt), asc(allocations.applicantId));

    const shiftRows = (await loadActiveShifts(tx)).filter((s) => !shiftIds.includes(s.id));
    const states = initShifts(shiftRows);
    const stateById = new Map(states.map((s) => [s.id, s]));
    const usage = await loadUsage(tx);
    for (const row of usage) {
      const s = stateById.get(row.centreShiftId);
      if (!s) continue;
      if (row.seatType === 'accessible') s.accUsed += row.count;
      else s.genUsed += row.count;
    }

    let reassigned = 0;
    let unassigned = 0;
    const allDistricts = [...new Set(states.map((s) => s.district))].sort();
    for (const app of affected) {
      const needAccessible = app.accessibleSeat || app.oldSeatType === 'accessible';
      let seat = pickSeat(states, [shift.district], needAccessible);
      if (!seat) {
        for (const d of app.preferences ?? []) {
          seat = pickSeat(states, [d], needAccessible);
          if (seat) break;
        }
      }
      if (!seat) seat = pickSeat(states, allDistricts, needAccessible);

      if (!seat) {
        await tx.delete(allocations).where(eq(allocations.applicantId, app.applicantId));
        unassigned++;
        await emitEvent(tx, {
          type: 'allocation.unassigned',
          aggregateId: app.applicantId,
          payload: { applicantId: app.applicantId, fromCentreCode: shift.code, fromShiftNo: app.oldShiftNo, reason: 'centre_cancelled' },
          traceId,
          dedupeKey: `allocation.unassigned:${app.applicantId}:${app.oldShiftId}`,
        });
        continue;
      }
      takeSeat(seat);
      await tx
        .update(allocations)
        .set({ centreShiftId: seat.shift.id, seatType: seat.seatType, updatedAt: now })
        .where(and(eq(allocations.applicantId, app.applicantId), eq(allocations.centreShiftId, app.oldShiftId)));
      reassigned++;
      await emitEvent(tx, {
        type: 'allocation.reassigned',
        aggregateId: app.applicantId,
        payload: {
          applicantId: app.applicantId,
          fromCentreCode: shift.code,
          fromShiftNo: app.oldShiftNo,
          toCentreCode: seat.shift.code,
          toCentreName: seat.shift.name,
          toShiftNo: seat.shift.shiftNo,
          toDistrict: seat.shift.district,
          fromDistrict: shift.district,
          seatType: seat.seatType,
          reassignedAt: now.toISOString(),
        },
        traceId,
        dedupeKey: `allocation.reassigned:${app.applicantId}:${app.oldShiftId}`,
      });
    }

    await tx.insert(auditLog).values({
      actor,
      action: 'centre_shift.cancel',
      entity: 'centre_shift',
      entityId: shift.id,
      detail: { code: shift.code, affected: affected.length, reassigned, unassigned, shiftsCancelled: shiftIds.length },
      traceId,
    });
    return { cancelled: true, alreadyCancelled: false, affected: affected.length, reassigned, unassigned };
  });
}

/** Change the approved seat count for an active shift, never below current usage. */
export async function updateShiftCapacity(
  shiftId: string,
  input: { capacity: number; accessibleCapacity: number },
  traceId: string,
  actor = 'system',
) {
  const capacity = Number(input.capacity);
  const accessibleCapacity = Number(input.accessibleCapacity);
  if (!Number.isInteger(capacity) || capacity < 1) {
    throw Object.assign(new Error('Total seats must be a whole number of at least 1'), { status: 400 });
  }
  if (!Number.isInteger(accessibleCapacity) || accessibleCapacity < 0) {
    throw Object.assign(new Error('Accessible seats must be a whole number, zero or more'), { status: 400 });
  }
  if (accessibleCapacity > capacity) {
    throw Object.assign(new Error('Accessible seats cannot exceed total seats'), { status: 400 });
  }

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${ALLOCATION_LOCK}))`);
    const [shift] = await tx
      .select({
        id: centreShifts.id,
        code: centres.code,
        name: centres.name,
        shiftNo: centreShifts.shiftNo,
        capacity: centreShifts.capacity,
        accessibleCapacity: centreShifts.accessibleCapacity,
        status: centreShifts.status,
      })
      .from(centreShifts)
      .innerJoin(centres, eq(centres.id, centreShifts.centreId))
      .where(eq(centreShifts.id, shiftId))
      .limit(1);
    if (!shift) throw Object.assign(new Error('Centre shift not found'), { status: 404 });
    if (shift.status !== 'active') {
      throw Object.assign(new Error('Seats can only be changed for an active shift'), { status: 409 });
    }

    const [usage] = await tx
      .select({
        assigned: sql<number>`count(*)::int`,
        accessibleAssigned: sql<number>`count(*) filter (where ${allocations.seatType} = 'accessible')::int`,
      })
      .from(allocations)
      .where(eq(allocations.centreShiftId, shiftId));
    const assigned = Number(usage?.assigned ?? 0);
    const accessibleAssigned = Number(usage?.accessibleAssigned ?? 0);
    if (capacity < assigned) {
      throw Object.assign(new Error(`Total seats cannot be less than the ${assigned} seats already filled`), { status: 409 });
    }
    if (accessibleCapacity < accessibleAssigned) {
      throw Object.assign(new Error(`Accessible seats cannot be less than the ${accessibleAssigned} already filled`), { status: 409 });
    }
    if (capacity - accessibleCapacity < assigned - accessibleAssigned) {
      throw Object.assign(new Error('General seats cannot be less than the seats already filled'), { status: 409 });
    }

    const now = await getNow(tx);
    await tx
      .update(centreShifts)
      .set({ capacity, accessibleCapacity, updatedAt: now })
      .where(eq(centreShifts.id, shiftId));
    await tx.insert(auditLog).values({
      actor,
      action: 'centre_shift.capacity_update',
      entity: 'centre_shift',
      entityId: shiftId,
      detail: {
        code: shift.code,
        shiftNo: shift.shiftNo,
        from: { capacity: shift.capacity, accessibleCapacity: shift.accessibleCapacity },
        to: { capacity, accessibleCapacity },
        assigned,
        accessibleAssigned,
      },
      traceId,
    });
    return {
      id: shiftId,
      code: shift.code,
      name: shift.name,
      shiftNo: shift.shiftNo,
      capacity,
      accessibleCapacity,
      assigned,
      accessibleAssigned,
    };
  });
}

export async function allocationOverview() {
  const shiftRows = await db
    .select({
      id: centreShifts.id,
      code: centres.code,
      name: centres.name,
      district: centres.district,
      shiftNo: centreShifts.shiftNo,
      examDate: centreShifts.examDate,
      capacity: centreShifts.capacity,
      accessibleCapacity: centreShifts.accessibleCapacity,
      status: centreShifts.status,
      assigned: sql<number>`coalesce(count(${allocations.applicantId}), 0)::int`,
      accessibleAssigned: sql<number>`coalesce(count(${allocations.applicantId}) filter (where ${allocations.seatType} = 'accessible'), 0)::int`,
    })
    .from(centreShifts)
    .innerJoin(centres, eq(centres.id, centreShifts.centreId))
    .leftJoin(allocations, eq(allocations.centreShiftId, centreShifts.id))
    .groupBy(centreShifts.id, centres.id)
    .orderBy(asc(centres.code), asc(centreShifts.shiftNo));

  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(applicants);
  const [{ allocated }] = await db.select({ allocated: sql<number>`count(*)::int` }).from(allocations);
  const centresList = shiftRows.map((s) => ({
    ...s,
    available: s.status === 'active' ? Math.max(0, s.capacity - s.assigned) : 0,
  }));
  return {
    eligible: total,
    allocated,
    unallocated: total - allocated,
    capacity: centresList.filter((s) => s.status === 'active').reduce((n, s) => n + s.capacity, 0),
    centres: centresList,
  };
}

export async function latestRun() {
  const [run] = await db.select().from(allocationRuns).orderBy(desc(allocationRuns.createdAt)).limit(1);
  return run ?? null;
}

export type { ShiftState };

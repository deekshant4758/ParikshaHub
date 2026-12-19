import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { db, pool } from '../platform/db.js';
import { closeQueues } from '../platform/queues.js';
import { allocations } from '../db/schema.js';
import { allocationOverview, cancelCentreShift, runAllocation, updateShiftCapacity } from '../services/allocation.js';
import { addApplicant, addCentre, payApplicant, resetDb, DISTRICTS } from '../test/helpers.js';

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createKeyedRng(seed: number) {
  const rand = mulberry32(seed);
  const next = () => rand();
  return { next };
}

async function snapshot() {
  const rows = await db.execute(sql`
    select a.applicant_id, cs.id as shift_id, c.code as centre_code, cs.shift_no, a.seat_type
    from allocations a
    join centre_shifts cs on cs.id = a.centre_shift_id
    join centres c on c.id = cs.centre_id
  `);
  return new Map(
    (rows.rows as Array<{ applicant_id: string; shift_id: string; centre_code: string; shift_no: number; seat_type: string }>).map((r) => [
      r.applicant_id,
      `${r.shift_id}:${r.seat_type}`,
    ]),
  );
}

async function assertInvariants() {
  const usage = await db.execute(sql`
    select cs.id, cs.capacity, cs.accessible_capacity,
           count(a.applicant_id) filter (where a.seat_type = 'accessible')::int as acc,
           count(a.applicant_id) filter (where a.seat_type = 'general')::int as gen
    from centre_shifts cs
    left join allocations a on a.centre_shift_id = cs.id
    group by cs.id
  `);
  for (const row of usage.rows as Array<{ id: string; capacity: number; accessible_capacity: number; acc: number; gen: number }>) {
    expect(row.acc).toBeLessThanOrEqual(row.accessible_capacity);
    expect(row.acc + row.gen).toBeLessThanOrEqual(row.capacity);
    expect(row.gen).toBeLessThanOrEqual(row.capacity - row.accessible_capacity);
  }
  const dup = await db.execute(sql`
    select count(*)::int as n from (
      select applicant_id from allocations group by applicant_id having count(*) > 1
    ) x
  `);
  expect((dup.rows[0] as { n: number }).n).toBe(0);
  // General candidates must never take a reserved accessible seat.
  const bad = await db.execute(sql`
    select count(*)::int as n
    from allocations a join applicants ap on ap.id = a.applicant_id
    where a.seat_type = 'accessible' and ap.accessible_seat = false
  `);
  expect((bad.rows[0] as { n: number }).n).toBe(0);
}

afterAll(async () => {
  await closeQueues();
  await pool.end();
});

beforeEach(async () => {
  await resetDb();
});

describe('Scenario 1 — deterministic seat allocation', () => {
  it('allocates by preference rounds and application time, is stable on rerun, and survives random sequences', async () => {
    for (let seed = 1; seed <= 6; seed++) {
      await resetDb();
      const rng = createKeyedRng(seed * 7919);
      await addCentre('SGP-A', 'Alpha College', 'Vijayawada', [
        { shiftNo: 1, capacity: 6, accessibleCapacity: 2 },
        { shiftNo: 2, capacity: 5, accessibleCapacity: 1 },
      ]);
      await addCentre('SGP-B', 'Beta College', 'Guntur', [{ shiftNo: 1, capacity: 6, accessibleCapacity: 2 }]);
      await addCentre('SGP-C', 'Gamma College', 'Visakhapatnam', [
        { shiftNo: 1, capacity: 5, accessibleCapacity: 2 },
        { shiftNo: 2, capacity: 4, accessibleCapacity: 1 },
      ]);
      await addCentre('SGP-D', 'Delta College', 'Kurnool', [{ shiftNo: 1, capacity: 5, accessibleCapacity: 1 }]);
      await addCentre('SGP-X', 'Cancelled College', 'Nellore', [{ shiftNo: 1, capacity: 50, accessibleCapacity: 5 }]);
      // Cancel SGP-X before allocation: it must never receive a candidate.
      await db.execute(sql`update centre_shifts set status = 'cancelled' where centre_id = (select id from centres where code = 'SGP-X')`);

      const count = 20 + Math.floor(rng.next() * 25);
      const base = Date.now() - 10_000_000;
      for (let i = 0; i < count; i++) {
        const d = [0, 1, 2, 3, 5].map(() => DISTRICTS[Math.floor(rng.next() * 5)]!);
        const app = await addApplicant({
          preferences: d,
          accessibleSeat: rng.next() < 0.22,
          createdAt: new Date(base + Math.floor(rng.next() * 50_000) * 1000),
        });
        await payApplicant(app);
      }

      const first = await runAllocation('tr_test_alloc');
      expect(first.overCapacity).toBe(0);
      expect(first.allocated).toBeLessThanOrEqual(first.eligible);
      await assertInvariants();

      const cancelled = await db.execute(sql`
        select count(*)::int as n from allocations a
        join centre_shifts cs on cs.id = a.centre_shift_id
        join centres c on c.id = cs.centre_id
        where c.code = 'SGP-X'
      `);
      expect((cancelled.rows[0] as { n: number }).n).toBe(0);

      const map1 = await snapshot();
      expect(map1.size).toBe(first.allocated);

      // Same input → stored run reused, nothing moves.
      const second = await runAllocation('tr_test_alloc');
      expect(second.reused).toBe(true);
      expect(second.inputHash).toBe(first.inputHash);
      expect(await snapshot()).toEqual(map1);

      // Same input after wiping derived state → byte-for-byte same assignments.
      await db.delete(allocations);
      await db.execute(sql`delete from allocation_runs`);
      const third = await runAllocation('tr_test_alloc');
      expect(third.inputHash).toBe(first.inputHash);
      expect(third.allocated).toBe(first.allocated);
      expect(await snapshot()).toEqual(map1);
      await assertInvariants();
    }
  });

  it('prefers first choice for older applications before second choices', async () => {
    await addCentre('SGP-A', 'Alpha', 'Vijayawada', [{ shiftNo: 1, capacity: 1, accessibleCapacity: 0 }]);
    await addCentre('SGP-B', 'Beta', 'Guntur', [{ shiftNo: 1, capacity: 1, accessibleCapacity: 0 }]);
    const old = await addApplicant({ preferences: ['Vijayawada', 'Guntur', 'Kurnool'], createdAt: new Date(Date.now() - 50_000) });
    const young = await addApplicant({ preferences: ['Kurnool', 'Guntur', 'Vijayawada'], createdAt: new Date(Date.now() - 10_000) });
    const summary = await runAllocation('tr_test_alloc');
    expect(summary.byPreference[1]).toBe(1);
    expect(summary.byPreference[2]).toBe(1);
    const rows = await db.execute(sql`
      select a.applicant_id, c.code from allocations a
      join centre_shifts cs on cs.id = a.centre_shift_id join centres c on c.id = cs.centre_id
    `);
    const byApp = new Map((rows.rows as Array<{ applicant_id: string; code: string }>).map((r) => [r.applicant_id, r.code]));
    expect(byApp.get(old.id)).toBe('SGP-A');
    expect(byApp.get(young.id)).toBe('SGP-B');
  });

  it('cancels a centre shift, moves only affected candidates, and never uses it again', async () => {
    await addCentre('SGP-A', 'Alpha', 'Vijayawada', [{ shiftNo: 1, capacity: 3, accessibleCapacity: 1 }]);
    await addCentre('SGP-B', 'Beta', 'Guntur', [{ shiftNo: 1, capacity: 4, accessibleCapacity: 1 }]);
    await addCentre('SGP-C', 'Gamma', 'Kurnool', [{ shiftNo: 1, capacity: 3, accessibleCapacity: 1 }]);
    const apps = [];
    for (let i = 0; i < 7; i++) {
      const a = await addApplicant({
        preferences: i < 5 ? ['Vijayawada', 'Guntur', 'Kurnool'] : ['Kurnool', 'Vijayawada', 'Guntur'],
        accessibleSeat: i === 0,
        createdAt: new Date(Date.now() - (10_000 - i) * 1000),
      });
      await payApplicant(a);
      apps.push(a);
    }
    await runAllocation('tr_test_alloc');
    const before = await db.execute(sql`
      select a.applicant_id, c.code, a.seat_type from allocations a
      join centre_shifts cs on cs.id = a.centre_shift_id join centres c on c.id = cs.centre_id
    `);
    const beforeMap = new Map((before.rows as Array<{ applicant_id: string; code: string; seat_type: string }>).map((r) => [r.applicant_id, r]));
    const affectedIds = (before.rows as Array<{ applicant_id: string; code: string }>).filter((r) => r.code === 'SGP-A').map((r) => r.applicant_id);
    expect(affectedIds.length).toBe(3);

    const cancelled = await cancelCentreShift('SGP-A', 'tr_test_cancel', 'test-admin');
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.affected).toBe(3);
    // Two affected candidates fit in the remaining legal seats (general capacity
    // of SGP-B/SGP-C is exhausted); the third cannot use a reserved accessible
    // seat, so the system reports them as unassigned instead of overbooking.
    expect(cancelled.reassigned).toBe(2);
    expect(cancelled.unassigned).toBe(1);
    const after = await db.execute(sql`
      select a.applicant_id, c.code, a.seat_type from allocations a
      join centre_shifts cs on cs.id = a.centre_shift_id join centres c on c.id = cs.centre_id
    `);
    const afterRows = after.rows as Array<{ applicant_id: string; code: string; seat_type: string }>;
    expect(afterRows.length).toBe(6);
    const afterIds = new Set(afterRows.map((r) => r.applicant_id));
    for (const id of affectedIds) {
      const row = afterRows.find((r) => r.applicant_id === id);
      if (row) expect(row.code).not.toBe('SGP-A');
    }
    expect(affectedIds.filter((id) => !afterIds.has(id)).length).toBe(1);
    for (const row of afterRows) {
      const prev = beforeMap.get(row.applicant_id)!;
      if (affectedIds.includes(row.applicant_id)) continue;
      // Unaffected candidates are untouched: same centre and seat type.
      expect(row.code).toBe(prev.code);
      expect(row.seat_type).toBe(prev.seat_type);
    }
    const movedAudit = await db.execute(sql`select detail from audit_log where action = 'centre_shift.cancel' order by created_at desc limit 1`);
    expect((movedAudit.rows[0] as { detail: { reassigned: number; unassigned: number } }).detail).toMatchObject({ reassigned: 2, unassigned: 1 });
    const events = await db.execute(sql`select count(*)::int as n from outbox where event_type = 'allocation.reassigned'`);
    expect((events.rows[0] as { n: number }).n).toBe(cancelled.reassigned);
    await assertInvariants();

    // Cancelling again is a no-op.
    const again = await cancelCentreShift('SGP-A', 'tr_test_cancel', 'test-admin');
    expect(again.alreadyCancelled).toBe(true);

    // A fresh allocation never fills the cancelled shift.
    await db.delete(allocations);
    await db.execute(sql`delete from allocation_runs`);
    await runAllocation('tr_test_alloc');
    const overview = await allocationOverview();
    const sgpA = overview.centres.find((c) => c.code === 'SGP-A');
    expect(sgpA?.status).toBe('cancelled');
    expect(sgpA?.assigned).toBe(0);
    await assertInvariants();
  });

  it('adds seats to an active shift, guards against going below usage, and places waiting candidates on rerun', async () => {
    await addCentre('SGP-A', 'Alpha', 'Vijayawada', [{ shiftNo: 1, capacity: 1, accessibleCapacity: 0 }]);
    const first = await addApplicant({ preferences: ['Vijayawada', 'Vijayawada', 'Vijayawada'], createdAt: new Date(Date.now() - 20_000) });
    const second = await addApplicant({ preferences: ['Vijayawada', 'Vijayawada', 'Vijayawada'], createdAt: new Date(Date.now() - 10_000) });
    await payApplicant(first);
    await payApplicant(second);

    const run1 = await runAllocation('tr_test_alloc');
    expect(run1.allocated).toBe(1);
    expect(run1.unallocated).toBe(1);

    const shiftRows = await db.execute(sql`
      select cs.id from centre_shifts cs join centres c on c.id = cs.centre_id where c.code = 'SGP-A' and cs.shift_no = 1
    `);
    const shiftId = (shiftRows.rows[0] as { id: string }).id;

    // Cannot shrink below filled seats or make general seats negative.
    await expect(updateShiftCapacity(shiftId, { capacity: 0, accessibleCapacity: 0 }, 'tr_test_cap', 'test-admin')).rejects.toMatchObject({ status: 400 });
    await expect(updateShiftCapacity(shiftId, { capacity: 1, accessibleCapacity: 1 }, 'tr_test_cap', 'test-admin')).rejects.toMatchObject({ status: 409 });

    const updated = await updateShiftCapacity(shiftId, { capacity: 2, accessibleCapacity: 0 }, 'tr_test_cap', 'test-admin');
    expect(updated).toMatchObject({ code: 'SGP-A', shiftNo: 1, capacity: 2, accessibleCapacity: 0, assigned: 1 });

    const run2 = await runAllocation('tr_test_alloc');
    expect(run2.reused ?? false).toBe(false);
    expect(run2.inputHash).not.toBe(run1.inputHash);
    expect(run2.allocated).toBe(2);
    await assertInvariants();

    // Going back below the new usage is refused.
    await expect(updateShiftCapacity(shiftId, { capacity: 1, accessibleCapacity: 0 }, 'tr_test_cap', 'test-admin')).rejects.toMatchObject({ status: 409 });

    const audit = await db.execute(sql`select detail from audit_log where action = 'centre_shift.capacity_update' order by created_at desc limit 1`);
    expect((audit.rows[0] as { detail: { from: unknown; to: unknown; assigned: number } }).detail).toMatchObject({
      from: { capacity: 1, accessibleCapacity: 0 },
      to: { capacity: 2, accessibleCapacity: 0 },
      assigned: 1,
    });
  });
});

import { and, asc, eq, lte, sql } from 'drizzle-orm';
import { applicants, auditLog, departmentDeliveries, departments, resultEntries, resultRevisions } from '../db/schema.js';
import { getNow } from '../platform/clock.js';
import { db, type Tx } from '../platform/db.js';
import { env } from '../platform/env.js';
import { signPayload, verifyPayload } from '../platform/auth.js';
import { enqueueDepartmentDelivery } from '../platform/queues.js';
import { getSimBool, getSimNumber, setSimValue } from './simulator.js';
import { logger } from '../platform/logger.js';

export function webhookBaseUrl() {
  return (env.DEPT_WEBHOOK_BASE_URL || env.PUBLIC_BASE_URL || `http://localhost:${env.PORT}`).replace(/\/$/, '');
}

type EntryRow = {
  applicantId: string;
  applicationNo: string;
  name: string;
  postName: string;
  rank: number;
  normalisedMarks: number;
  rawMarks: number;
};

async function entriesForRevision(tx: Tx, revisionId: string): Promise<EntryRow[]> {
  const rows = await tx
    .select({
      applicantId: resultEntries.applicantId,
      applicationNo: resultEntries.applicationNo,
      name: resultEntries.name,
      postName: applicants.postName,
      rank: resultEntries.rank,
      normalisedMarks: resultEntries.normalisedMarks,
      rawMarks: resultEntries.rawMarks,
    })
    .from(resultEntries)
    .innerJoin(applicants, eq(applicants.id, resultEntries.applicantId))
    .where(eq(resultEntries.revisionId, revisionId));
  return rows.map((r) => ({ ...r, normalisedMarks: Number(r.normalisedMarks), rawMarks: Number(r.rawMarks) }));
}

/**
 * On every result publication/correction, notify each affected department.
 * "Affected" includes a department whose candidates changed, and the payload
 * carries the complete merit list for its posts plus a delta from the previous
 * revision. Delivery is retried until the department endpoint acknowledges it.
 */
export async function handleResultPublishedForDepartments(
  payload: { revisionNo: number; revisionId: string; publishedAt?: string; supersedesRevisionNo?: number | null; reason?: string },
  tx: Tx,
) {
  const deptRows = await tx.select().from(departments).orderBy(asc(departments.code));
  if (deptRows.length === 0) return;
  const current = await entriesForRevision(tx, payload.revisionId);
  let previous: EntryRow[] = [];
  if (payload.supersedesRevisionNo != null) {
    const [prevRev] = await tx
      .select()
      .from(resultRevisions)
      .where(eq(resultRevisions.revisionNo, payload.supersedesRevisionNo))
      .limit(1);
    if (prevRev) previous = await entriesForRevision(tx, prevRev.id);
  }
  for (const dept of deptRows) {
    const posts = new Set(dept.postNames);
    const cur = current.filter((e) => posts.has(e.postName));
    const prev = previous.filter((e) => posts.has(e.postName));
    if (cur.length === 0 && prev.length === 0) continue;
    const prevMap = new Map(prev.map((e) => [e.applicantId, e]));
    const curMap = new Map(cur.map((e) => [e.applicantId, e]));
    const changes: Array<Record<string, unknown>> = [];
    for (const e of cur) {
      const p = prevMap.get(e.applicantId);
      if (!p) changes.push({ applicantId: e.applicantId, applicationNo: e.applicationNo, type: 'added', rank: e.rank });
      else if (p.rank !== e.rank || Math.abs(p.normalisedMarks - e.normalisedMarks) > 0.0001) {
        changes.push({
          applicantId: e.applicantId,
          applicationNo: e.applicationNo,
          type: 'changed',
          from: { rank: p.rank, normalisedMarks: p.normalisedMarks },
          to: { rank: e.rank, normalisedMarks: e.normalisedMarks },
        });
      }
    }
    for (const e of prev) {
      if (!curMap.has(e.applicantId)) changes.push({ applicantId: e.applicantId, applicationNo: e.applicationNo, type: 'removed' });
    }
    const body = {
      revisionNo: payload.revisionNo,
      supersedesRevisionNo: payload.supersedesRevisionNo ?? null,
      publishedAt: payload.publishedAt ?? new Date().toISOString(),
      reason: payload.reason ?? '',
      posts: dept.postNames,
      candidates: cur.map((e) => ({
        applicationNo: e.applicationNo,
        name: e.name,
        postName: e.postName,
        rank: e.rank,
        normalisedMarks: e.normalisedMarks,
        rawMarks: e.rawMarks,
      })),
      changes,
    };
    await tx
      .insert(departmentDeliveries)
      .values({
        departmentId: dept.id,
        eventKey: `result:${payload.revisionNo}:merit_list`,
        eventType: 'result.merit_list',
        payload: body,
        status: 'pending',
        nextAttemptAt: await getNow(tx),
      })
      .onConflictDoNothing({ target: [departmentDeliveries.departmentId, departmentDeliveries.eventKey] });
  }
}

async function scheduleRetry(deliveryId: string, attempts: number, error: string, now: Date) {
  const base = await getSimNumber('dept.retryBaseMs', 2000);
  const max = await getSimNumber('dept.retryMaxMs', 3600_000);
  const delay = Math.min(base * 2 ** Math.min(attempts, 20), max);
  await db
    .update(departmentDeliveries)
    .set({
      status: 'pending',
      attempts,
      lastError: error,
      nextAttemptAt: new Date(now.getTime() + delay),
    })
    .where(eq(departmentDeliveries.id, deliveryId));
  return delay;
}

export async function deliverDepartmentNotification(deliveryId: string, traceId: string) {
  const [row] = await db
    .select({ delivery: departmentDeliveries, dept: departments })
    .from(departmentDeliveries)
    .innerJoin(departments, eq(departments.id, departmentDeliveries.departmentId))
    .where(eq(departmentDeliveries.id, deliveryId))
    .limit(1);
  if (!row) return { skipped: true };
  if (row.delivery.status === 'delivered') return { skipped: true, delivered: true };
  const now = await getNow();
  const down = await getSimBool(`dept.down.${row.dept.code}` as `dept.down.${string}`, false);
  if (down) {
    const delay = await scheduleRetry(deliveryId, row.delivery.attempts + 1, 'department endpoint is down (simulated outage)', now);
    return { delivered: false, down: true, retryInMs: delay };
  }
  const rawBody = JSON.stringify(row.delivery.payload);
  const signature = signPayload(rawBody, row.dept.secret);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(row.dept.webhookUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-parikshahub-signature': `sha256=${signature}`,
        'x-parikshahub-event': row.delivery.eventType,
        'x-parikshahub-delivery-id': row.delivery.id,
        'x-trace-id': traceId,
      },
      body: rawBody,
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`department endpoint responded ${res.status}`);
    await db
      .update(departmentDeliveries)
      .set({ status: 'delivered', deliveredAt: now, attempts: row.delivery.attempts + 1, lastError: null })
      .where(eq(departmentDeliveries.id, deliveryId));
    return { delivered: true, attempts: row.delivery.attempts + 1 };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const delay = await scheduleRetry(deliveryId, row.delivery.attempts + 1, message, now);
    logger.warn({ deliveryId, code: row.dept.code, err: message, retryInMs: delay }, 'department delivery failed; scheduled retry');
    return { delivered: false, error: message, retryInMs: delay };
  } finally {
    clearTimeout(timer);
  }
}

export async function enqueueDueDepartmentDeliveries(traceId: string) {
  const now = await getNow();
  const due = await db
    .select({ id: departmentDeliveries.id })
    .from(departmentDeliveries)
    .where(and(eq(departmentDeliveries.status, 'pending'), lte(departmentDeliveries.nextAttemptAt, now)))
    .orderBy(asc(departmentDeliveries.nextAttemptAt))
    .limit(200);
  for (const d of due) {
    await enqueueDepartmentDelivery(d.id, traceId).catch(() => undefined);
  }
  return due.length;
}

export async function setDepartmentDown(code: string, down: boolean) {
  return setSimValue(`dept.down.${code}`, down);
}

/** Simulated department endpoint receiver. Verifies the HMAC before accepting. */
export async function receiveDepartmentWebhook(code: string, rawBody: string, signatureHeader: string | undefined, traceId: string) {
  const [dept] = await db.select().from(departments).where(eq(departments.code, code)).limit(1);
  if (!dept) return { status: 404 as const, body: { error: 'unknown_department' } };
  const sig = (signatureHeader ?? '').replace(/^sha256=/, '');
  if (!verifyPayload(rawBody, sig, dept.secret)) {
    return { status: 401 as const, body: { error: 'invalid_signature' } };
  }
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return { status: 400 as const, body: { error: 'invalid_json' } };
  }
  const candidates = Array.isArray(parsed.candidates) ? parsed.candidates.length : 0;
  await db.insert(auditLog).values({
    actor: `department:${dept.code}`,
    action: 'department.webhook_received',
    entity: 'department',
    entityId: dept.id,
    detail: { revisionNo: parsed.revisionNo, candidates, changes: Array.isArray(parsed.changes) ? parsed.changes.length : 0, signatureVerified: true },
    traceId,
  });
  return { status: 200 as const, body: { received: true, revisionNo: parsed.revisionNo, candidates } };
}

export async function departmentStats() {
  const rows = await db
    .select({
      id: departmentDeliveries.id,
      departmentId: departmentDeliveries.departmentId,
      code: departments.code,
      eventType: departmentDeliveries.eventType,
      eventKey: departmentDeliveries.eventKey,
      status: departmentDeliveries.status,
      attempts: departmentDeliveries.attempts,
      nextAttemptAt: departmentDeliveries.nextAttemptAt,
      deliveredAt: departmentDeliveries.deliveredAt,
      lastError: departmentDeliveries.lastError,
      payload: departmentDeliveries.payload,
    })
    .from(departmentDeliveries)
    .innerJoin(departments, eq(departments.id, departmentDeliveries.departmentId))
    .orderBy(asc(departments.code));
  const [counts] = await db
    .select({
      pending: sql<number>`count(*) filter (where ${departmentDeliveries.status} = 'pending')::int`,
      delivered: sql<number>`count(*) filter (where ${departmentDeliveries.status} = 'delivered')::int`,
    })
    .from(departmentDeliveries);
  return { counts, deliveries: rows };
}

export async function listDepartments() {
  return db.select({ id: departments.id, code: departments.code, name: departments.name, postNames: departments.postNames }).from(departments).orderBy(asc(departments.code));
}

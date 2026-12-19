import { and, asc, eq, inArray, lte, or, sql } from 'drizzle-orm';
import { applicants, auditLog, notifications } from '../db/schema.js';
import { getNow } from '../platform/clock.js';
import { db, type Tx } from '../platform/db.js';
import { enqueueNotification } from '../platform/queues.js';
import {
  getSimNumber,
  simulateSmsReceipt,
  simulateSmsSend,
  simulateWhatsAppReceipt,
  simulateWhatsAppSend,
} from './simulator.js';

const CHANNEL_FALLBACK: Record<string, 'whatsapp' | 'email' | null> = {
  sms: 'whatsapp',
  whatsapp: 'email',
  email: null,
};

function messageFor(template: string, payload: Record<string, unknown>) {
  if (template === 'result_published') {
    return `ParikshaHub: Result revision ${payload.revisionNo} is now published for ${payload.applicationNo}. Check your result securely at the candidate portal.`;
  }
  if (template === 'centre_cancelled') {
    return `ParikshaHub: Your centre was cancelled. A new centre and admit card have been issued for ${payload.applicationNo}. Download the new card; your old card is invalid.`;
  }
  if (template === 'admit_card_ready') {
    return `ParikshaHub: Your admit card for ${payload.applicationNo} is ready. Download it from the candidate portal.`;
  }
  return `ParikshaHub update for ${payload.applicationNo ?? 'your application'}: ${template}`;
}

/** Insert one notification per (applicant, channel, event). Duplicate events no-op. */
export async function createNotification(
  tx: Tx,
  input: {
    applicantId: string;
    channel: 'sms' | 'whatsapp' | 'email';
    template: string;
    eventKey: string;
    payload: Record<string, unknown>;
  },
) {
  const rows = await tx
    .insert(notifications)
    .values({
      applicantId: input.applicantId,
      channel: input.channel,
      template: input.template,
      eventKey: input.eventKey,
      payload: input.payload,
    })
    .onConflictDoNothing({ target: [notifications.applicantId, notifications.channel, notifications.eventKey] })
    .returning({ id: notifications.id });
  return rows[0]?.id ?? null;
}

/** Consumer body for result.published: queue one SMS per candidate. */
export async function handleResultPublishedForNotifications(
  payload: { revisionNo: number; revisionId: string },
  tx: Tx,
) {
  const { resultEntries } = await import('../db/schema.js');
  const entries = await tx
    .select({ applicantId: resultEntries.applicantId, applicationNo: resultEntries.applicationNo })
    .from(resultEntries)
    .where(eq(resultEntries.revisionId, payload.revisionId));
  await insertNotificationBatch(tx, entries, 'result_published', `result:${payload.revisionNo}`, (e) => ({
    revisionNo: payload.revisionNo,
    applicationNo: e.applicationNo,
  }));
}

export async function insertNotificationBatch(
  tx: Tx,
  entries: Array<{ applicantId: string; applicationNo?: string }>,
  template: string,
  eventKey: string,
  payloadFor: (e: { applicantId: string; applicationNo?: string }) => Record<string, unknown>,
) {
  for (let i = 0; i < entries.length; i += 1000) {
    const chunk = entries.slice(i, i + 1000);
    await tx
      .insert(notifications)
      .values(
        chunk.map((e) => ({
          applicantId: e.applicantId,
          channel: 'sms',
          template,
          eventKey,
          payload: payloadFor(e),
        })),
      )
      .onConflictDoNothing({ target: [notifications.applicantId, notifications.channel, notifications.eventKey] });
  }
}

/** Dispatch one queued notification to its channel vendor. */
export async function dispatchNotification(notificationId: string, traceId: string) {
  const [row] = await db
    .select({ n: notifications, applicant: applicants })
    .from(notifications)
    .innerJoin(applicants, eq(applicants.id, notifications.applicantId))
    .where(eq(notifications.id, notificationId))
    .limit(1);
  if (!row || row.n.status !== 'queued') return { skipped: true };
  const text = messageFor(row.n.template, { ...row.n.payload, applicationNo: row.n.payload.applicationNo ?? row.applicant.applicationNo });
  const now = await getNow();
  try {
    if (row.n.channel === 'email') {
      // Email is the final local fallback: no external dependency in the demo.
      await db
        .update(notifications)
        .set({ status: 'delivered', attempts: row.n.attempts + 1, providerMessageId: `email_ok_${row.n.id}`, sentAt: now, deliveredAt: now })
        .where(and(eq(notifications.id, notificationId), eq(notifications.status, 'queued')));
      return { status: 'delivered', channel: 'email' };
    }
    const receipt =
      row.n.channel === 'sms'
        ? await simulateSmsSend(row.n.id, row.applicant.mobile, text)
        : await simulateWhatsAppSend(row.n.id, row.applicant.mobile, text);
    await db
      .update(notifications)
      .set({
        status: 'sent',
        attempts: row.n.attempts + 1,
        providerMessageId: receipt.providerMessageId,
        sentAt: now,
        lastError: null,
      })
      .where(and(eq(notifications.id, notificationId), eq(notifications.status, 'queued')));
    await db.insert(auditLog).values({
      actor: 'notification-service',
      action: `notification.${row.n.channel}_accepted`,
      entity: 'notification',
      entityId: notificationId,
      detail: { channel: row.n.channel, providerMessageId: receipt.providerMessageId, eventKey: row.n.eventKey },
      traceId,
    });
    return { status: 'sent', channel: row.n.channel };
  } catch (err) {
    await db
      .update(notifications)
      .set({ attempts: row.n.attempts + 1, lastError: (err as Error).message })
      .where(eq(notifications.id, notificationId));
    throw err;
  }
}

/**
 * Delivery reconciliation. A vendor silently dropping a message looks like a
 * missing receipt: we mark it failed and send the same notification once on the
 * next channel. Unique (applicant, channel, eventKey) prevents duplicates.
 */
export async function reconcileNotifications(traceId: string) {
  const now = await getNow();
  const smsDelay = await getSimNumber('sms.receiptDelayMs', 400);
  const waDelay = await getSimNumber('whatsapp.receiptDelayMs', 1200);
  const sent = await db
    .select({ n: notifications, applicant: applicants })
    .from(notifications)
    .innerJoin(applicants, eq(applicants.id, notifications.applicantId))
    .where(eq(notifications.status, 'sent'))
    .orderBy(asc(notifications.sentAt))
    .limit(500);
  const fallbackIds: string[] = [];
  let delivered = 0;
  for (const row of sent) {
    const sentAt = row.n.sentAt ? new Date(row.n.sentAt).getTime() : 0;
    const delay = row.n.channel === 'sms' ? smsDelay : waDelay;
    if (now.getTime() - sentAt < delay) continue;
    const receipt =
      row.n.channel === 'sms'
        ? await simulateSmsReceipt(row.n.providerMessageId ?? '')
        : row.n.channel === 'whatsapp'
          ? await simulateWhatsAppReceipt(row.n.providerMessageId ?? '')
          : { delivered: true };
    if (receipt.delivered) {
      const upd = await db
        .update(notifications)
        .set({ status: 'delivered', deliveredAt: now })
        .where(and(eq(notifications.id, row.n.id), eq(notifications.status, 'sent')))
        .returning({ id: notifications.id });
      if (upd.length) delivered++;
      continue;
    }
    const failed = await db
      .update(notifications)
      .set({ status: 'failed', lastError: `${row.n.channel} vendor dropped the message (no delivery receipt)` })
      .where(and(eq(notifications.id, row.n.id), eq(notifications.status, 'sent')))
      .returning({ id: notifications.id });
    if (failed.length === 0) continue;
    const next = CHANNEL_FALLBACK[row.n.channel];
    if (next) {
      const inserted = await db
        .insert(notifications)
        .values({
          applicantId: row.n.applicantId,
          channel: next,
          template: row.n.template,
          eventKey: row.n.eventKey,
          payload: row.n.payload,
        })
        .onConflictDoNothing({ target: [notifications.applicantId, notifications.channel, notifications.eventKey] })
        .returning({ id: notifications.id });
      if (inserted[0]) {
        fallbackIds.push(inserted[0].id);
        await db.insert(auditLog).values({
          actor: 'notification-service',
          action: 'notification.fallback_queued',
          entity: 'notification',
          entityId: inserted[0].id,
          detail: { from: row.n.channel, to: next, eventKey: row.n.eventKey, failedNotificationId: row.n.id },
          traceId,
        });
      }
    }
  }
  return { checked: sent.length, delivered, fallbackQueued: fallbackIds.length, fallbackIds };
}

/** Sweeper: queue every queued notification. */
export async function enqueueQueuedNotifications(traceId: string) {
  const queued = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(eq(notifications.status, 'queued'))
    .orderBy(asc(notifications.createdAt))
    .limit(500);
  for (const q of queued) {
    await enqueueNotification(q.id, traceId).catch(() => undefined);
  }
  return queued.length;
}

export async function notificationStats() {
  const [counts] = await db
    .select({
      queued: sql<number>`count(*) filter (where ${notifications.status} = 'queued')::int`,
      sent: sql<number>`count(*) filter (where ${notifications.status} = 'sent')::int`,
      delivered: sql<number>`count(*) filter (where ${notifications.status} = 'delivered')::int`,
      failed: sql<number>`count(*) filter (where ${notifications.status} = 'failed')::int`,
    })
    .from(notifications);
  return counts;
}

/** Invariant 9 check used by tests and scenario runner. */
export async function verifyNotificationCoverage(eventKey: string) {
  const rows = await db.select().from(notifications).where(eq(notifications.eventKey, eventKey));
  const byApplicant = new Map<string, typeof rows>();
  for (const r of rows) {
    const arr = byApplicant.get(r.applicantId) ?? [];
    arr.push(r);
    byApplicant.set(r.applicantId, arr);
  }
  const reached = [...byApplicant.values()].filter((arr) => arr.some((r) => r.status === 'delivered'));
  const duplicates = [...byApplicant.values()].filter((arr) => {
    const seen = new Set<string>();
    for (const r of arr) {
      if (seen.has(r.channel)) return true;
      seen.add(r.channel);
    }
    return false;
  });
  return { totalRows: rows.length, applicantsWithNotification: byApplicant.size, reached: reached.length, duplicateChannels: duplicates.length };
}

export async function getNotificationsForApplicant(applicationNo: string, dob: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
  const [a] = await db
    .select({ id: applicants.id })
    .from(applicants)
    .where(and(eq(applicants.applicationNo, applicationNo), eq(applicants.dob, dob)))
    .limit(1);
  if (!a) return null;
  return db
    .select({
      id: notifications.id,
      channel: notifications.channel,
      template: notifications.template,
      eventKey: notifications.eventKey,
      status: notifications.status,
      createdAt: notifications.createdAt,
      sentAt: notifications.sentAt,
      deliveredAt: notifications.deliveredAt,
    })
    .from(notifications)
    .where(eq(notifications.applicantId, a.id))
    .orderBy(asc(notifications.createdAt));
}

export type _Unused = [typeof lte, typeof or, typeof inArray];

import { and, eq } from 'drizzle-orm';
import { admitCardBatches, notifications } from '../db/schema.js';
import { db } from '../platform/db.js';
import { onEvent, publishOutboxBatch, startOutboxPublisher, startRabbitConsumers, stopOutboxPublisher, newTraceId } from '../platform/events.js';
import { logger } from '../platform/logger.js';
import { QUEUE, closeQueues, enqueueAdmitBulk, enqueueNotification, enqueueRescoreShift, startQueueWorker } from '../platform/queues.js';
import { storage } from '../platform/storage.js';
import {
  dispatchAdmitBatch,
  generateCardForApplicant,
  handleAllocationReassigned,
  handleApplicantPhotoUpdated,
  markItemFailed,
} from './admit-cards.js';
import { handleKeyRevised, normaliseScores, processSheet, rescoreShift, tryScheduleNormalisation } from './scoring.js';
import {
  createNotification,
  dispatchNotification,
  enqueueQueuedNotifications,
  handleResultPublishedForNotifications,
  reconcileNotifications,
} from './notifications.js';
import { deliverDepartmentNotification, enqueueDueDepartmentDeliveries, handleResultPublishedForDepartments } from './departments.js';
import { publishDueRevisions } from './results.js';

let started = false;
let consumersRegistered = false;
let timers: NodeJS.Timeout[] = [];

/** Idempotent: registering twice must not double-consume every event. */
export function registerEventConsumers() {
  if (consumersRegistered) return;
  consumersRegistered = true;
  // Admit cards react to photo updates and centre cancellations by invalidating
  // the old card and requesting a new one in the urgent lane.
  onEvent('admit-cards', 'applicant.photo_updated', async (event, tx) => {
    const p = event.payload as { applicantId: string };
    await handleApplicantPhotoUpdated(p.applicantId, event.traceId, tx);
  });
  onEvent('admit-cards', 'allocation.reassigned', async (event, tx) => {
    const p = event.payload as { applicantId: string };
    await handleAllocationReassigned(p.applicantId, event.traceId, tx);
  });

  // Dispatchers turn lifecycle events into BullMQ jobs.
  onEvent('admit-dispatch', 'admit.batch.created', async (event) => {
    const p = event.payload as { batchId: string };
    await enqueueAdmitBulk(p.batchId, event.traceId);
  });
  onEvent('admit-dispatch', 'admit.reissue.requested', async (event) => {
    const p = event.payload as { applicantId: string; batchId: string; reason?: string };
    const { enqueueAdmitOne } = await import('../platform/queues.js');
    await enqueueAdmitOne(p.applicantId, p.reason ?? 'reissue', event.traceId, p.batchId);
  });

  // Scoring reacts to revised keys.
  onEvent('scoring', 'key.revised', async (event) => {
    const p = event.payload as { shiftNo: number; newKeyVersionId: string | null; reason?: string };
    if (!p.newKeyVersionId) throw new Error('key.revised payload is missing newKeyVersionId');
    await handleKeyRevised({ shiftNo: p.shiftNo, newKeyVersionId: p.newKeyVersionId, reason: p.reason }, event.traceId);
  });

  // Notification fan-out for results.
  onEvent('notifications', 'result.published', async (event, tx) => {
    const p = event.payload as { revisionNo: number; revisionId: string };
    await handleResultPublishedForNotifications(p, tx);
  });

  // Department signed webhook outbox for results.
  onEvent('departments', 'result.published', async (event, tx) => {
    const p = event.payload as {
      revisionNo: number;
      revisionId: string;
      publishedAt?: string;
      supersedesRevisionNo?: number | null;
      reason?: string;
    };
    await handleResultPublishedForDepartments(p, tx);
  });

  // Invariant 9 / scenario 3: notifying a moved candidate once.
  onEvent('notifications', 'allocation.reassigned', async (event, tx) => {
    const p = event.payload as {
      applicantId: string;
      fromCentreCode: string;
      toCentreCode: string;
      toShiftNo: number;
      toDistrict: string;
    };
    const { applicants } = await import('../db/schema.js');
    const [a] = await tx.select().from(applicants).where(eq(applicants.id, p.applicantId)).limit(1);
    await createNotification(tx, {
      applicantId: p.applicantId,
      channel: 'sms',
      template: 'centre_cancelled',
      eventKey: `reassignment:${event.aggregateId}:${p.fromCentreCode}:${p.toCentreCode}:${p.toShiftNo}:${(event.payload as { reassignedAt?: string }).reassignedAt ?? ''}`,
      payload: {
        applicationNo: a?.applicationNo ?? '',
        fromCentreCode: p.fromCentreCode,
        toCentreCode: p.toCentreCode,
        toShiftNo: p.toShiftNo,
        toDistrict: p.toDistrict,
      },
    });
  });
}

export async function startWorkers() {
  if (started) return;
  started = true;
  await storage.ensureBucket();
  registerEventConsumers();
  // Bind every consumer queue BEFORE the relay can publish anything. Otherwise
  // the first outbox batch can be confirmed to an exchange with no bindings yet.
  await startRabbitConsumers();
  startOutboxPublisher(150);

  // --- Admit cards queue ------------------------------------------------
  startQueueWorker(
    QUEUE.ADMIT_CARDS,
    async (job) => {
      const data = job.data as {
        kind: 'bulk' | 'one';
        batchId?: string;
        applicantId?: string;
        reason?: string;
        traceId?: string;
      };
      const traceId = data.traceId ?? newTraceId();
      if (data.kind === 'bulk') {
        if (!data.batchId) throw new Error('batchId missing');
        const [batch] = await db.select().from(admitCardBatches).where(eq(admitCardBatches.id, data.batchId)).limit(1);
        if (!batch) throw new Error('Admit batch is not visible yet; retrying');
        await dispatchAdmitBatch(data.batchId, traceId);
        return { dispatched: data.batchId };
      }
      if (!data.applicantId) throw new Error('applicantId missing');
      try {
        const result = await generateCardForApplicant(data.applicantId, {
          reason: data.reason,
          traceId,
          batchId: data.batchId,
        });
        return { cardId: result.card.id, version: result.card.version, reused: result.reused };
      } catch (err) {
        const attempts = job.attemptsMade + 1;
        const maxAttempts = Number(job.opts.attempts ?? 5);
        if (data.batchId && attempts >= maxAttempts) {
          await markItemFailed(data.batchId, data.applicantId, (err as Error).message);
        }
        throw err;
      }
    },
    8,
  );

  // --- Scoring queue ----------------------------------------------------
  startQueueWorker(
    QUEUE.SCORING,
    async (job) => {
      const data = job.data as {
        kind: 'process-sheet' | 'rescore-shift' | 'normalise';
        sheetId?: string;
        shiftNo?: number;
        keyVersionId?: string;
        reason?: string;
        traceId?: string;
      };
      const traceId = data.traceId ?? newTraceId();
      if (data.kind === 'process-sheet') {
        if (!data.sheetId) throw new Error('sheetId missing');
        const result = await processSheet(data.sheetId, traceId);
        await tryScheduleNormalisation(traceId);
        return result;
      }
      if (data.kind === 'rescore-shift') {
        if (data.shiftNo == null || !data.keyVersionId) throw new Error('shiftNo/keyVersionId missing');
        return rescoreShift(data.shiftNo, data.keyVersionId, data.reason ?? 'key_revision', traceId);
      }
      if (data.kind === 'normalise') {
        return normaliseScores(data.reason ?? 'normalisation', traceId);
      }
      throw new Error('Unknown scoring job');
    },
    // One scoring job at a time: normalisation versions and sheet→score
    // transitions stay strictly ordered within the worker.
    1,
  );

  // --- Notification queue ----------------------------------------------
  startQueueWorker(
    QUEUE.NOTIFICATIONS,
    async (job) => {
      const data = job.data as { kind: 'dispatch'; notificationId?: string; traceId?: string };
      if (data.kind === 'dispatch' && data.notificationId) {
        return dispatchNotification(data.notificationId, data.traceId ?? newTraceId());
      }
      return { skipped: true };
    },
    4,
  );

  // --- Department queue ------------------------------------------------
  startQueueWorker(
    QUEUE.DEPARTMENTS,
    async (job) => {
      const data = job.data as { kind: 'deliver'; deliveryId?: string; traceId?: string };
      if (data.kind === 'deliver' && data.deliveryId) {
        return deliverDepartmentNotification(data.deliveryId, data.traceId ?? newTraceId());
      }
      return { skipped: true };
    },
    4,
  );

  // --- Periodic sweepers (safe with multiple worker replicas) ----------
  let sweepingNotifications = false;
  const notifTimer = setInterval(async () => {
    if (sweepingNotifications) return;
    sweepingNotifications = true;
    try {
      await enqueueQueuedNotifications(newTraceId());
      await reconcileNotifications(newTraceId());
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'notification sweep failed');
    } finally {
      sweepingNotifications = false;
    }
  }, 600);
  notifTimer.unref?.();

  let sweepingDepts = false;
  const deptTimer = setInterval(async () => {
    if (sweepingDepts) return;
    sweepingDepts = true;
    try {
      await enqueueDueDepartmentDeliveries(newTraceId());
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'department sweep failed');
    } finally {
      sweepingDepts = false;
    }
  }, 900);
  deptTimer.unref?.();

  let sweepingResults = false;
  const resultTimer = setInterval(async () => {
    if (sweepingResults) return;
    sweepingResults = true;
    try {
      await publishDueRevisions(newTraceId());
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'result publication sweep failed');
    } finally {
      sweepingResults = false;
    }
  }, 700);
  resultTimer.unref?.();
  timers = [notifTimer, deptTimer, resultTimer];

  // Resume work orphaned by a previous worker crash.
  await resumePendingWork().catch((err) => logger.warn({ err: (err as Error).message }, 'resume pending work failed'));
  logger.info('workers started');
}

export async function resumePendingWork() {
  // Notification rows that are queued but never got a job.
  const queued = await db.select({ id: notifications.id }).from(notifications).where(eq(notifications.status, 'queued')).limit(500);
  for (const q of queued) await enqueueNotification(q.id, newTraceId()).catch(() => undefined);
  // Admit batches that are not complete: re-run dispatch (idempotent job ids on items).
  const batches = await db
    .select({ id: admitCardBatches.id })
    .from(admitCardBatches)
    .where(and(eq(admitCardBatches.status, 'pending')));
  for (const b of batches) await enqueueAdmitBulk(b.id, newTraceId()).catch(() => undefined);
  await publishOutboxBatch();
}

export async function stopWorkers() {
  for (const t of timers) clearInterval(t);
  timers = [];
  await stopOutboxPublisher();
  await closeQueues();
  started = false;
}

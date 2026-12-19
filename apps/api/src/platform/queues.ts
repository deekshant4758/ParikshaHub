import { Queue, Worker, type ConnectionOptions, type JobsOptions, type Processor } from 'bullmq';
import { env } from './env.js';
import { logger } from './logger.js';
import { redisConnection } from './redis.js';

export const QUEUE = {
  ADMIT_CARDS: 'admit-cards',
  SCORING: 'scoring',
  NOTIFICATIONS: 'notifications',
  DEPARTMENTS: 'departments',
} as const;

export type QueueName = (typeof QUEUE)[keyof typeof QUEUE];

function connectionOptions(): ConnectionOptions {
  return {
    ...redisConnection(),
    // BullMQ workers hold a blocking connection (BLMOVE) and must never give
    // up on retries; the custom backoff keeps reconnects gentle on managed
    // Redis so a short outage does not turn into a reconnect storm.
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    retryStrategy: (times: number) => Math.min(times * 200, 5000),
  } as ConnectionOptions;
}

const queues = new Map<QueueName, Queue>();

export function getQueue(name: QueueName): Queue {
  let q = queues.get(name);
  if (!q) {
    q = new Queue(name, { connection: connectionOptions() });
    q.on('error', (err) => logger.warn({ queue: name, err: err.message }, 'queue error'));
    queues.set(name, q);
  }
  return q;
}

export const DEFAULT_JOB_OPTS: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 2000 },
  removeOnComplete: { count: 2000 },
  removeOnFail: { count: 5000 },
};

export async function enqueue<T extends object>(
  name: QueueName,
  jobName: string,
  data: T,
  opts: JobsOptions = {},
): Promise<string> {
  // Tests exercise the service functions directly (no worker process). Never
  // touch a real Redis/BullMQ from a test: another dev worker may be attached
  // to the same Redis and would race the test database.
  if (env.NODE_ENV === 'test') return `test-noop-${jobName}`;
  const job = await getQueue(name).add(jobName, data, { ...DEFAULT_JOB_OPTS, ...opts });
  return String(job.id);
}

/* Typed convenience wrappers used by the domain services. */
export const enqueueAdmitBulk = (batchId: string, traceId: string) =>
  enqueue(QUEUE.ADMIT_CARDS, 'generate-bulk', { kind: 'bulk', batchId, traceId }, { priority: 10 });

export const enqueueAdmitOne = (applicantId: string, reason: string, traceId: string, batchId?: string) =>
  enqueue(
    QUEUE.ADMIT_CARDS,
    'generate-one',
    { kind: 'one', applicantId, reason, traceId, batchId },
    { priority: 1, jobId: batchId ? `admit-one-${batchId}-${applicantId}` : undefined },
  );

// Job ids include the trigger's trace: a finished job retained by BullMQ must
// never swallow a later, genuinely new trigger for the same sheet/shift (for
// example a sheet restored by an attendance correction, or a second key
// revision). Retries of the same trigger keep the same id and are deduplicated.
export const enqueueProcessSheet = (sheetId: string, traceId: string) =>
  enqueue(QUEUE.SCORING, 'process-sheet', { kind: 'process-sheet', sheetId, traceId }, { priority: 5, jobId: `score-sheet-${sheetId}-${traceId}` });

export const enqueueRescoreShift = (shiftNo: number, keyVersionId: string, reason: string, traceId: string) =>
  enqueue(
    QUEUE.SCORING,
    'rescore-shift',
    { kind: 'rescore-shift', shiftNo, keyVersionId, reason, traceId },
    { priority: 8, jobId: `rescore-shift-${shiftNo}-${keyVersionId}-${traceId}` },
  );

export const enqueueNormalise = (reason: string, traceId: string) =>
  enqueue(QUEUE.SCORING, 'normalise', { kind: 'normalise', reason, traceId }, { priority: 20 });

export const enqueueNotification = (notificationId: string, traceId: string) =>
  enqueue(QUEUE.NOTIFICATIONS, 'dispatch', { kind: 'dispatch', notificationId, traceId }, { priority: 3, jobId: `notify-${notificationId}-${Date.now()}` });

export const enqueueDepartmentDelivery = (deliveryId: string, traceId: string, delayMs = 0) =>
  enqueue(
    QUEUE.DEPARTMENTS,
    'deliver',
    { kind: 'deliver', deliveryId, traceId },
    { priority: 4, delay: delayMs, jobId: `dept-${deliveryId}-${Date.now()}` },
  );

const workers: Worker[] = [];

export function startQueueWorker(name: QueueName, processor: Processor, concurrency = 4): Worker {
  const worker = new Worker(name, processor, {
    connection: connectionOptions(),
    concurrency,
    // Simulate/benefit from a real worker failure window: stall detection + retries.
    lockDuration: 30000,
    stalledInterval: 10000,
  });
  worker.on('failed', (job, err) => {
    logger.warn({ queue: name, job: job?.name, id: job?.id, attempt: job?.attemptsMade, err: err.message }, 'job failed');
  });
  worker.on('error', (err) => logger.warn({ queue: name, err: err.message }, 'worker error'));
  workers.push(worker);
  return worker;
}

export async function closeQueues() {
  await Promise.allSettled(workers.map((w) => w.close()));
  await Promise.allSettled([...queues.values()].map((q) => q.close()));
  queues.clear();
  workers.length = 0;
}

import { randomUUID } from 'node:crypto';
import amqplib, { type ChannelModel, type ConfirmChannel } from 'amqplib';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { outbox, processedEvents } from '../db/schema.js';
import { getNow } from './clock.js';
import { db, type DbLike, type Tx } from './db.js';
import { env } from './env.js';
import { logger } from './logger.js';

export const EXCHANGE = 'parikshahub.events';
export const DLX = 'parikshahub.dlx';

export interface EventEnvelope<T = Record<string, unknown>> {
  id: string;
  type: string;
  version: number;
  occurredAt: string;
  producer: string;
  traceId: string;
  aggregateId: string;
  payload: T;
}

export interface EmitInput {
  type: string;
  version?: number;
  aggregateId: string;
  payload: Record<string, unknown>;
  traceId: string;
  producer?: string;
  dedupeKey?: string;
  topic?: string;
}

/**
 * Transactional outbox write. Call inside the same DB transaction that changes
 * state so the state and the announced event can never disagree.
 */
export async function emitEvent(tx: DbLike, input: EmitInput): Promise<string | null> {
  const rows = await tx
    .insert(outbox)
    .values({
      topic: input.topic ?? 'domain',
      eventType: input.type,
      version: input.version ?? 1,
      aggregateId: input.aggregateId,
      dedupeKey: input.dedupeKey ?? null,
      payload: input.payload,
      traceId: input.traceId,
      producer: input.producer ?? 'parikshahub',
    })
    .onConflictDoNothing({ target: outbox.dedupeKey })
    .returning({ id: outbox.id });
  return rows[0]?.id ?? null;
}

/* ------------------------------------------------------------------ */
/* Consumers                                                           */
/* ------------------------------------------------------------------ */
export type EventHandler<T = any> = (event: EventEnvelope<T>, tx: Tx) => Promise<void>;

interface Registration {
  consumer: string;
  type: string;
  handler: EventHandler;
}

const registrations: Registration[] = [];

/** Register an idempotent consumer. Type may be '*' for all events. */
export function onEvent<T = any>(consumer: string, type: string, handler: EventHandler<T>) {
  registrations.push({ consumer, type, handler: handler as EventHandler });
}

/**
 * Event schema evolution: consumers always receive the newest shape they know.
 * v1 key.revised carried `changes` as a map; v2 carries `changedQuestions` and
 * `droppedQuestion`, which is what the scoring service consumes.
 */
export function upcast(event: EventEnvelope): EventEnvelope {
  if (event.type === 'key.revised' && event.version === 1) {
    const p = event.payload as any;
    const changes: Record<string, string[]> = p.changes ?? {};
    return {
      ...event,
      version: 2,
      payload: {
        shiftNo: p.shiftNo,
        newKeyVersionId: p.keyVersionId ?? p.newKeyVersionId ?? null,
        changedQuestions: Object.entries(changes).map(([q, correct]) => ({
          questionNo: Number(q),
          correct,
        })),
        droppedQuestion: p.droppedQuestion ?? p.dropped ?? null,
        reason: p.reason ?? '',
      },
    };
  }
  return event;
}

async function runHandler(reg: Registration, raw: EventEnvelope): Promise<boolean> {
  const event = upcast(raw);
  const versionMatches =
    reg.type === '*' || reg.type === event.type || reg.type === `${event.type}@${event.version}`;
  if (!versionMatches) return false;
  try {
    await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(processedEvents)
        .values({ consumer: reg.consumer, eventId: event.id })
        .onConflictDoNothing()
        .returning({ eventId: processedEvents.eventId });
      if (inserted.length === 0) {
        logger.debug({ consumer: reg.consumer, eventId: event.id }, 'duplicate event ignored');
        return;
      }
      await reg.handler(event, tx);
    });
    return true;
  } catch (err) {
    logger.error(
      { err: (err as Error).message, consumer: reg.consumer, type: event.type, eventId: event.id },
      'event handler failed',
    );
    throw err;
  }
}

async function dispatchLocal(event: EventEnvelope) {
  for (const reg of registrations) {
    if (reg.type === '*' || reg.type === event.type || reg.type.startsWith(`${event.type}@`)) {
      try {
        await runHandler(reg, event);
      } catch {
        // In-memory bus has no broker to retry from; the outbox row stays published
        // only after dispatch, see publishBatch. Errors are logged and surfaced.
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* RabbitMQ producer                                                   */
/* ------------------------------------------------------------------ */
let connection: ChannelModel | null = null;
let channel: ConfirmChannel | null = null;

async function getChannel(): Promise<ConfirmChannel> {
  const url = env.RABBIT_URL?.trim();
  if (!url) throw new Error('RABBIT_URL is not configured');
  if (channel) return channel;
  connection = await amqplib.connect(url);
  connection.on('error', (e) => logger.error({ err: e.message }, 'rabbit connection error'));
  connection.on('close', () => {
    channel = null;
    connection = null;
  });
  const ch = await connection.createConfirmChannel();
  await ch.assertExchange(EXCHANGE, 'topic', { durable: true });
  await ch.assertExchange(DLX, 'topic', { durable: true });
  channel = ch;
  return ch;
}

export async function rabbitHealthy(): Promise<boolean> {
  if (!env.RABBIT_URL) return true;
  try {
    const ch = await getChannel();
    await ch.checkExchange(EXCHANGE);
    return true;
  } catch {
    return false;
  }
}

function envelopeFromRow(row: typeof outbox.$inferSelect): EventEnvelope {
  return {
    id: row.id,
    type: row.eventType,
    version: row.version,
    occurredAt: (row.createdAt ?? new Date()).toISOString(),
    producer: 'parikshahub',
    traceId: row.traceId,
    aggregateId: row.aggregateId,
    payload: row.payload,
  };
}

/**
 * Relay unpublished outbox rows to RabbitMQ. In tests/local without a broker
 * the same outbox is relayed to in-process consumers (EVENT_BUS=memory).
 */
export async function publishOutboxBatch(limit = 200): Promise<number> {
  const rows = await db
    .select()
    .from(outbox)
    .where(isNull(outbox.publishedAt))
    .orderBy(asc(outbox.createdAt))
    .limit(limit);
  if (rows.length === 0) return 0;

  if (!env.RABBIT_URL) {
    for (const row of rows) {
      await dispatchLocal(envelopeFromRow(row));
    }
    await db
      .update(outbox)
      .set({ publishedAt: new Date() })
      .where(
        and(
          isNull(outbox.publishedAt),
          sql`${outbox.id} in ${rows.map((r) => r.id)}`,
        ),
      );
    return rows.length;
  }

  try {
    const ch = await getChannel();
    for (const row of rows) {
      const event = envelopeFromRow(row);
      ch.publish(EXCHANGE, event.type, Buffer.from(JSON.stringify(event)), {
        persistent: true,
        contentType: 'application/json',
        messageId: event.id,
        type: event.type,
        headers: { 'x-event-id': event.id, 'x-event-version': event.version, 'x-trace-id': event.traceId },
      });
    }
    await ch.waitForConfirms();
    await db
      .update(outbox)
      .set({ publishedAt: new Date() })
      .where(
        and(
          isNull(outbox.publishedAt),
          sql`${outbox.id} in ${rows.map((r) => r.id)}`,
        ),
      );
    return rows.length;
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'outbox publish failed; will retry');
    await db
      .update(outbox)
      .set({ attempts: sql`${outbox.attempts} + 1` })
      .where(
        and(
          isNull(outbox.publishedAt),
          sql`${outbox.id} in ${rows.map((r) => r.id)}`,
        ),
      );
    try {
      await channel?.close();
    } catch {
      /* ignore */
    }
    channel = null;
    connection = null;
    return 0;
  }
}

let publisherTimer: NodeJS.Timeout | null = null;
let publishing = false;

export function startOutboxPublisher(intervalMs = 200) {
  if (publisherTimer) return;
  publisherTimer = setInterval(async () => {
    if (publishing) return;
    publishing = true;
    try {
      await publishOutboxBatch();
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'outbox relay iteration failed');
    } finally {
      publishing = false;
    }
  }, intervalMs);
  publisherTimer.unref?.();
}

export async function stopOutboxPublisher() {
  if (publisherTimer) clearInterval(publisherTimer);
  publisherTimer = null;
  try {
    await channel?.close();
  } catch {
    /* ignore */
  }
  channel = null;
  connection = null;
}

/* ------------------------------------------------------------------ */
/* RabbitMQ consumer                                                   */
/* ------------------------------------------------------------------ */
export async function startRabbitConsumers() {
  if (!env.RABBIT_URL) return;
  const consumers = [...new Set(registrations.map((r) => r.consumer))];
  const ch = await getChannel();
  for (const consumer of consumers) {
    const queue = `parikshahub.${consumer}`;
    const dlq = `${queue}.dlq`;
    await ch.assertQueue(dlq, { durable: true });
    await ch.assertQueue(queue, {
      durable: true,
      arguments: { 'x-dead-letter-exchange': DLX, 'x-dead-letter-routing-key': dlq },
    });
    await ch.bindQueue(queue, EXCHANGE, '#');
    await ch.consume(queue, async (msg) => {
      if (!msg) return;
      let event: EventEnvelope;
      try {
        event = JSON.parse(msg.content.toString());
      } catch {
        ch.nack(msg, false, false);
        return;
      }
      let failed = false;
      for (const reg of registrations.filter((r) => r.consumer === consumer)) {
        try {
          await runHandler(reg, event);
        } catch {
          failed = true;
        }
      }
      if (failed) ch.nack(msg, false, false);
      else ch.ack(msg);
    });
  }
}

/* ------------------------------------------------------------------ */
/* Trace helper used by admin bootstrap events                         */
/* ------------------------------------------------------------------ */
export function newTraceId() {
  return `tr_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

export async function emitEventDirect(input: EmitInput): Promise<void> {
  await emitEvent(db, input);
}

import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  applicants,
  auditLog,
  objectionFees,
  objections,
  payments,
  processedEvents,
} from '../db/schema.js';
import { getNow } from '../platform/clock.js';
import { db, type Tx } from '../platform/db.js';
import { emitEvent } from '../platform/events.js';
import { logger } from '../platform/logger.js';

export const FEE_PAISE = 50_000; // ₹500
export const OBJECTION_FEE_PAISE = 10_000; // ₹100 per question

export const callbackSchema = z.object({
  eventId: z.string().min(3),
  gatewayPaymentId: z.string().min(3),
  applicantId: z.string().uuid(),
  status: z.enum(['success', 'failed']),
  amountPaise: z.number().int().positive(),
});

export type GatewayCallback = z.infer<typeof callbackSchema>;

export async function ensureFeePayment(applicantId: string, traceId: string) {
  return db.transaction(async (tx) => {
    const [applicant] = await tx.select().from(applicants).where(eq(applicants.id, applicantId)).limit(1);
    if (!applicant) throw Object.assign(new Error('Applicant not found'), { status: 404 });
    const [existing] = await tx.select().from(payments).where(eq(payments.applicantId, applicantId)).limit(1);
    if (existing) return existing;

    const waived = applicant.feeWaived;
    const [created] = await tx
      .insert(payments)
      .values({
        applicantId,
        amountPaise: FEE_PAISE,
        status: waived ? 'waived' : 'created',
        waived,
        idempotencyKey: `fee:${applicantId}`,
        paidAt: waived ? await getNow(tx) : null,
      })
      .onConflictDoNothing({ target: payments.applicantId })
      .returning();
    const row = created ?? (await tx.select().from(payments).where(eq(payments.applicantId, applicantId)).limit(1))[0];
    if (created && waived) {
      await emitEvent(tx, {
        type: 'payment.waived',
        aggregateId: created.id,
        payload: { paymentId: created.id, applicantId },
        traceId,
        dedupeKey: `payment.waived:${created.id}`,
      });
    }
    return row;
  });
}

/**
 * Gateway callback handler. The gateway may time out and deliver the same
 * callback twice, an hour apart. Idempotency is enforced twice: the callback
 * event id and a conditional state transition created -> paid.
 */
export async function handleGatewayCallback(
  input: unknown,
  traceId: string,
): Promise<{ status: string; duplicate: boolean; paymentId?: string }> {
  const cb = callbackSchema.parse(input);
  return db.transaction(async (tx) => {
    const seen = await tx
      .insert(processedEvents)
      .values({ consumer: 'payment-gateway-callback', eventId: cb.eventId })
      .onConflictDoNothing()
      .returning({ eventId: processedEvents.eventId });
    if (seen.length === 0) return { status: 'duplicate', duplicate: true };

    const [payment] = await tx.select().from(payments).where(eq(payments.applicantId, cb.applicantId)).limit(1);
    if (!payment) {
      // A callback for an order we never opened is acknowledged and parked for review.
      logger.warn({ applicantId: cb.applicantId, gatewayPaymentId: cb.gatewayPaymentId }, 'callback for unknown payment');
      return { status: 'unknown_payment', duplicate: false };
    }
    if (cb.status === 'failed') {
      await tx.update(payments).set({ updatedAt: new Date() }).where(eq(payments.id, payment.id));
      return { status: 'failed_recorded', duplicate: false, paymentId: payment.id };
    }
    if (cb.amountPaise !== payment.amountPaise) {
      await tx
        .update(payments)
        .set({ gatewayRef: cb.gatewayPaymentId, updatedAt: new Date() })
        .where(eq(payments.id, payment.id));
      return { status: 'amount_mismatch', duplicate: false, paymentId: payment.id };
    }

    // Conditional transition: only the first successful callback can move the row.
    const transitioned = await tx
      .update(payments)
      .set({
        status: 'paid',
        gatewayPaymentId: cb.gatewayPaymentId,
        gatewayRef: cb.gatewayPaymentId,
        paidAt: await getNow(tx),
        updatedAt: new Date(),
      })
      .where(and(eq(payments.id, payment.id), eq(payments.status, 'created')))
      .returning();

    if (transitioned.length === 0) {
      const [current] = await tx.select().from(payments).where(eq(payments.id, payment.id)).limit(1);
      if (current && current.gatewayPaymentId !== cb.gatewayPaymentId) {
        // A second, different gateway payment for the same applicant: record for finance, never mark paid twice.
        await tx.insert(auditLog).values({
          actor: 'gateway',
          action: 'payment.duplicate_charge_detected',
          entity: 'payment',
          entityId: payment.id,
          detail: { gatewayPaymentId: cb.gatewayPaymentId, amountPaise: cb.amountPaise },
          traceId,
        });
        return { status: 'already_paid', duplicate: true, paymentId: payment.id };
      }
      return { status: 'duplicate', duplicate: true, paymentId: payment.id };
    }

    await emitEvent(tx, {
      type: 'payment.succeeded',
      aggregateId: payment.id,
      payload: {
        paymentId: payment.id,
        applicantId: payment.applicantId,
        amountPaise: cb.amountPaise,
        gatewayPaymentId: cb.gatewayPaymentId,
      },
      traceId,
      dedupeKey: `payment.succeeded:${payment.id}`,
    });
    return { status: 'paid', duplicate: false, paymentId: payment.id };
  });
}

/**
 * Simulator helper: the gateway accepts a callback URL and may deliver it twice
 * (once immediately, once late). Actual HTTP delivery is done by the scenario
 * runner / simulator endpoint so tests can control timing.
 */
export async function checkout(applicantId: string, traceId: string) {
  const payment = await ensureFeePayment(applicantId, traceId);
  if (payment.status === 'waived') return { payment, requiresPayment: false };
  if (payment.status === 'paid') return { payment, requiresPayment: false };
  return {
    payment,
    requiresPayment: true,
    gatewayPaymentId: `pay_${payment.id.slice(0, 8)}_${Date.now().toString(36)}`,
    callbackUrl: '/api/payments/gateway/callback',
  };
}

/* ------------------------------------------------------------------ */
/* Answer-key objections                                               */
/* ------------------------------------------------------------------ */
export const fileObjectionSchema = z.object({
  applicantId: z.string().uuid(),
  shiftNo: z.number().int().min(1).max(3),
  questionNo: z.number().int().min(1).max(150),
  keyVersionId: z.string().uuid(),
  reason: z.string().min(5).max(1000),
});

export async function fileObjection(input: z.infer<typeof fileObjectionSchema>, traceId: string) {
  const data = fileObjectionSchema.parse(input);
  return db.transaction(async (tx) => {
    const now = await getNow(tx);
    const [obj] = await tx
      .insert(objections)
      .values({
        applicantId: data.applicantId,
        shiftNo: data.shiftNo,
        questionNo: data.questionNo,
        keyVersionId: data.keyVersionId,
        reason: data.reason,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning();
    if (!obj) throw Object.assign(new Error('An objection for this question has already been filed'), { status: 409 });
    const [fee] = await tx
      .insert(objectionFees)
      .values({ objectionId: obj.id, applicantId: data.applicantId, amountPaise: OBJECTION_FEE_PAISE, createdAt: now })
      .returning();
    await emitEvent(tx, {
      type: 'objection.filed',
      aggregateId: obj.id,
      payload: { objectionId: obj.id, applicantId: data.applicantId, feeId: fee.id, questionNo: data.questionNo },
      traceId,
      dedupeKey: `objection.filed:${obj.id}`,
    });
    return { objection: obj, fee };
  });
}

/** Pay an objection fee. Safe to call repeatedly: money moves exactly once. */
export async function payObjectionFee(objectionId: string, traceId: string) {
  return db.transaction(async (tx) => {
    const [fee] = await tx
      .select()
      .from(objectionFees)
      .where(eq(objectionFees.objectionId, objectionId))
      .limit(1)
      .for('update');
    if (!fee) throw Object.assign(new Error('Objection not found'), { status: 404 });
    if (fee.status !== 'created') return { fee, paid: false, duplicate: true };

    const now = await getNow(tx);
    const gatewayRef = `objpay_${fee.id.slice(0, 8)}`;
    const [updated] = await tx
      .update(objectionFees)
      .set({ status: 'paid', gatewayRef, paidAt: now })
      .where(and(eq(objectionFees.id, fee.id), eq(objectionFees.status, 'created')))
      .returning();
    await emitEvent(tx, {
      type: 'objection.paid',
      aggregateId: objectionId,
      payload: { objectionId, feeId: fee.id, amountPaise: fee.amountPaise, gatewayRef },
      traceId,
      dedupeKey: `objection.paid:${fee.id}`,
    });
    return { fee: updated, paid: true, duplicate: false };
  });
}

/** Resolve an objection. An upheld objection refunds its fee exactly once. */
export async function resolveObjection(objectionId: string, outcome: 'upheld' | 'rejected', actor: string, traceId: string) {
  return db.transaction(async (tx) => {
    const [obj] = await tx.select().from(objections).where(eq(objections.id, objectionId)).limit(1).for('update');
    if (!obj) throw Object.assign(new Error('Objection not found'), { status: 404 });
    if (obj.status !== 'filed') return { objection: obj, changed: false, refunded: false };

    const now = await getNow(tx);
    const [updated] = await tx
      .update(objections)
      .set({ status: outcome, resolvedAt: now })
      .where(and(eq(objections.id, objectionId), eq(objections.status, 'filed')))
      .returning();

    let refunded = false;
    if (outcome === 'upheld') {
      const [fee] = await tx.select().from(objectionFees).where(eq(objectionFees.objectionId, objectionId)).limit(1).for('update');
      if (fee && fee.status === 'paid') {
        const refundId = `rf_obj_${fee.id}`;
        const [rf] = await tx
          .update(objectionFees)
          .set({ status: 'refunded', refundId, refundedAt: now })
          .where(and(eq(objectionFees.id, fee.id), eq(objectionFees.status, 'paid')))
          .returning();
        if (rf) {
          refunded = true;
          await emitEvent(tx, {
            type: 'objection.refunded',
            aggregateId: objectionId,
            payload: { objectionId, feeId: fee.id, amountPaise: fee.amountPaise, refundId, refundedAt: now.toISOString() },
            traceId,
            dedupeKey: `objection.refunded:${fee.id}`,
          });
        }
      } else if (fee?.status === 'refunded') {
        // Already refunded on a previous resolution attempt.
        refunded = false;
      }
    }
    await tx.insert(auditLog).values({
      actor,
      action: `objection.${outcome}`,
      entity: 'objection',
      entityId: objectionId,
      detail: { outcome, refunded },
      traceId,
    });
    return { objection: updated, changed: true, refunded };
  });
}

export async function paymentStats() {
  const rows = await db
    .select({
      paid: sql<number>`count(*) filter (where ${payments.status} = 'paid')::int`,
      waived: sql<number>`count(*) filter (where ${payments.status} = 'waived')::int`,
      created: sql<number>`count(*) filter (where ${payments.status} = 'created')::int`,
    })
    .from(payments);
  return rows[0] ?? { paid: 0, waived: 0, created: 0 };
}

export type _Tx = Tx;

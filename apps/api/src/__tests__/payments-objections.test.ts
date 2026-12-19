import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { db, pool } from '../platform/db.js';
import { closeQueues } from '../platform/queues.js';
import { checkout, ensureFeePayment, fileObjection, handleGatewayCallback, payObjectionFee, resolveObjection } from '../services/payments.js';
import { addApplicant, resetDb } from '../test/helpers.js';

afterAll(async () => {
  await closeQueues();
  await pool.end();
});

beforeEach(async () => {
  await resetDb();
});

describe('Scenario 2 — payment callback exactly-once', () => {
  it('applies a success callback once even when the gateway retries it hours later', async () => {
    const applicant = await addApplicant();
    await ensureFeePayment(applicant.id, 'tr_test');
    const first = await handleGatewayCallback(
      {
        eventId: 'gw_evt_1',
        gatewayPaymentId: 'gw_pay_1',
        applicantId: applicant.id,
        status: 'success',
        amountPaise: 50000,
      },
      'tr_test',
    );
    expect(first.status).toBe('paid');
    expect(first.duplicate).toBe(false);

    // Exact retry of the same event id.
    const retry = await handleGatewayCallback(
      {
        eventId: 'gw_evt_1',
        gatewayPaymentId: 'gw_pay_1',
        applicantId: applicant.id,
        status: 'success',
        amountPaise: 50000,
      },
      'tr_test',
    );
    expect(retry.duplicate).toBe(true);

    // A different callback event for the same already-paid order.
    const late = await handleGatewayCallback(
      {
        eventId: 'gw_evt_2',
        gatewayPaymentId: 'gw_pay_1',
        applicantId: applicant.id,
        status: 'success',
        amountPaise: 50000,
      },
      'tr_test',
    );
    expect(late.duplicate).toBe(true);
    expect(late.status).toBe('duplicate');

    const [payment] = await db.execute(sql`select status, paid_at, gateway_payment_id from payments where applicant_id = ${applicant.id}`).then((r) => r.rows as Array<{ status: string; paid_at: string; gateway_payment_id: string }>);
    expect(payment!.status).toBe('paid');
    expect(payment!.gateway_payment_id).toBe('gw_pay_1');

    const events = await db.execute(sql`select count(*)::int as n from outbox where event_type = 'payment.succeeded'`);
    expect((events.rows[0] as { n: number }).n).toBe(1);
  });

  it('does not mark paid on amount mismatch, then accepts the correct callback', async () => {
    const applicant = await addApplicant();
    const checkoutData = await checkout(applicant.id, 'tr_test');
    expect(checkoutData.requiresPayment).toBe(true);
    if (!checkoutData.requiresPayment) throw new Error('expected payment');

    const mismatch = await handleGatewayCallback(
      {
        eventId: 'gw_evt_mismatch',
        gatewayPaymentId: checkoutData.gatewayPaymentId,
        applicantId: applicant.id,
        status: 'success',
        amountPaise: 100,
      },
      'tr_test',
    );
    expect(mismatch.status).toBe('amount_mismatch');

    const rows = await db.execute(sql`select status from payments where applicant_id = ${applicant.id}`);
    expect((rows.rows[0] as { status: string }).status).toBe('created');

    const ok = await handleGatewayCallback(
      {
        eventId: 'gw_evt_correct',
        gatewayPaymentId: checkoutData.gatewayPaymentId,
        applicantId: applicant.id,
        status: 'success',
        amountPaise: 50000,
      },
      'tr_test',
    );
    expect(ok.status).toBe('paid');
  });

  it('records a second, different charge for finance without counting it as a second payment', async () => {
    const applicant = await addApplicant();
    await ensureFeePayment(applicant.id, 'tr_test');
    await handleGatewayCallback(
      { eventId: 'gw_evt_a', gatewayPaymentId: 'gw_pay_a', applicantId: applicant.id, status: 'success', amountPaise: 50000 },
      'tr_test',
    );
    const secondCharge = await handleGatewayCallback(
      { eventId: 'gw_evt_b', gatewayPaymentId: 'gw_pay_b', applicantId: applicant.id, status: 'success', amountPaise: 50000 },
      'tr_test',
    );
    expect(secondCharge.status).toBe('already_paid');
    expect(secondCharge.duplicate).toBe(true);
    const audits = await db.execute(sql`select count(*)::int as n from audit_log where action = 'payment.duplicate_charge_detected'`);
    expect((audits.rows[0] as { n: number }).n).toBe(1);
    const paid = await db.execute(sql`select count(*)::int as n from payments where applicant_id = ${applicant.id} and status = 'paid'`);
    expect((paid.rows[0] as { n: number }).n).toBe(1);
  });

  it('waives the fee for eligible applicants and never asks them to pay', async () => {
    const applicant = await addApplicant({ feeWaived: true });
    const payment = await ensureFeePayment(applicant.id, 'tr_test');
    expect(payment.status).toBe('waived');
    const again = await ensureFeePayment(applicant.id, 'tr_test');
    expect(again.id).toBe(payment.id);
    const res = await checkout(applicant.id, 'tr_test');
    expect(res.requiresPayment).toBe(false);
  });
});

describe('Scenario 13 — answer-key objections and fee refund exactly once', () => {
  const key = randomUUID();

  it('rejects duplicate objections for the same question, refunds once on upheld, never on rejected', async () => {
    const applicant = await addApplicant();
    const { objection, fee } = await fileObjection(
      { applicantId: applicant.id, shiftNo: 1, questionNo: 12, keyVersionId: key, reason: 'Two options are equally defensible.' },
      'tr_test',
    );
    expect(fee.status).toBe('created');
    await expect(
      fileObjection({ applicantId: applicant.id, shiftNo: 1, questionNo: 12, keyVersionId: key, reason: 'Filing it again' }, 'tr_test'),
    ).rejects.toMatchObject({ status: 409 });

    // Paying twice moves money once.
    const pay1 = await payObjectionFee(objection.id, 'tr_test');
    expect(pay1.paid).toBe(true);
    const pay2 = await payObjectionFee(objection.id, 'tr_test');
    expect(pay2.paid).toBe(false);
    expect(pay2.duplicate).toBe(true);

    // Uphold → fee refunded once; resolving again is a no-op.
    const resolved = await resolveObjection(objection.id, 'upheld', 'controller', 'tr_test');
    expect(resolved.changed).toBe(true);
    expect(resolved.refunded).toBe(true);
    const again = await resolveObjection(objection.id, 'upheld', 'controller', 'tr_test');
    expect(again.changed).toBe(false);
    expect(again.refunded).toBe(false);
    const feeRow = await db.execute(sql`select status, refund_id from objection_fees where objection_id = ${objection.id}`);
    expect((feeRow.rows[0] as { status: string; refund_id: string }).status).toBe('refunded');
    const refundEvents = await db.execute(sql`select count(*)::int as n from outbox where event_type = 'objection.refunded'`);
    expect((refundEvents.rows[0] as { n: number }).n).toBe(1);
  });

  it('does not refund when the objection is rejected', async () => {
    const applicant = await addApplicant();
    const { objection } = await fileObjection(
      { applicantId: applicant.id, shiftNo: 2, questionNo: 5, keyVersionId: key, reason: 'I think option C is also correct.' },
      'tr_test',
    );
    await payObjectionFee(objection.id, 'tr_test');
    const rejected = await resolveObjection(objection.id, 'rejected', 'controller', 'tr_test');
    expect(rejected.changed).toBe(true);
    expect(rejected.refunded).toBe(false);
    const row = await db.execute(sql`select status, refund_id from objection_fees where objection_id = ${objection.id}`);
    expect((row.rows[0] as { status: string; refund_id: string | null }).status).toBe('paid');
    expect((row.rows[0] as { status: string; refund_id: string | null }).refund_id).toBeNull();
  });
});

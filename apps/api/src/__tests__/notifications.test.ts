import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { db, pool } from '../platform/db.js';
import { closeQueues } from '../platform/queues.js';
import { setClock } from '../platform/clock.js';
import {
  createNotification,
  dispatchNotification,
  reconcileNotifications,
  verifyNotificationCoverage,
} from '../services/notifications.js';
import { setSimValue } from '../services/simulator.js';
import { addApplicant, resetDb } from '../test/helpers.js';

const T0 = new Date('2027-01-21T10:00:00.000Z');

afterAll(async () => {
  await closeQueues();
  await pool.end();
});

beforeEach(async () => {
  await resetDb();
});

describe('Scenario 9 — notification channel fallback reaches each candidate once', () => {
  it('falls back SMS → WhatsApp → delivery exactly once when the SMS vendor silently drops', async () => {
    const applicant = await addApplicant({ name: 'Fallback Candidate' });
    await setSimValue('sms.dropRate', 1);
    await setSimValue('whatsapp.dropRate', 0);
    await setSimValue('sms.receiptDelayMs', 50);
    await setSimValue('whatsapp.receiptDelayMs', 50);
    await setClock(T0);

    const smsId = await db.transaction((tx) =>
      createNotification(tx, {
        applicantId: applicant.id,
        channel: 'sms',
        template: 'result_published',
        eventKey: 'result:1',
        payload: { revisionNo: 1 },
      }),
    );
    expect(smsId).toBeTruthy();

    // Same event again: unique (applicant, channel, eventKey) prevents a duplicate row.
    const duplicate = await db.transaction((tx) =>
      createNotification(tx, {
        applicantId: applicant.id,
        channel: 'sms',
        template: 'result_published',
        eventKey: 'result:1',
        payload: { revisionNo: 1 },
      }),
    );
    expect(duplicate).toBeNull();

    const sentSms = await dispatchNotification(smsId!, 'tr_test');
    expect(sentSms.status).toBe('sent');
    const smsRow = await db.execute(sql`select status, provider_message_id from notifications where id = ${smsId}`);
    expect((smsRow.rows[0] as { status: string }).status).toBe('sent');

    // Receipt delay not elapsed yet: nothing is failed.
    const early = await reconcileNotifications('tr_test');
    expect(early.fallbackQueued).toBe(0);

    // After the receipt window, missing receipt marks SMS failed and queues WhatsApp once.
    await setClock(new Date(T0.getTime() + 1000));
    const rec1 = await reconcileNotifications('tr_test');
    expect(rec1.fallbackQueued).toBe(1);
    const wa = await db.execute(sql`select id, status, channel from notifications where applicant_id = ${applicant.id} and channel = 'whatsapp'`);
    expect(wa.rows.length).toBe(1);
    const waRow = wa.rows[0] as { id: string; status: string; channel: string };
    expect(waRow.status).toBe('queued');

    // Re-running reconciliation before the WhatsApp attempt must not create another row.
    const recDup = await reconcileNotifications('tr_test');
    expect(recDup.fallbackQueued).toBe(0);
    const waCount = await db.execute(sql`select count(*)::int as n from notifications where applicant_id = ${applicant.id} and channel = 'whatsapp'`);
    expect((waCount.rows[0] as { n: number }).n).toBe(1);

    const sentWa = await dispatchNotification(waRow.id, 'tr_test');
    expect(sentWa.status).toBe('sent');
    await setClock(new Date(T0.getTime() + 5000));
    const rec2 = await reconcileNotifications('tr_test');
    expect(rec2.delivered).toBeGreaterThanOrEqual(1);
    const delivered = await db.execute(sql`select channel, status from notifications where applicant_id = ${applicant.id} order by channel`);
    expect(delivered.rows).toEqual([
      { channel: 'sms', status: 'failed' },
      { channel: 'whatsapp', status: 'delivered' },
    ]);

    // Re-delivering an already delivered event is a no-op (at most once).
    const again = await reconcileNotifications('tr_test');
    expect(again.fallbackQueued).toBe(0);
    expect(again.delivered).toBe(0);

    const coverage = await verifyNotificationCoverage('result:1');
    expect(coverage).toMatchObject({ totalRows: 2, applicantsWithNotification: 1, reached: 1, duplicateChannels: 0 });
  });

  it('falls back WhatsApp → email when WhatsApp is dropped', async () => {
    const applicant = await addApplicant();
    await setSimValue('whatsapp.dropRate', 1);
    await setSimValue('whatsapp.receiptDelayMs', 20);
    await setClock(T0);
    const waId = await db.transaction((tx) =>
      createNotification(tx, {
        applicantId: applicant.id,
        channel: 'whatsapp',
        template: 'admit_card_ready',
        eventKey: 'admit:1',
        payload: {},
      }),
    );
    await dispatchNotification(waId!, 'tr_test');
    await setClock(new Date(T0.getTime() + 1000));
    const rec = await reconcileNotifications('tr_test');
    expect(rec.fallbackQueued).toBe(1);
    const email = await db.execute(sql`select id, status from notifications where applicant_id = ${applicant.id} and channel = 'email'`);
    expect(email.rows.length).toBe(1);
    await dispatchNotification((email.rows[0] as { id: string }).id, 'tr_test');
    const done = await db.execute(sql`select status from notifications where id = ${(email.rows[0] as { id: string }).id}`);
    expect((done.rows[0] as { status: string }).status).toBe('delivered');
  });
});

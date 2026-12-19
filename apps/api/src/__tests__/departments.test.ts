import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { createApp } from '../app.js';
import { db, pool } from '../platform/db.js';
import { closeQueues } from '../platform/queues.js';
import { signPayload } from '../platform/auth.js';
import { deliverDepartmentNotification, receiveDepartmentWebhook, setDepartmentDown } from '../services/departments.js';
import { setSimValue } from '../services/simulator.js';
import { addDepartment, resetDb } from '../test/helpers.js';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

beforeEach(async () => {
  await resetDb();
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closeQueues();
  await pool.end();
});

async function addDelivery(departmentId: string, eventKey: string) {
  const rows = await db.execute(sql`
    insert into department_deliveries (department_id, event_key, event_type, payload, status, attempts, next_attempt_at)
    values (${departmentId}, ${eventKey}, 'result.merit_list', ${JSON.stringify({
      revisionNo: 1,
      candidates: [{ applicationNo: 'AP-26-000001', rank: 1 }],
      changes: [],
    })}::jsonb, 'pending', 0, now())
    returning id
  `);
  return (rows.rows[0] as { id: string }).id;
}

describe('Scenario 6/11 — signed department webhooks with retry and outage handling', () => {
  it('retries with growing backoff while the department is down, then delivers a signed payload once', async () => {
    await setSimValue('dept.retryBaseMs', 1000);
    await setSimValue('dept.retryMaxMs', 60_000);
    const dept = await addDepartment('TEST', 'Test Department', ['Junior Assistant'], `${baseUrl}/api/sim/departments/TEST/webhook`, 'top-secret');
    const deliveryId = await addDelivery(dept.id, 'result:1:merit_list');

    await setDepartmentDown('TEST', true);
    const firstTry = await deliverDepartmentNotification(deliveryId, 'tr_test');
    expect(firstTry.delivered).toBe(false);
    expect(firstTry.retryInMs).toBeGreaterThan(0);
    const r1 = firstTry.retryInMs!;

    const secondTry = await deliverDepartmentNotification(deliveryId, 'tr_test');
    expect(secondTry.delivered).toBe(false);
    // Exponential backoff: second failure waits strictly longer than the first.
    expect(secondTry.retryInMs!).toBeGreaterThan(r1);

    const pending = await db.execute(sql`select status, attempts, last_error from department_deliveries where id = ${deliveryId}`);
    expect((pending.rows[0] as { status: string }).status).toBe('pending');
    expect((pending.rows[0] as { attempts: number }).attempts).toBe(2);
    expect((pending.rows[0] as { last_error: string }).last_error).toMatch(/down/i);

    // Department comes back: next attempt succeeds and the receiver verifies HMAC.
    await setDepartmentDown('TEST', false);
    const ok = await deliverDepartmentNotification(deliveryId, 'tr_test');
    expect(ok.delivered).toBe(true);
    const done = await db.execute(sql`select status, attempts, delivered_at from department_deliveries where id = ${deliveryId}`);
    expect((done.rows[0] as { status: string; delivered_at: string | null }).status).toBe('delivered');
    expect((done.rows[0] as { status: string; attempts: number }).attempts).toBe(3);
    expect((done.rows[0] as { status: string; delivered_at: string | null }).delivered_at).not.toBeNull();

    const audit = await db.execute(sql`select detail from audit_log where action = 'department.webhook_received'`);
    expect(audit.rows.length).toBe(1);
    expect((audit.rows[0] as { detail: { signatureVerified: boolean; candidates: number } }).detail).toMatchObject({
      signatureVerified: true,
      candidates: 1,
    });

    // Delivering an already-delivered notification is a no-op.
    const again = await deliverDepartmentNotification(deliveryId, 'tr_test');
    expect(again).toMatchObject({ skipped: true, delivered: true });
    const auditCount = await db.execute(sql`select count(*)::int as n from audit_log where action = 'department.webhook_received'`);
    expect((auditCount.rows[0] as { n: number }).n).toBe(1);
  });

  it('rejects webhooks whose HMAC signature does not match the body and accepts a freshly signed one', async () => {
    await addDepartment('TEST', 'Test Department', ['Junior Assistant'], `${baseUrl}/api/sim/departments/TEST/webhook`, 'top-secret');
    const body = JSON.stringify({ revisionNo: 3, candidates: [], changes: [] });

    const tampered = await fetch(`${baseUrl}/api/sim/departments/TEST/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-parikshahub-signature': `sha256=${signPayload(body + ' ', 'top-secret')}` },
      body,
    });
    expect(tampered.status).toBe(401);

    const unsigned = await receiveDepartmentWebhook('TEST', body, undefined, 'tr_test');
    expect(unsigned.status).toBe(401);

    const valid = await fetch(`${baseUrl}/api/sim/departments/TEST/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-parikshahub-signature': `sha256=${signPayload(body, 'top-secret')}` },
      body,
    });
    expect(valid.status).toBe(200);
    const json = (await valid.json()) as { received: boolean; revisionNo: number };
    expect(json).toMatchObject({ received: true, revisionNo: 3 });
  });
});

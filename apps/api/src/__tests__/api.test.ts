import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { createApp } from '../app.js';
import { db, pool } from '../platform/db.js';
import { closeQueues } from '../platform/queues.js';
import { resetDb } from '../test/helpers.js';

const app = createApp();

beforeEach(async () => {
  await resetDb();
});

afterAll(async () => {
  await closeQueues();
  await pool.end();
});

async function login(username: string, password: string) {
  const res = await request(app).post('/api/auth/login').send({ username, password });
  return res;
}

describe('HTTP API contract, auth and validation', () => {
  it('reports health and echoes a caller supplied trace id', async () => {
    const res = await request(app).get('/api/health').set('x-trace-id', 'trace-smoke-123');
    expect(res.status).toBe(200);
    expect(res.headers['x-trace-id']).toBe('trace-smoke-123');
    expect(res.body.ok).toBe(true);
    expect(res.body.checks).toMatchObject({ postgres: true, redis: true, rabbitmq: true });
  });

  it('rejects unauthenticated and wrong-role staff calls, and enforces role permissions', async () => {
    expect((await request(app).get('/api/overview')).status).toBe(401);

    const finance = await login('finance', 'pariksha-finance');
    expect(finance.status).toBe(200);
    expect(finance.body.user.role).toBe('finance');
    const token = finance.body.token as string;

    // finance sees the overview and payment stats...
    expect((await request(app).get('/api/overview').set('authorization', `Bearer ${token}`)).status).toBe(200);
    expect((await request(app).get('/api/payments/stats').set('authorization', `Bearer ${token}`)).status).toBe(200);
    // ...but may not run allocation or revise answer keys.
    const alloc = await request(app).post('/api/allocation/run').set('authorization', `Bearer ${token}`).send({});
    expect(alloc.status).toBe(403);
    const revise = await request(app).post('/api/admin/keys/revise').set('authorization', `Bearer ${token}`).send({});
    expect(revise.status).toBe(403);

    const bad = await login('admin', 'wrong-password');
    expect(bad.status).toBe(401);
    const forged = await request(app).get('/api/auth/me').set('authorization', 'Bearer not-a-token');
    expect(forged.status).toBe(401);
  });

  it('validates bodies with 400 and creates + lists a candidate', async () => {
    const admin = (await login('admin', 'pariksha-admin')).body.token as string;
    const h = { authorization: `Bearer ${admin}` };

    const invalid = await request(app).post('/api/candidates').set(h).send({ name: 'X' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toBe('validation');

    const payload = {
      name: 'Smoke Test Candidate',
      email: 'smoke.candidate@example.test',
      mobile: '9876501234',
      dob: '1996-04-12',
      district: 'Vijayawada',
      postName: 'Junior Assistant',
      preferences: ['Vijayawada', 'Guntur', 'Kurnool'],
      accessibleSeat: false,
    };
    const created = await request(app).post('/api/candidates').set(h).send(payload);
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    expect(created.body.applicationNo).toMatch(/^AP-26-/);

    const list = await request(app).get('/api/candidates?search=Smoke').set(h);
    expect(list.status).toBe(200);
    expect(list.body.records.some((c: { id: string }) => c.id === id)).toBe(true);

    const profile = await request(app).get(`/api/candidates/${id}`).set(h);
    expect(profile.status).toBe(200);
    expect(profile.body.applicant.name).toBe('Smoke Test Candidate');

    // Route-level validation on allocation cancel.
    const cancel = await request(app).post('/api/allocation/cancel').set(h).send({});
    expect(cancel.status).toBe(400);
  });

  it('serves the candidate portal without leaking results before publication', async () => {
    const admin = (await login('admin', 'pariksha-admin')).body.token as string;
    const h = { authorization: `Bearer ${admin}` };
    const created = await request(app).post('/api/candidates').set(h).send({
      name: 'Portal Candidate',
      email: 'portal.candidate@example.test',
      mobile: '9876505678',
      dob: '1993-07-21',
      district: 'Guntur',
      postName: 'Junior Assistant',
      preferences: ['Guntur', 'Vijayawada', 'Kurnool'],
    });
    const applicationNo = created.body.applicationNo as string;
    const dob = '1993-07-21';

    const wrong = await request(app).post('/api/candidate/login').send({ applicationNo, dob: '1900-01-01' });
    expect(wrong.status).toBe(401);
    const ok = await request(app).post('/api/candidate/login').send({ applicationNo, dob });
    expect(ok.status).toBe(200);
    expect(ok.body.user.role).toBe('candidate');

    const result = await request(app).get('/api/candidate/result').query({ applicationNo, dob });
    expect(result.status).toBe(200);
    expect(result.body.status).toBe('not_published');
    const wrongDob = await request(app).get('/api/candidate/result').query({ applicationNo, dob: '1900-01-01' });
    expect(wrongDob.body.status).toBe('invalid_credentials');

    const card = await request(app).get('/api/candidate/admit-card').query({ applicationNo, dob });
    expect(card.status).toBe(200);
    expect(card.body.card).toBeNull();
    const pdf = await request(app).get('/api/candidate/admit-card/pdf').query({ applicationNo, dob });
    expect(pdf.status).toBe(404);
    const missing = await request(app).get('/api/candidate/admit-card').query({ applicationNo: 'NOPE', dob });
    expect(missing.status).toBe(404);
  });

  it('lets the admin clock be set and reports it through /api/admin/clock', async () => {
    const admin = (await login('admin', 'pariksha-admin')).body.token as string;
    const h = { authorization: `Bearer ${admin}` };
    const set = await request(app).post('/api/admin/clock').set(h).send({ now: '2027-02-01T10:00:00.000Z' });
    expect(set.status).toBe(200);
    const clock = await request(app).get('/api/admin/clock').set(h);
    expect(clock.status).toBe(200);
    expect(new Date(clock.body.now).toISOString()).toBe('2027-02-01T10:00:00.000Z');
    const reset = await request(app).post('/api/admin/clock').set(h).send({ now: null });
    expect(reset.status).toBe(200);
    const bad = await request(app).post('/api/admin/clock').set(h).send({ now: 'not-a-date' });
    expect(bad.status).toBe(400);
  });
});

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import cors from 'cors';
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { and, desc, eq, sql } from 'drizzle-orm';
import { ZodError } from 'zod';
import {
  admitCardBatches,
  applicants,
  auditLog,
  outbox,
  payments,
  processedEvents,
  resultRevisions,
  scores,
  sheets,
} from './db/schema.js';
import { db, pool } from './platform/db.js';
import { env } from './platform/env.js';
import { logger } from './platform/logger.js';
import { redisPing, closeRedis } from './platform/redis.js';
import { emitEvent, rabbitHealthy, startOutboxPublisher, publishOutboxBatch } from './platform/events.js';
import { closeQueues } from './platform/queues.js';
import { DEMO_USERS, optionalAuth, requireAuth, requireRole, signToken, traceMiddleware, verifyToken } from './platform/auth.js';
import { getNow, setClock } from './platform/clock.js';
import {
  createApplicant,
  getApplicantProfile,
  listCandidates,
  overviewStats,
  updateApplicantPhoto,
} from './services/applications.js';
import {
  checkout,
  fileObjection,
  handleGatewayCallback,
  payObjectionFee,
  paymentStats,
  resolveObjection,
} from './services/payments.js';
import { allocationOverview, cancelCentreShift, latestRun, runAllocation, updateShiftCapacity } from './services/allocation.js';
import {
  admitCardStats,
  dispatchAdmitBatch,
  generateCardForApplicant,
  getActiveCardPdf,
  getAdmitCardStatus,
  getBatch,
  requestBulkAdmitCards,
  requestReissue,
  verifyCardByToken,
} from './services/admit-cards.js';
import { getIngestionBatch, ingestHubChunk } from './services/scanning.js';
import {
  finaliseKey,
  getAnswerKeys,
  manualReviewSchema,
  normaliseScores,
  recordAttendance,
  reviseAnswerKey,
  scoreOverview,
  submitManualReview,
} from './services/scoring.js';
import {
  currentPublishedRevision,
  getCandidateResult,
  getCandidateResultHistory,
  getRevisionEntries,
  listRevisions,
  nextAnnouncedRevision,
  publicationGate,
  publishDueRevisions,
  publishRevision,
  rebuildPublishedMeritList,
  resultStats,
  scheduleResultRevision,
} from './services/results.js';
import { listDepartments, departmentStats, receiveDepartmentWebhook, setDepartmentDown } from './services/departments.js';
import { getNotificationsForApplicant, notificationStats, verifyNotificationCoverage } from './services/notifications.js';
import { getAllSimConfig, setSimValue } from './services/simulator.js';
import { startWorkers, stopWorkers } from './services/workers.js';

const ah =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };

function actor(req: Request) {
  return req.user ? `${req.user.role}:${req.user.name}` : 'anonymous';
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(cors());
  app.use(
    express.json({
      limit: '8mb',
      verify: (req, _res, buf) => {
        (req as Request).rawBody = buf.toString('utf8');
      },
    }),
  );
  app.use(traceMiddleware);
  app.use(optionalAuth);

  /* ----------------------------- health ----------------------------- */
  app.get('/api/health', ah(async (_req, res) => {
    const checks: Record<string, boolean> = {};
    try {
      await pool.query('select 1');
      checks.postgres = true;
    } catch {
      checks.postgres = false;
    }
    checks.redis = await redisPing();
    checks.rabbitmq = await rabbitHealthy();
    checks.objectStorage = Boolean(env.S3_ENDPOINT) || env.NODE_ENV !== 'production';
    const ok = checks.postgres && checks.redis && checks.rabbitmq;
    res.status(ok ? 200 : 503).json({ ok, checks, time: await getNow(), traceId: _req.traceId });
  }));

  app.get('/api/meta', ah(async (_req, res) => {
    res.json({
      name: 'ParikshaHub',
      board: 'Saptagiri State Recruitment Board (fictional)',
      cycle: 'Recruitment 2026–27',
      demoData: true,
      latestAllocationRun: await latestRun(),
      publishedRevision: await currentPublishedRevision(),
      scheduledRevision: await nextAnnouncedRevision(),
    });
  }));

  /* ------------------------------ auth ------------------------------ */
  app.post('/api/auth/login', ah(async (req, res) => {
    const { username, password } = req.body ?? {};
    const found = DEMO_USERS.find((u) => u.username === username && u.password === password);
    if (found) {
      res.json({ token: signToken(found.user), user: found.user });
      return;
    }
    // Candidate login: username is application number, password is date of birth.
    const DOB_RE = /^\d{4}-\d{2}-\d{2}$/;
    if (typeof username === 'string' && typeof password === 'string' && DOB_RE.test(password)) {
      const [a] = await pool
        .query('select id, application_no, name, dob from applicants where application_no = $1 and dob = $2 limit 1', [username, password])
        .then((r) => r.rows as Array<{ id: string; application_no: string; name: string; dob: string }>);
      if (a) {
        const user = { sub: a.id, role: 'candidate' as const, name: a.name, applicantId: a.id };
        res.json({ token: signToken(user), user });
        return;
      }
    }
    res.status(401).json({ error: 'invalid_credentials', message: 'Invalid username or password' });
  }));

  app.get('/api/auth/me', requireAuth, (req, res) => res.json({ user: req.user }));

  /* ------------------------- candidate portal ----------------------- */
  app.post('/api/candidate/login', ah(async (req, res) => {
    const { applicationNo, dob } = req.body ?? {};
    if (typeof dob !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
      res.status(401).json({ error: 'invalid_credentials', message: 'Application number and date of birth do not match' });
      return;
    }
    const [a] = await pool
      .query('select id, name from applicants where application_no = $1 and dob = $2 limit 1', [String(applicationNo ?? ''), dob])
      .then((r) => r.rows as Array<{ id: string; name: string }>);
    if (!a) {
      res.status(401).json({ error: 'invalid_credentials', message: 'Application number and date of birth do not match' });
      return;
    }
    const user = { sub: a.id, role: 'candidate' as const, name: a.name, applicantId: a.id };
    res.json({ token: signToken(user), user });
  }));

  app.get('/api/candidate/admit-card', ah(async (req, res) => {
    const status = await getAdmitCardStatus(String(req.query.applicationNo ?? ''), String(req.query.dob ?? ''));
    if (!status) {
      res.status(404).json({ error: 'not_found', message: 'No application matches that number and date of birth' });
      return;
    }
    res.json({ demoData: true, ...status });
  }));

  app.get('/api/candidate/admit-card/pdf', ah(async (req, res) => {
    const appNo = String(req.query.applicationNo ?? '');
    const dob = String(req.query.dob ?? '');
    const result = await getActiveCardPdf(appNo, dob);
    if (!result) {
      res.status(404).json({ error: 'no_active_card', message: 'No active admit card. Check generation status or wait for reissue.' });
      return;
    }
    res.setHeader('content-type', 'application/pdf');
    res.setHeader('content-disposition', `attachment; filename="admit-card-${appNo}-v${result.card.version}.pdf"`);
    res.setHeader('x-admit-card-version', String(result.card.version));
    res.send(result.pdf);
  }));

  app.get('/api/candidate/result', ah(async (req, res) => {
    res.json(await getCandidateResult(String(req.query.applicationNo ?? ''), String(req.query.dob ?? '')));
  }));

  app.get('/api/candidate/result/history', ah(async (req, res) => {
    const data = await getCandidateResultHistory(String(req.query.applicationNo ?? ''), String(req.query.dob ?? ''));
    if (!data) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json(data);
  }));

  app.get('/api/candidate/notifications', ah(async (req, res) => {
    const rows = await getNotificationsForApplicant(String(req.query.applicationNo ?? ''), String(req.query.dob ?? ''));
    if (!rows) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json({ notifications: rows });
  }));

  app.get('/api/admit-cards/verify/:token', ah(async (req, res) => {
    res.json(await verifyCardByToken(String(req.params.token)));
  }));

  /* ------------------------- ops: overview -------------------------- */
  const staff = requireRole('admin', 'controller', 'finance', 'examiner');
  const ops = requireRole('admin', 'controller');
  const exam = requireRole('admin', 'controller', 'examiner');
  const money = requireRole('admin', 'finance', 'controller');

  app.get('/api/overview', staff, ah(async (_req, res) => {
    res.json({
      stats: await overviewStats(),
      allocation: await allocationOverview(),
      payments: await paymentStats(),
      admission: await admitCardStats(),
      scoring: await scoreOverview(),
      results: await resultStats(),
      notifications: await notificationStats(),
    });
  }));

  /* ---------------------- ops: candidates --------------------------- */
  app.get('/api/candidates', ops, ah(async (req, res) => {
    res.json(
      await listCandidates({
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        limit: req.query.limit ? Number(req.query.limit) : undefined,
        offset: req.query.offset ? Number(req.query.offset) : undefined,
      }),
    );
  }));

  app.post('/api/candidates', ops, ah(async (req, res) => {
    res.status(201).json(await createApplicant(req.body));
  }));

  app.get('/api/candidates/:id', ops, ah(async (req, res) => {
    const profile = await getApplicantProfile(String(req.params.id));
    if (!profile) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json(profile);
  }));

  app.post('/api/candidates/:id/photo', ops, ah(async (req, res) => {
    res.json(await updateApplicantPhoto(String(req.params.id), req.traceId));
  }));

  /* ------------------------ ops: payments --------------------------- */
  app.post('/api/payments/checkout', money, ah(async (req, res) => {
    res.json(await checkout(String(req.body?.applicantId ?? ''), req.traceId));
  }));

  // Gateway webhook. In production this is behind the gateway's signature; the
  // simulator calls it directly. Idempotency does not depend on the transport.
  app.post('/api/payments/gateway/callback', ah(async (req, res) => {
    res.json(await handleGatewayCallback(req.body, req.traceId));
  }));

  app.get('/api/payments/stats', money, ah(async (_req, res) => {
    const rows = await pool.query(
      `select p.status, count(*)::int as count from payments p group by p.status order by p.status`,
    );
    res.json({ totals: await paymentStats(), byStatus: rows.rows });
  }));

  // Fee ledger for the finance desk (the candidate ledger itself is ops-only).
  app.get('/api/payments', money, ah(async (_req, res) => {
    const rows = await pool.query(
      `select p.id, p.applicant_id, a.application_no, a.name, a.email, a.mobile, a.post_name, a.district,
              p.amount_paise, p.status, p.waived, p.gateway_payment_id, p.paid_at, p.refund_status, p.created_at, p.updated_at
       from payments p join applicants a on a.id = p.applicant_id
       order by p.updated_at desc, p.created_at desc limit 500`,
    );
    res.json({ payments: rows.rows });
  }));

  app.post('/api/objections', exam, ah(async (req, res) => {
    res.status(201).json(await fileObjection(req.body, req.traceId));
  }));

  app.post('/api/objections/:id/pay', money, ah(async (req, res) => {
    res.json(await payObjectionFee(String(req.params.id), req.traceId));
  }));

  app.post('/api/objections/:id/resolve', exam, ah(async (req, res) => {
    const outcome = req.body?.outcome === 'upheld' ? 'upheld' : 'rejected';
    res.json(await resolveObjection(String(req.params.id), outcome, actor(req), req.traceId));
  }));

  // Lightweight candidate picker for the examination desk (objection filing,
  // result queries) without exposing the full candidate ledger (ops-only).
  app.get('/api/admin/applicants/lookup', exam, ah(async (req, res) => {
    const search = String(req.query.search ?? '').trim();
    const like = `%${search.replace(/[%_]/g, '')}%`;
    const rows = await pool.query(
      `select id, application_no, name, email, district, post_name, dob
       from applicants
       ${search ? 'where application_no ilike $1 or name ilike $1 or email ilike $1 or mobile ilike $1' : ''}
       order by application_no asc
       limit 25`,
      search ? [like] : [],
    );
    res.json({ applicants: rows.rows });
  }));

  app.get('/api/objections', staff, ah(async (_req, res) => {
    const rows = await pool.query(
      `select o.id, o.applicant_id, a.name as applicant_name, a.application_no, o.shift_no, o.question_no, o.key_version_id,
              o.reason, o.status, o.created_at, f.status as fee_status, f.refund_id, f.amount_paise
       from objections o
       left join objection_fees f on f.objection_id = o.id
       left join applicants a on a.id = o.applicant_id
       order by o.created_at desc limit 200`,
    );
    res.json({ objections: rows.rows });
  }));

  /* ----------------------- ops: allocation -------------------------- */
  app.post('/api/allocation/run', ops, ah(async (req, res) => {
    res.json(await runAllocation(req.traceId, actor(req)));
  }));

  app.get('/api/allocation/overview', staff, ah(async (_req, res) => {
    res.json({ overview: await allocationOverview(), latestRun: await latestRun() });
  }));

  app.post('/api/allocation/cancel', ops, ah(async (req, res) => {
    const code = String(req.body?.centreCode ?? '');
    if (!code) {
      res.status(400).json({ error: 'validation', message: 'centreCode is required' });
      return;
    }
    res.json(await cancelCentreShift(code, req.traceId, actor(req)));
  }));

  app.post('/api/allocation/shifts/:id/capacity', ops, ah(async (req, res) => {
    res.json(
      await updateShiftCapacity(
        String(req.params.id),
        { capacity: req.body?.capacity, accessibleCapacity: req.body?.accessibleCapacity },
        req.traceId,
        actor(req),
      ),
    );
  }));

  /* ----------------------- ops: admit cards ------------------------- */
  app.post('/api/admit-cards/generate', ops, ah(async (req, res) => {
    res.status(202).json(await requestBulkAdmitCards(req.traceId, actor(req)));
  }));

  app.post('/api/admit-cards/reissue', ops, ah(async (req, res) => {
    const applicantId = String(req.body?.applicantId ?? '');
    if (!applicantId) {
      res.status(400).json({ error: 'validation', message: 'applicantId is required' });
      return;
    }
    res.status(202).json(await requestReissue(applicantId, String(req.body?.reason ?? 'manual_reissue'), req.traceId));
  }));

  app.get('/api/admit-cards/batches/:id', ops, ah(async (req, res) => {
    const batch = await getBatch(String(req.params.id));
    if (!batch) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json(batch);
  }));

  app.get('/api/admit-cards/stats', staff, ah(async (_req, res) => {
    res.json(await admitCardStats());
  }));

  // Internal/test helper to nudge a batch that an operator just created.
  app.post('/api/admit-cards/batches/:id/dispatch', ops, ah(async (req, res) => {
    await dispatchAdmitBatch(String(req.params.id), req.traceId);
    res.json({ dispatched: true });
  }));

  /* -------------------- hub ingestion + scoring --------------------- */
  app.post('/api/hubs/upload', ah(async (req, res) => {
    res.json(await ingestHubChunk(req.body, req.traceId));
  }));

  app.get('/api/hubs/batches/:batchId', ah(async (req, res) => {
    const batch = await getIngestionBatch(String(req.params.batchId));
    if (!batch) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json(batch);
  }));

  app.post('/api/attendance', ah(async (req, res) => {
    res.json(await recordAttendance(req.body));
  }));

  app.get('/api/admin/keys', exam, ah(async (_req, res) => {
    res.json({ keys: await getAnswerKeys() });
  }));

  app.post('/api/admin/keys/revise', exam, ah(async (req, res) => {
    res.status(201).json(await reviseAnswerKey(req.body, actor(req), req.traceId));
  }));

  app.post('/api/admin/keys/:shiftNo/finalise', exam, ah(async (req, res) => {
    res.json(await finaliseKey(Number(String(req.params.shiftNo)), actor(req), req.traceId));
  }));

  app.get('/api/admin/scoring/overview', staff, ah(async (_req, res) => {
    res.json(await scoreOverview());
  }));

  app.post('/api/admin/scoring/normalise', ops, ah(async (req, res) => {
    res.json(await normaliseScores(String(req.body?.reason ?? 'manual_normalisation'), req.traceId));
  }));

  app.post('/api/admin/sheets/:sheetId/review', exam, ah(async (req, res) => {
    const body = manualReviewSchema.parse(req.body);
    res.json(await submitManualReview(String(req.params.sheetId), body.responses, actor(req), req.traceId));
  }));

  // Sheet worklist for the scanning & scoring workspace.
  app.get('/api/admin/sheets', staff, ah(async (req, res) => {
    const status = typeof req.query.status === 'string' && req.query.status !== 'all' ? req.query.status : null;
    const rows = await pool.query(
      `select s.id, s.sheet_id, s.shift_no, s.status, s.machine_readable, s.hub_id, s.batch_id,
              s.applicant_id, a.name as applicant_name, a.application_no, s.created_at, s.updated_at,
              sc.raw_marks, sc.normalised_marks, sc.correct_count, sc.wrong_count, sc.blank_count, sc.status as score_status
       from sheets s
       join applicants a on a.id = s.applicant_id
       left join scores sc on sc.sheet_id = s.sheet_id
       ${status ? 'where s.status = $1' : ''}
       order by s.shift_no asc, s.sheet_id asc
       limit 1000`,
      status ? [status] : [],
    );
    res.json({ sheets: rows.rows });
  }));

  app.get('/api/admin/sheets/:sheetId', staff, ah(async (req, res) => {
    const rows = await pool.query(
      `select s.*, a.name as applicant_name, a.application_no from sheets s join applicants a on a.id = s.applicant_id where s.sheet_id = $1 limit 1`,
      [String(req.params.sheetId)],
    );
    if (!rows.rows[0]) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json({ sheet: rows.rows[0] });
  }));

  /* ------------------------ ops: results ---------------------------- */
  app.get('/api/admin/results/gate', ops, ah(async (_req, res) => {
    res.json(await publicationGate());
  }));

  app.get('/api/admin/results/stats', staff, ah(async (_req, res) => {
    res.json(await resultStats());
  }));

  app.get('/api/admin/results/revisions', staff, ah(async (_req, res) => {
    res.json({ revisions: await listRevisions() });
  }));

  app.post('/api/admin/results/revisions', ops, ah(async (req, res) => {
    res.status(201).json(
      await scheduleResultRevision(
        { announcedAt: String(req.body?.announcedAt ?? ''), reason: String(req.body?.reason ?? '') },
        actor(req),
        req.traceId,
      ),
    );
  }));

  app.get('/api/admin/results/revisions/:revisionNo/entries', staff, ah(async (req, res) => {
    const data = await getRevisionEntries(
      Number(String(req.params.revisionNo)),
      req.query.limit ? Number(req.query.limit) : 50,
      req.query.offset ? Number(req.query.offset) : 0,
    );
    if (!data) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json(data);
  }));

  app.post('/api/admin/results/publish-due', ops, ah(async (req, res) => {
    res.json({ results: await publishDueRevisions(req.traceId) });
  }));

  app.post('/api/admin/results/revisions/:revisionNo/publish', ops, ah(async (req, res) => {
    res.json(await publishRevision(Number(String(req.params.revisionNo)), req.traceId, actor(req)));
  }));

  app.post('/api/admin/results/revisions/:revisionNo/rebuild', ops, ah(async (req, res) => {
    res.json(await rebuildPublishedMeritList(Number(String(req.params.revisionNo)), req.traceId, actor(req)));
  }));

  /* -------------------- ops: notifications/depts -------------------- */
  app.get('/api/admin/notifications/stats', staff, ah(async (_req, res) => {
    res.json(await notificationStats());
  }));

  // Recent notification attempts with candidate identity for the delivery desk.
  app.get('/api/admin/notifications', staff, ah(async (req, res) => {
    const limit = Math.min(Number(req.query.limit ?? 100) || 100, 300);
    const rows = await pool.query(
      `select n.id, n.applicant_id, a.application_no, a.name as applicant_name, n.event_key, n.template, n.channel,
              n.status, n.created_at, n.sent_at, n.delivered_at, n.last_error
       from notifications n join applicants a on a.id = n.applicant_id
       order by n.created_at desc, a.application_no asc limit $1`,
      [limit],
    );
    res.json({ notifications: rows.rows });
  }));

  app.get('/api/admin/notifications/coverage', ops, ah(async (req, res) => {
    res.json(await verifyNotificationCoverage(String(req.query.eventKey ?? '')));
  }));

  app.get('/api/admin/departments', staff, ah(async (_req, res) => {
    res.json({ departments: await listDepartments() });
  }));

  app.get('/api/admin/departments/deliveries', staff, ah(async (_req, res) => {
    res.json(await departmentStats());
  }));

  app.post('/api/admin/departments/:code/outage', ops, ah(async (req, res) => {
    res.json(await setDepartmentDown(String(req.params.code), Boolean(req.body?.down)));
  }));

  app.post('/api/sim/departments/:code/webhook', ah(async (req, res) => {
    const result = await receiveDepartmentWebhook(
      String(req.params.code),
      req.rawBody ?? JSON.stringify(req.body ?? {}),
      req.header('x-parikshahub-signature'),
      req.traceId,
    );
    res.status(result.status).json(result.body);
  }));

  app.get('/api/admin/simulator', ops, ah(async (_req, res) => {
    res.json(await getAllSimConfig());
  }));

  app.put('/api/admin/simulator/:key', requireRole('admin'), ah(async (req, res) => {
    res.json(await setSimValue(String(req.params.key), req.body?.value));
  }));

  app.get('/api/admin/clock', ops, ah(async (_req, res) => {
    res.json({ now: await getNow(), fixed: await pool.query('select fixed_now from app_clock where id = 1').then((r) => r.rows[0]?.fixed_now ?? null) });
  }));

  app.post('/api/admin/clock', ops, ah(async (req, res) => {
    const now = req.body?.now ? new Date(req.body.now) : null;
    if (req.body?.now && Number.isNaN(now!.getTime())) {
      res.status(400).json({ error: 'validation', message: 'now must be an ISO timestamp or null' });
      return;
    }
    await setClock(now);
    res.json({ now: await getNow(), fixed: now });
  }));

  app.get('/api/admin/audit', staff, ah(async (req, res) => {
    const limit = Math.min(Number(req.query.limit ?? 100), 500);
    const rows = await pool.query('select * from audit_log order by created_at desc limit $1', [limit]);
    res.json({ entries: rows.rows });
  }));

  app.get('/api/admin/traces/:traceId', staff, ah(async (req, res) => {
    const traceId = String(req.params.traceId);
    const audit = await pool.query('select id, actor, action, entity, entity_id, detail, created_at from audit_log where trace_id = $1 order by created_at', [traceId]);
    const events = await pool.query('select id, event_type, version, aggregate_id, trace_id, published_at, created_at from outbox where trace_id = $1 order by created_at', [traceId]);
    res.json({ traceId, audit: audit.rows, events: events.rows });
  }));

  /* ------------------------- platform debug ------------------------- */
  // Simulator hook (admin only): pretend to be an older/legacy producer and
  // enqueue an event in an older shape. Consumers must upcast it. Used by
  // scenario 17 of the runner and safe to replay (consumers are idempotent).
  app.post('/api/admin/outbox/emit', requireRole('admin'), ah(async (req, res) => {
    const type = String(req.body?.type ?? '');
    const version = Number(req.body?.version ?? 1);
    const aggregateId = String(req.body?.aggregateId ?? 'sim');
    const payload = req.body?.payload && typeof req.body.payload === 'object' ? req.body.payload : {};
    if (!type || !Number.isInteger(version) || version < 1) {
      res.status(400).json({ error: 'validation', message: 'type and integer version are required' });
      return;
    }
    const id = await emitEvent(db, {
      type,
      version,
      aggregateId,
      payload,
      traceId: req.traceId,
      producer: 'simulator-legacy-producer',
      dedupeKey: `sim:${type}:${version}:${req.traceId}`,
    });
    res.status(202).json({ queued: true, outboxId: id, traceId: req.traceId });
  }));

  app.get('/api/admin/outbox', staff, ah(async (_req, res) => {
    const rows = await pool
      .query('select id, event_type, version, aggregate_id, trace_id, payload, published_at, attempts, created_at from outbox order by created_at desc limit 200')
      .then((r) => r.rows);
    const counts = await pool.query('select count(*) filter (where published_at is null)::int as unpublished, count(*)::int as total from outbox').then((r) => r.rows[0]);
    res.json({ counts, events: rows });
  }));

  app.post('/api/admin/outbox/flush', staff, ah(async (_req, res) => {
    const published = await publishOutboxBatch(1000);
    res.json({ published });
  }));

  app.post('/api/admin/outbox/flush-all', ops, ah(async (_req, res) => {
    let total = 0;
    for (let i = 0; i < 100; i++) {
      const n = await publishOutboxBatch(1000);
      total += n;
      if (n === 0) break;
    }
    res.json({ published: total });
  }));

  app.get('/api/admin/db-stats', staff, ah(async (_req, res) => {
    const counts: Record<string, number> = {};
    for (const table of [
      'applicants',
      'payments',
      'centres',
      'centre_shifts',
      'allocations',
      'admit_cards',
      'sheets',
      'scores',
      'normalisation_versions',
      'result_revisions',
      'result_entries',
      'notifications',
      'department_deliveries',
      'outbox',
      'processed_events',
      'objections',
    ]) {
      const r = await pool.query(`select count(*)::int as n from ${table}`);
      counts[table] = r.rows[0].n;
    }
    res.json(counts);
  }));

  // Admin test convenience: prepare a full simulated payment callback body.
  app.post('/api/sim/gateway/pay', money, ah(async (req, res) => {
    const applicantId = String(req.body?.applicantId ?? '');
    const checkoutRes = await checkout(applicantId, req.traceId);
    if (!checkoutRes.requiresPayment) {
      res.json({ ...checkoutRes, message: 'No payment required (already paid or waived)' });
      return;
    }
    const callback = {
      eventId: `gw_evt_${checkoutRes.gatewayPaymentId}`,
      gatewayPaymentId: checkoutRes.gatewayPaymentId,
      applicantId,
      status: 'success' as const,
      amountPaise: checkoutRes.payment.amountPaise,
    };
    res.json({ ...checkoutRes, callback });
  }));

  // UI convenience: open a checkout (if needed) and immediately deliver a
  // successful gateway callback, exactly as the simulator would. Idempotent.
  app.post('/api/sim/gateway/collect', money, ah(async (req, res) => {
    const applicantId = String(req.body?.applicantId ?? '');
    const checkoutRes = await checkout(applicantId, req.traceId);
    if (!checkoutRes.requiresPayment) {
      res.json({ ...checkoutRes, message: 'No payment required (already paid or waived)', duplicate: true });
      return;
    }
    const callback = {
      eventId: `gw_evt_${checkoutRes.gatewayPaymentId}`,
      gatewayPaymentId: checkoutRes.gatewayPaymentId,
      applicantId,
      status: 'success' as const,
      amountPaise: checkoutRes.payment.amountPaise,
    };
    const result = await handleGatewayCallback(callback, req.traceId);
    res.json({ ...checkoutRes, callback, result, message: result.status === 'paid' ? 'Fee confirmed via simulated gateway' : `Gateway callback: ${result.status}` });
  }));

  // Serve the built web app in production/single-container mode.
  const staticDir = env.STATIC_DIR || (existsSync(resolve(process.cwd(), 'apps/web/dist')) ? resolve(process.cwd(), 'apps/web/dist') : '');
  if (staticDir && existsSync(staticDir)) {
    app.use(express.static(staticDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      res.sendFile(resolve(staticDir, 'index.html'));
    });
  }

  app.use((req, res) => {
    res.status(404).json({ error: 'not_found', path: req.path, traceId: req.traceId });
  });

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({ error: 'validation', issues: err.issues, traceId: req.traceId });
      return;
    }
    const status = typeof err?.status === 'number' ? err.status : 500;
    if (status >= 500) logger.error({ err: err?.message, stack: err?.stack, traceId: req.traceId, path: req.path }, 'request failed');
    res.status(status).json({
      error: status >= 500 ? 'internal_error' : 'request_failed',
      message: err?.message ?? 'Unexpected error',
      ...(err?.blockers ? { blockers: err.blockers } : {}),
      ...(err?.tooEarly ? { tooEarly: true } : {}),
      traceId: req.traceId,
    });
  });

  return app;
}

export async function startServer() {
  const app = createApp();
  if (env.RUN_WORKERS) {
    // startWorkers binds Rabbit consumers first, then starts the outbox relay.
    await startWorkers().catch((err) => logger.error({ err: (err as Error).message }, 'failed to start in-process workers'));
  }
  // With RUN_WORKERS=0 this process only serves the API; the separate worker
  // process (worker-main.ts) owns the outbox relay and consumers.
  const server = app.listen(env.PORT, () => logger.info({ port: env.PORT, workers: env.RUN_WORKERS }, 'ParikshaHub API listening'));
  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'shutting down');
    server.close();
    await stopWorkers().catch(() => undefined);
    await closeQueues().catch(() => undefined);
    await closeRedis().catch(() => undefined);
    await pool.end().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  return server;
}

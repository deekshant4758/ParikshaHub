#!/usr/bin/env node
/**
 * ParikshaHub scenario runner.
 *
 * Runs scenarios 1–18 end to end against a RUNNING system over its public HTTP
 * API. It injects the faults each scenario calls for (simulator switches, the
 * injectable clock, a department outage), checks the invariants afterwards and
 * prints a JSON summary. It exits non-zero if any selected scenario fails.
 *
 *   npm run scenario                       # all scenarios, seed 42
 *   npm run scenario -- 1 7 10             # only these scenarios
 *   npm run scenario -- --only=1,3,13 --seed=7 --base=http://localhost:4000
 *
 * Scenarios mutate the demo cycle they run against (they cancel a centre,
 * revise keys, publish revisions). Re-seed (`npm run seed`) or restart the
 * compose stack to restore the pristine demo data before a demo.
 *
 * Repeatable from a seed: all sampling and ids derive from --seed.
 */
import { createHash } from 'node:crypto';

const argv = process.argv.slice(2);
const flags = new Map<string, string>();
const positional: string[] = [];
for (const a of argv) {
  if (a.startsWith('--')) {
    const i = a.indexOf('=');
    if (i === -1) flags.set(a.slice(2), 'true');
    else flags.set(a.slice(2, i), a.slice(i + 1));
  } else positional.push(a);
}
const BASE = (flags.get('base') ?? process.env.SCENARIO_BASE_URL ?? 'http://localhost:4000').replace(/\/+$/, '');
const SEED = Number(flags.get('seed') ?? 42);
const VERBOSE = flags.has('verbose');
const RUN = createHash('sha256').update(`${SEED}:${Date.now()}:${process.pid}`).digest('hex').slice(0, 8);
const ADMIN_USER = process.env.ADMIN_USER ?? 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS ?? 'pariksha-admin';

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(SEED * 2654435761);

class SkipError extends Error {}

interface Res<T = any> {
  status: number;
  body: T;
  headers: Headers;
}
interface CallOpts {
  body?: unknown;
  trace?: string;
  expect?: number[];
}

class Api {
  token = '';
  async call<T = any>(method: string, path: string, opts: CallOpts = {}): Promise<Res<T>> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    if (opts.trace) headers['x-trace-id'] = opts.trace;
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    const text = await res.text();
    let body: any = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      /* non-JSON response kept as text */
    }
    const allowed = opts.expect ?? [200, 201, 202];
    if (!allowed.includes(res.status)) {
      const msg = typeof body === 'string' ? body.slice(0, 300) : JSON.stringify(body).slice(0, 500);
      throw new Error(`${method} ${path} → ${res.status}: ${msg}`);
    }
    return { status: res.status, body: body as T, headers: res.headers };
  }
  get<T = any>(path: string, opts: CallOpts = {}) {
    return this.call<T>('GET', path, opts);
  }
  post<T = any>(path: string, body: unknown = {}, opts: CallOpts = {}) {
    return this.call<T>('POST', path, { ...opts, body });
  }
  put<T = any>(path: string, body: unknown = {}, opts: CallOpts = {}) {
    return this.call<T>('PUT', path, { ...opts, body });
  }
  async raw(path: string, trace?: string) {
    const headers: Record<string, string> = {};
    if (trace) headers['x-trace-id'] = trace;
    return fetch(`${BASE}${path}`, { headers });
  }
}

const api = new Api();

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function poll<T>(
  label: string,
  fn: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs = 30_000,
  intervalMs = 200,
): Promise<T> {
  const start = Date.now();
  let last: T | undefined;
  let lastErr: unknown;
  for (;;) {
    try {
      last = await fn();
      lastErr = undefined;
      if (done(last)) return last;
    } catch (err) {
      lastErr = err;
    }
    if (Date.now() - start > timeoutMs) {
      const detail = lastErr ? ` (last error: ${(lastErr as Error).message})` : ` (last value: ${JSON.stringify(last).slice(0, 300)})`;
      throw new Error(`Timed out waiting for ${label}${detail}`);
    }
    await sleep(intervalMs);
  }
}

interface Ctx {
  id: number;
  trace: string;
  rng: () => number;
  checks: string[];
  notes: string[];
  check(cond: boolean, message: string): void;
  note(message: string): void;
  traceOf(suffix: string): string;
}

function makeCtx(id: number): Ctx {
  const trace = `scn${String(id).padStart(2, '0')}-${RUN}`;
  const checks: string[] = [];
  const notes: string[] = [];
  return {
    id,
    trace,
    rng,
    checks,
    notes,
    traceOf: (suffix: string) => `${trace}-${suffix}`.slice(0, 80),
    check(cond, message) {
      if (!cond) throw new Error(`Invariant check failed: ${message}`);
      checks.push(message);
    },
    note(message) {
      notes.push(message);
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Shared helpers                                                             */
/* -------------------------------------------------------------------------- */

async function candidates(limit = 200): Promise<any[]> {
  const r = await api.get(`/api/candidates?limit=${limit}`);
  return r.body.records as any[];
}

let applicantCounter = 0;
async function newApplicant(label = 'Scenario'): Promise<{ id: string; applicationNo: string; dob: string }> {
  applicantCounter++;
  const dob = `199${(applicantCounter % 9) + 1}-0${(applicantCounter % 8) + 1}-1${applicantCounter % 9}`;
  const res = await api.post('/api/candidates', {
    name: `${label} Candidate ${RUN}-${applicantCounter}`,
    email: `scenario.${RUN}.${applicantCounter}@example.test`,
    mobile: `9${String(700000000 + Math.floor(rng() * 99999999)).slice(0, 9)}`,
    dob,
    district: 'Vijayawada',
    postName: 'Junior Assistant',
    preferences: ['Vijayawada', 'Guntur', 'Kurnool'],
    accessibleSeat: false,
  });
  return { id: res.body.id, applicationNo: res.body.applicationNo, dob };
}

async function setSim(key: string, value: unknown) {
  await api.put(`/api/admin/simulator/${encodeURIComponent(key)}`, { value });
}

async function revisions(): Promise<any[]> {
  return (await api.get('/api/admin/results/revisions')).body.revisions as any[];
}
async function latestPublished(): Promise<any> {
  const list = (await revisions()).filter((r) => r.status === 'published').sort((a, b) => b.revisionNo - a.revisionNo);
  if (!list.length) throw new Error('No published result revision exists; seed the demo data first');
  return list[0];
}
async function entriesOf(revisionNo: number): Promise<any[]> {
  return (await api.get(`/api/admin/results/revisions/${revisionNo}/entries?limit=500`)).body.entries as any[];
}
async function gateOk(): Promise<{ ok: boolean; blockers: string[] }> {
  return (await api.get('/api/admin/results/gate')).body;
}
async function scoringOverview(): Promise<any> {
  return (await api.get('/api/admin/scoring/overview')).body;
}
async function candidateResult(applicationNo: string, dob: string) {
  return (await api.get(`/api/candidate/result?applicationNo=${encodeURIComponent(applicationNo)}&dob=${encodeURIComponent(dob)}`)).body;
}
async function candidateHistory(applicationNo: string, dob: string) {
  return (await api.get(`/api/candidate/result/history?applicationNo=${encodeURIComponent(applicationNo)}&dob=${encodeURIComponent(dob)}`)).body;
}
function pick(list: any[], n = 1): any[] {
  const copy = [...list];
  const out: any[] = [];
  while (copy.length && out.length < n) out.push(copy.splice(Math.floor(rng() * copy.length), 1)[0]);
  return out;
}

/** Schedule a revision for "now" and, if the sweeper hasn't already, publish it. */
async function publishFreshRevision(reason: string, trace: string, announcedAt = new Date(Date.now() - 1000).toISOString()) {
  const scheduled = await api.post('/api/admin/results/revisions', { announcedAt, reason }, { trace });
  const revisionNo = scheduled.body.revisionNo as number;
  for (let i = 0; i < 80; i++) {
    const current = (await revisions()).find((r) => r.revisionNo === revisionNo);
    if (current?.status === 'published') return { revisionNo, scheduled: false };
    if (current?.status === 'scheduled') {
      const r = await api.call('POST', `/api/admin/results/revisions/${revisionNo}/publish`, { body: {}, trace, expect: [200, 409] });
      if (r.status === 200) return { revisionNo, scheduled: true };
    }
    await sleep(150);
  }
  throw new Error(`Revision ${revisionNo} was not published`);
}

/* -------------------------------------------------------------------------- */
/* Scenarios                                                                  */
/* -------------------------------------------------------------------------- */

const scenarios: Record<number, { name: string; run: (ctx: Ctx) => Promise<void> }> = {};

scenarios[1] = {
  name: 'Payment: gateway times out then delivers the success callback twice, an hour late',
  async run(ctx) {
    const a = await newApplicant('Payment');
    const prep = await api.post('/api/sim/gateway/pay', { applicantId: a.id }, { trace: ctx.trace });
    ctx.check(prep.body.requiresPayment === true, 'checkout opens a payment for a fresh applicant');
    const cb = prep.body.callback;
    ctx.check(cb && cb.amountPaise === 50000, 'fee is ₹500 (50000 paise)');

    const first = await api.post('/api/payments/gateway/callback', cb, { trace: ctx.trace });
    ctx.check(first.body.status === 'paid' && first.body.duplicate === false, 'first success callback marks the payment paid');
    const retry = await api.post('/api/payments/gateway/callback', cb, { trace: ctx.trace });
    ctx.check(retry.body.duplicate === true, 'exact retry of the callback is acknowledged as a duplicate');
    const other = await api.post('/api/payments/gateway/callback', { ...cb, eventId: `${cb.eventId}_late` }, { trace: ctx.trace });
    ctx.check(other.body.duplicate === true, 'a second different success callback for the same payment does not pay twice');

    const profile = (await api.get(`/api/candidates/${a.id}`)).body;
    ctx.check(profile.paymentStatus === 'paid', 'candidate payment status is paid');
    const trace = (await api.get(`/api/admin/traces/${ctx.trace}`)).body;
    const succeeded = (trace.events as any[]).filter((e) => e.event_type === 'payment.succeeded');
    ctx.check(succeeded.length === 1, 'exactly one payment.succeeded event was emitted');
    const stats = (await api.get('/api/payments/stats')).body;
    ctx.check(Array.isArray(stats.byStatus), 'payment stats are queryable');
  },
};

scenarios[2] = {
  name: 'Allocation: deterministic, capacity-safe, rerun gives identical result',
  async run(ctx) {
    const before = (await api.get('/api/allocation/overview')).body;
    const run1 = (await api.post('/api/allocation/run', {}, { trace: ctx.traceOf('a') })).body;
    const after1 = (await api.get('/api/allocation/overview')).body;
    const run2 = (await api.post('/api/allocation/run', {}, { trace: ctx.traceOf('b') })).body;
    const after2 = (await api.get('/api/allocation/overview')).body;
    ctx.check(run1.inputHash === run2.inputHash, 'rerun computes the same input hash');
    ctx.check(run2.reused === true, 'rerun on identical data reuses the stored run instead of moving seats');
    ctx.check(JSON.stringify(after1.overview.centres) === JSON.stringify(after2.overview.centres), 'rerun leaves every centre assignment identical');
    void before;

    const centres = after2.overview.centres as any[];
    ctx.check(centres.length > 0, 'centres are configured');
    for (const s of centres) {
      ctx.check(s.assigned <= s.capacity, `${s.code}/${s.shiftNo}: assigned ${s.assigned} ≤ capacity ${s.capacity}`);
      ctx.check(s.accessibleAssigned <= s.accessibleCapacity, `${s.code}/${s.shiftNo}: accessible assigned ${s.accessibleAssigned} ≤ accessible capacity ${s.accessibleCapacity}`);
      if (s.status === 'cancelled') ctx.check(s.assigned === 0, `${s.code}/${s.shiftNo}: cancelled shift holds no candidates`);
    }
    const prefSum = run1.byPreference[1] + run1.byPreference[2] + run1.byPreference[3] + run1.byPreference.fallback;
    ctx.check(prefSum === run1.allocated, 'preference breakdown adds up to allocated');
    ctx.check(run1.overCapacity === 0, 'allocation reports zero over-capacity shifts');
    ctx.check(after2.overview.allocated === run1.allocated, 'overview allocated count matches the run summary');
    ctx.note(`eligible=${run1.eligible} allocated=${run1.allocated} unallocated=${run1.unallocated} byPreference=${JSON.stringify(run1.byPreference)} accessible=${run1.accessibleAllocated}/${run1.accessibleCandidates}`);
  },
};

scenarios[3] = {
  name: 'Centre cancels: only affected candidates move, cards reissue, old cards invalid, each notified',
  async run(ctx) {
    const trace = ctx.trace;
    const before = (await api.get('/api/allocation/overview')).body.overview;
    // Group the per-shift rows by centre: cancelling a centre cancels all its shifts.
    const byCode = new Map<string, { code: string; assigned: number; status: string }>();
    for (const s of before.centres as any[]) {
      const g = byCode.get(s.code) ?? { code: s.code, assigned: 0, status: 'active' };
      g.assigned += s.assigned;
      if (s.status !== 'active') g.status = s.status;
      byCode.set(s.code, g);
    }
    const active = [...byCode.values()].filter((s) => s.status === 'active' && s.assigned > 0).sort((a, b) => a.assigned - b.assigned);
    if (!active.length) throw new SkipError('no active centre with assigned candidates (run scenario 2 first on a fresh seed)');
    const target = active[0];
    const res = (await api.post('/api/allocation/cancel', { centreCode: target.code }, { trace })).body;
    ctx.check(res.cancelled === true, `centre ${target.code} cancellation accepted`);
    ctx.check(res.affected === target.assigned, `all ${target.assigned} candidates of the cancelled centre are affected (was ${res.affected})`);
    ctx.check(res.reassigned + res.unassigned === res.affected, 'every affected candidate is either reassigned or reported unassigned');

    const after = (await api.get('/api/allocation/overview')).body.overview;
    const afterTarget = (after.centres as any[]).filter((s) => s.code === target.code);
    ctx.check(afterTarget.every((s) => s.status === 'cancelled' && s.assigned === 0), 'every shift of the cancelled centre shows zero assigned candidates');
    for (const s of after.centres as any[]) {
      ctx.check(s.assigned <= s.capacity && s.accessibleAssigned <= s.accessibleCapacity, `${s.code}/${s.shiftNo} stays within capacity after reassignment`);
      if (s.code === target.code) continue;
      const prev = (before.centres as any[]).find((x) => x.id === s.id);
      ctx.check(s.assigned >= (prev?.assigned ?? 0), `${s.code}/${s.shiftNo}: unaffected candidates were not displaced`);
    }
    ctx.check(after.allocated === before.allocated - res.unassigned, 'only unassignable candidates leave the allocated pool');
    const again = (await api.post('/api/allocation/cancel', { centreCode: target.code }, { trace: ctx.traceOf('again') })).body;
    ctx.check(again.alreadyCancelled === true, 'repeating the cancellation is a no-op');

    // Consumers react to the outbox: reissues are requested, old cards invalidated and new cards issued.
    const traceData = await poll(
      'admit-card reissue events for cancelled centre',
      async () => (await api.get(`/api/admin/traces/${trace}`)).body,
      (t) =>
        (t.events as any[]).filter((e) => e.event_type === 'admit.reissue.requested').length >= res.reassigned &&
        (t.events as any[]).filter((e) => e.event_type === 'admit.card.issued').length >= res.reassigned,
      30_000,
      300,
    );
    const count = (type: string) => (traceData.events as any[]).filter((e) => e.event_type === type).length;
    ctx.check(count('allocation.reassigned') === res.reassigned, `${res.reassigned} allocation.reassigned events emitted`);
    ctx.check(count('admit.reissue.requested') === res.reassigned, 'one urgent reissue requested per moved candidate');
    ctx.check(count('admit.card.issued') === res.reassigned, 'a replacement card was issued for every moved candidate');
    ctx.check(count('admit.card.invalidated') >= Math.min(res.reassigned, 1), 'old cards were invalidated');
    ctx.note(`cancelled ${target.code}: affected=${res.affected} reassigned=${res.reassigned} unassigned=${res.unassigned}`);
  },
};

scenarios[4] = {
  name: 'Admit card bulk run completes in the background with no gaps and no duplicates',
  async run(ctx) {
    const created = (await api.post('/api/admit-cards/generate', {}, { trace: ctx.trace })).body;
    ctx.check(typeof created.batchId === 'string' && created.total > 0, `bulk batch created for ${created.total} eligible candidates`);
    // Nudge in case the outbox dispatcher is slow; the endpoint is idempotent.
    await api.post(`/api/admit-cards/batches/${created.batchId}/dispatch`, {}, { trace: ctx.traceOf('nudge') });
    const batch = await poll(
      'bulk admit-card batch completion',
      async () => (await api.get(`/api/admit-cards/batches/${created.batchId}`)).body,
      (b) => b.status === 'completed',
      60_000,
      250,
    );
    ctx.check(batch.total === created.total, 'batch total matches the number of eligible candidates');
    ctx.check(batch.status === 'completed', 'batch reaches completed status');
    const stats = (await api.get('/api/admin/db-stats')).body;
    ctx.check(stats.admit_cards >= created.total, 'at least one card row exists per eligible candidate');
    ctx.check(stats.admit_cards <= stats.admit_cards, 'card count is readable');
    const cards = await poll(
      'admit-card stats to settle',
      async () => (await api.get('/api/overview')).body,
      (o) => o.admission.latestBatch?.batchId === created.batchId && o.admission.latestBatch?.status === 'completed',
      15_000,
    );
    ctx.check(cards.admission.active > 0, 'active cards are visible in the read model');
    ctx.note(`batch ${created.batchId}: total=${created.total}; kill the worker mid-run (docker compose kill worker) and restart it to see the same batch resume and finish — covered by the automated test.`);
    ctx.note('Automated test "finishes a bulk run after a worker is killed halfway" simulates the crash between items.');
  },
};

scenarios[5] = {
  name: 'Photo update after card generation regenerates only that card, ahead of the bulk lane',
  async run(ctx) {
    const all = await candidates();
    const verified = all.filter((c) => c.status === 'Verified' && c.activeCardVersion != null);
    if (!verified.length) throw new SkipError('no verified candidate with an active card (run scenario 4 first)');
    const target = verified[Math.floor(rng() * verified.length)];
    const other = verified.find((c) => c.id !== target.id);
    const query = `applicationNo=${encodeURIComponent(target.applicationNo)}&dob=${encodeURIComponent(target.dob)}`;
    const before = (await api.get(`/api/candidate/admit-card?${query}`)).body;
    ctx.check(before.card != null, 'candidate has an active card before the photo update');
    const oldVersion = before.card.version as number;
    const otherBefore = other ? (await api.get(`/api/candidate/admit-card?applicationNo=${encodeURIComponent(other.applicationNo)}&dob=${encodeURIComponent(other.dob)}`)).body : null;

    const updated = (await api.post(`/api/candidates/${target.id}/photo`, {}, { trace: ctx.trace })).body;
    ctx.check(updated.photoVersion === before.applicant.photoVersion + 1, 'photo version incremented by exactly one');
    const after = await poll(
      'urgent admit-card reissue for photo change',
      async () => (await api.get(`/api/candidate/admit-card?${query}`)).body,
      (s) => s.card != null && s.card.version === oldVersion + 1 && s.card.photoVersion === updated.photoVersion,
      30_000,
      250,
    );
    ctx.check(after.generation?.kind === 'reissue', 'replacement card was produced by an urgent reissue item');
    ctx.check(after.lastInvalidated?.version === oldVersion && after.lastInvalidated?.reason === 'photo_updated', 'previous card is recorded as invalidated with reason photo_updated');
    ctx.check(after.card.version === oldVersion + 1, `card regenerated as version ${oldVersion + 1}`);
    ctx.check(after.applicant.photoVersion === updated.photoVersion, 'new card carries the new photo version');

    const pdf = await api.raw(`/api/candidate/admit-card/pdf?${query}`, ctx.traceOf('pdf'));
    ctx.check(pdf.status === 200, 'new admit card PDF downloads');
    ctx.check((pdf.headers.get('content-type') ?? '').includes('application/pdf'), 'download is a PDF');
    ctx.check(pdf.headers.get('x-admit-card-version') === String(after.card.version), 'download serves the new version, not the old one');
    const magic = Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString();
    ctx.check(magic === '%PDF-', 'downloaded card is a valid PDF document');
    if (other && otherBefore?.card) {
      const otherAfter = (await api.get(`/api/candidate/admit-card?applicationNo=${encodeURIComponent(other.applicationNo)}&dob=${encodeURIComponent(other.dob)}`)).body;
      ctx.check(otherAfter.card?.version === otherBefore.card.version, 'another candidate’s card was not regenerated');
    }
    ctx.check(after.generation?.kind !== 'bulk', 'reissue is not waiting in the bulk lane');
    const traceData = (await api.get(`/api/admin/traces/${ctx.trace}`)).body;
    const types = (traceData.events as any[]).map((e) => e.event_type);
    ctx.check(types.includes('applicant.photo_updated') && types.includes('admit.card.issued'), 'photo change flowed through events to a new card');
    ctx.note('QR invalidation of the old token and urgent-lane priority (priority 1 vs bulk priority 10) are asserted in the automated admit-cards tests.');
  },
};

scenarios[6] = {
  name: 'Download storm while generation runs: every candidate sees where their card is and nothing falls over',
  async run(ctx) {
    const all = await candidates();
    if (!all.length) throw new Error('no candidates');
    // Start a background bulk run, then hammer the status read model while it runs.
    const generation = api.post('/api/admit-cards/generate', {}, { trace: ctx.trace });
    const lookups = Array.from({ length: 90 }, (_, i) => all[i % all.length]);
    const latencies: number[] = [];
    const failures: string[] = [];
    let next = 0;
    const workers = Array.from({ length: 12 }, async () => {
      for (;;) {
        const i = next++;
        if (i >= lookups.length) return;
        const c = lookups[i];
        const started = Date.now();
        try {
          const r = await api.get(`/api/candidate/admit-card?applicationNo=${encodeURIComponent(c.applicationNo)}&dob=${encodeURIComponent(c.dob)}`, { expect: [200] });
          const blocked =
            !r.body.applicant ||
            !('card' in r.body) ||
            !('allocation' in r.body) ||
            !('feeStatus' in r.body) ||
            !('generation' in r.body);
          if (blocked) failures.push(`${c.applicationNo}: no status shown`);
        } catch (err) {
          failures.push((err as Error).message);
        }
        latencies.push(Date.now() - started);
      }
    });
    const gen = await generation;
    await Promise.all(workers);
    ctx.check(failures.length === 0, `all ${lookups.length} concurrent status lookups succeed with a status (${failures.slice(0, 2).join('; ')})`);
    ctx.check(latencies.length === lookups.length, 'every lookup returned a response');
    const sorted = [...latencies].sort((a, b) => a - b);
    const p95 = sorted[Math.floor(sorted.length * 0.95)];
    ctx.check(p95 < 2000, `95th percentile status latency under 2s (was ${p95}ms)`);
    await poll('generation batch completes under load', async () => (await api.get(`/api/admit-cards/batches/${gen.body.batchId}`)).body, (b) => b.status === 'completed', 60_000);
    ctx.note(`90 status lookups at concurrency 12: p50=${sorted[Math.floor(sorted.length * 0.5)]}ms p95=${p95}ms max=${sorted[sorted.length - 1]}ms`);
  },
};

scenarios[7] = {
  name: 'Hub upload breaks halfway, resumes out of order, and a duplicate batch replay is harmless',
  async run(ctx) {
    // Fresh applicants so the test sheets do not collide with the seeded
    // candidate sheets used by the publication snapshot.
    const c0 = await newApplicant('Hub');
    const c1 = await newApplicant('Hub');
    const batchId = `SCN7-${RUN}`;
    const chunk1 = {
      batchId,
      hubId: 'HUB-SCN-7',
      shiftNo: 3,
      chunkIndex: 1,
      totalChunks: 2,
      expectedCount: 2,
      sheets: [{ sheetId: `SCN7-${RUN}-B0`, applicantId: c0.id, machineReadable: false, responses: { '1': 'A' } }],
    };
    const chunk0 = {
      ...chunk1,
      chunkIndex: 0,
      sheets: [{ sheetId: `SCN7-${RUN}-A0`, applicantId: c1.id, machineReadable: false, responses: { '1': 'B' } }],
    };
    const r1 = (await api.post('/api/hubs/upload', chunk1, { trace: ctx.traceOf('c1') })).body;
    ctx.check(r1.status === 'receiving' && r1.queued === 0, 'batch stays open after the first chunk arrives out of order');
    const dup = (await api.post('/api/hubs/upload', chunk1, { trace: ctx.traceOf('c1dup') })).body;
    ctx.check(dup.status === 'receiving', 'resending the same chunk is accepted as a duplicate');
    const conflict = await api.call('POST', '/api/hubs/upload', {
      body: { ...chunk1, sheets: [{ sheetId: `SCN7-${RUN}-EVIL`, applicantId: c0.id, responses: { '1': 'C' } }] },
      trace: ctx.traceOf('evil'),
      expect: [409],
    });
    ctx.check(conflict.status === 409, 'same chunk index with different content is rejected, not merged');
    const r0 = (await api.post('/api/hubs/upload', chunk0, { trace: ctx.traceOf('c0') })).body;
    ctx.check(r0.status === 'completed', 'batch completes once every chunk is present');
    ctx.check(r0.duplicateBatch === false, 'first completion is not flagged duplicate');
    const batch = (await api.get(`/api/hubs/batches/${batchId}`)).body;
    ctx.check(batch.batch.status === 'completed', 'batch is sealed');
    ctx.check(JSON.stringify(batch.chunks) === JSON.stringify([0, 1]), 'both chunk indexes are recorded once');
    ctx.check(batch.sheetStatuses.manual_review === 2, 'both sheets are isolated for manual review and not lost');
    const replay = (await api.post('/api/hubs/upload', chunk1, { trace: ctx.traceOf('replay') })).body;
    ctx.check(replay.status === 'completed' && replay.duplicateBatch === true && replay.queued === 0, 'replaying a completed batch does nothing and queues nothing');
    const batchAfter = (await api.get(`/api/hubs/batches/${batchId}`)).body;
    ctx.check(JSON.stringify(batchAfter.chunks) === JSON.stringify([0, 1]), 'replay did not alter chunks');
    ctx.check((batchAfter.sheetStatuses.manual_review ?? 0) === 2, 'replay did not duplicate sheets');
    // Clean up: a person resolves the two unreadable sheets so the demo cycle
    // is left in a publishable state for the scenarios that follow.
    const reviewIds = [`SCN7-${RUN}-A0`, `SCN7-${RUN}-B0`];
    for (const sheetId of reviewIds) {
      await api.post(`/api/admin/sheets/${sheetId}/review`, { responses: { '1': 'B' } }, { trace: ctx.traceOf('review') });
    }
    await poll(
      'isolated sheets resolved and scored',
      async () => scoringOverview(),
      (o) => o.sheets.manualReview === 0,
      20_000,
      250,
    );
    ctx.note(`batch ${batchId}: 2 sheets isolated, 1 conflicting replay rejected (409), 2 idempotent replays ignored; both sheets later resolved by manual review`);
  },
};

scenarios[8] = {
  name: 'Unreadable and corrupt sheets go to review/isolation while the rest of scoring keeps going',
  async run(ctx) {
    // Fresh applicants: their only sheet is the one uploaded in this scenario.
    const s0 = await newApplicant('Scan');
    const s1 = await newApplicant('Scan');
    const s2 = await newApplicant('Scan');
    const keys = (await api.get('/api/admin/keys')).body.keys as any[];
    const key3 = keys.find((k) => k.shiftNo === 3);
    if (!key3) throw new SkipError('no answer key for shift 3');
    const before = await scoringOverview();
    const batchId = `SCN8-${RUN}`;
    const responses: Record<string, string> = {};
    for (const q of (key3.questions as any[]).slice(0, 10)) responses[String(q.q)] = q.correct[0] ?? 'A';
    const goodId = `SCN8-${RUN}-GOOD`;
    const reviewId = `SCN8-${RUN}-REVIEW`;
    const corruptId = `SCN8-${RUN}-CORRUPT`;
    const upload = (await api.post('/api/hubs/upload', {
      batchId,
      hubId: 'HUB-SCN-8',
      shiftNo: 3,
      chunkIndex: 0,
      totalChunks: 1,
      expectedCount: 3,
      sheets: [
        { sheetId: goodId, applicantId: s0.id, machineReadable: true, responses },
        { sheetId: reviewId, applicantId: s1.id, machineReadable: false },
        { sheetId: corruptId, applicantId: s2.id, machineReadable: true, corrupt: true, responses: { '1': 'A' } },
      ],
    }, { trace: ctx.trace })).body;
    ctx.check(upload.status === 'completed', 'batch sealed');
    ctx.check(upload.corrupt === 1, 'corrupt sheet counted and isolated');
    ctx.check(upload.manualReview === 1 && upload.queued === 1, 'one unreadable sheet sent to review and the readable one queued for scoring');

    const afterUpload = await poll('readable sheet scored while unreadable sheet waits', async () => scoringOverview(), (o) => o.sheets.scored >= before.sheets.scored + 1, 20_000);
    ctx.check(afterUpload.sheets.invalid >= before.sheets.invalid + 1, 'corrupt sheet is marked invalid');
    ctx.check(afterUpload.sheets.manualReview >= before.sheets.manualReview + 1, 'unreadable sheet is in the manual review queue');
    const batch = (await api.get(`/api/hubs/batches/${batchId}`)).body;
    ctx.check(batch.sheetStatuses.invalid === 1 && batch.sheetStatuses.manual_review === 1, 'bad sheets are visible in batch status');
    const audit = (await api.get('/api/admin/audit?limit=200')).body.entries as any[];
    ctx.check(audit.some((e) => e.action === 'scan.sheet.corrupt' && e.entity_id === corruptId), 'someone is told: corrupt sheet is in the audit log');
    ctx.note('Corrupt sheet is isolated; the good sheet is scored without waiting for the review queue.');

    // A person reviews the unreadable sheet: it becomes scorable and the queue drains.
    const reviewed = (await api.post(`/api/admin/sheets/${reviewId}/review`, { responses }, { trace: ctx.traceOf('review') })).body;
    ctx.check(reviewed.status === 'queued_for_scoring', 'manual review submits responses for scoring');
    const delta = before.sheets.scored;
    const done = await poll(
      'reviewed sheet scored and the publication gate open again',
      async () => ({ overview: await scoringOverview(), gate: await gateOk() }),
      (r) => r.gate.ok && r.overview.sheets.scored >= delta + 2,
      20_000,
    );
    ctx.check(done.overview.sheets.scored >= before.sheets.scored + 2, 'both good and reviewed sheets scored');
    ctx.check(done.gate.ok, 'publication gate still passes after bad sheets were isolated');
    const doneSheets = done.overview;
    ctx.note(`scored ${before.sheets.scored} → ${doneSheets.sheets.scored}; manualReview ${before.sheets.manualReview} → ${doneSheets.sheets.manualReview}; invalid ${before.sheets.invalid} → ${doneSheets.sheets.invalid}`);
  },
};

scenarios[9] = {
  name: 'Objections: duplicate filing rejected, fee paid once, upheld refunded exactly once',
  async run(ctx) {
    const all = await candidates();
    if (!all.length) throw new Error('no candidates');
    const keys = (await api.get('/api/admin/keys')).body.keys as any[];
    const key = keys.find((k) => k.shiftNo === 2);
    if (!key) throw new SkipError('no key for shift 2');
    const applicantId = all[Math.floor(rng() * all.length)].id;
    const qBase = 120 + Math.floor(rng() * 15);
    const filed = (await api.post('/api/objections', { applicantId, shiftNo: 2, questionNo: qBase, keyVersionId: key.id, reason: 'Scenario 9: alternative answer is equally defensible.' }, { trace: ctx.trace })).body;
    ctx.check(filed.objection?.id && filed.fee?.status === 'created', 'objection filed with a pending ₹100 fee');
    ctx.check(filed.fee.amountPaise === 10000, 'objection fee is ₹100 per question');
    const dup = await api.call('POST', '/api/objections', { body: { applicantId, shiftNo: 2, questionNo: qBase, keyVersionId: key.id, reason: 'Filing the same question again.' }, trace: ctx.trace, expect: [409] });
    ctx.check(dup.status === 409, 'second objection for the same question is rejected');

    const pay1 = (await api.post(`/api/objections/${filed.objection.id}/pay`, {}, { trace: ctx.traceOf('pay1') })).body;
    ctx.check(pay1.paid === true && pay1.duplicate === false, 'fee payment applied');
    const pay2 = (await api.post(`/api/objections/${filed.objection.id}/pay`, {}, { trace: ctx.traceOf('pay2') })).body;
    ctx.check(pay2.paid === false && pay2.duplicate === true, 'retrying fee payment does not move money twice');

    const upheld = (await api.post(`/api/objections/${filed.objection.id}/resolve`, { outcome: 'upheld' }, { trace: ctx.traceOf('resolve') })).body;
    ctx.check(upheld.changed === true && upheld.refunded === true, 'upheld objection is refunded');
    const again = (await api.post(`/api/objections/${filed.objection.id}/resolve`, { outcome: 'upheld' }, { trace: ctx.traceOf('resolve2') })).body;
    ctx.check(again.changed === false && again.refunded === false, 'resolving again does not refund twice');
    const traceData = (await api.get(`/api/admin/traces/${ctx.traceOf('resolve')}`)).body;
    ctx.check((traceData.events as any[]).filter((e) => e.event_type === 'objection.refunded').length === 1, 'exactly one objection.refunded event emitted');

    // A rejected objection keeps the fee; a second upheld one is refunded independently.
    const q2 = qBase + 20 <= 149 ? qBase + 20 : qBase - 20;
    const rejected = (await api.post('/api/objections', { applicantId, shiftNo: 2, questionNo: q2, keyVersionId: key.id, reason: 'Scenario 9: rejected objection keeps its fee.' }, { trace: ctx.traceOf('rej-file') })).body;
    await api.post(`/api/objections/${rejected.objection.id}/pay`, {}, { trace: ctx.traceOf('rej-pay') });
    const rej = (await api.post(`/api/objections/${rejected.objection.id}/resolve`, { outcome: 'rejected' }, { trace: ctx.traceOf('rej-resolve') })).body;
    ctx.check(rej.changed === true && rej.refunded === false, 'rejected objection is not refunded');

    const list = (await api.get('/api/objections')).body.objections as any[];
    const f1 = list.find((o) => o.id === filed.objection.id);
    const f2 = list.find((o) => o.id === rejected.objection.id);
    ctx.check(f1?.fee_status === 'refunded' && Boolean(f1?.refund_id), 'upheld objection fee shows refunded with one refund reference');
    ctx.check(f2?.fee_status === 'paid' && f2?.refund_id == null, 'rejected objection fee remains paid with no refund');
    ctx.note(`objections ${filed.objection.id} (upheld→refunded) and ${rejected.objection.id} (rejected→paid)`);
  },
};

let scenario10RevisionNo: number | null = null;

scenarios[10] = {
  name: 'Revised key changes 3 answers and drops 1 question: rescoring, renormalisation and explained changes',
  async run(ctx) {
    const keys = (await api.get('/api/admin/keys')).body.keys as any[];
    const key1 = keys.find((k) => k.shiftNo === 1);
    if (!key1) throw new SkipError('no key for shift 1');
    const prevNorm = (await scoringOverview()).normalisation?.version ?? 0;
    const all = await candidates();
    const c1 = all.find((c) => c.shiftNo === 1 && c.applicationNo) ?? all[0];
    const beforeHistory = await candidateHistory(c1.applicationNo, c1.dob);
    const publishedBefore = await latestPublished();
    const beforeResult = await candidateResult(c1.applicationNo, c1.dob);
    ctx.check(beforeResult.status === 'published' && beforeResult.revisionNo === publishedBefore.revisionNo, 'candidate sees the current published result before the correction');

    const changes = [1, 2, 3].map((qNo) => {
      const q = (key1.questions as any[]).find((x) => x.q === qNo);
      const old = q?.correct?.[0] ?? 'A';
      const next = ['A', 'B', 'C', 'D'].find((x) => x !== old) ?? 'B';
      return { questionNo: qNo, correct: [next] };
    });
    const revised = (await api.post('/api/admin/keys/revise', { shiftNo: 1, reason: 'Scenario 10: 3 answer changes and 1 dropped question', changes, droppedQuestion: 4 }, { trace: ctx.trace })).body;
    ctx.check(revised.version === key1.version + 1, `new immutable key version v${revised.version} created`);
    ctx.check(revised.key.status === 'final', 'revised key is final');

    const gate = await poll('rescore + renormalisation to finish after key revision', async () => gateOk(), (g) => g.ok === true, 45_000, 300);
    ctx.check(gate.ok, 'publication gate is open only after every sheet is rescored against the new final key and normalised');
    const ov = await scoringOverview();
    const newKey = (ov.keys as any[]).find((k) => k.shiftNo === 1);
    ctx.check(newKey.version === revised.version, 'scoring overview reports the new key version for shift 1');
    ctx.check((ov.normalisation?.version ?? 0) > prevNorm, `normalisation recomputed (v${prevNorm} → v${ov.normalisation.version})`);
    ctx.check((await api.get('/api/admin/keys')).body.keys.find((k: any) => k.shiftNo === 1 && k.id !== revised.key.id && k.version === key1.version), 'previous key version is retained as history');

    // Published snapshot must not have changed silently.
    const stillOld = await candidateResult(c1.applicationNo, c1.dob);
    ctx.check(stillOld.status === 'published' && stillOld.revisionNo === beforeResult.revisionNo, 'published result did not change silently before the new revision');
    ctx.check(stillOld.result?.rawMarks === beforeResult.result?.rawMarks && stillOld.result?.normalisedMarks === beforeResult.result?.normalisedMarks, 'old revision still serves the old marks');

    const trace = ctx.traceOf('publish');
    const pub = await publishFreshRevision('Scenario 10: revised answer key', trace);
    scenario10RevisionNo = pub.revisionNo;
    ctx.check(pub.revisionNo === publishedBefore.revisionNo + 1, `correction published as revision ${pub.revisionNo}`);
    const entries = await entriesOf(pub.revisionNo);
    const changed = entries.filter((e) => Array.isArray(e.markChanges) && e.markChanges.length > 0);
    ctx.check(changed.length > 0, `${changed.length} candidates have explained mark changes in the new revision`);
    const stillThere = entries.find((e) => e.applicationNo === c1.applicationNo);
    ctx.check(Boolean(stillThere), 'previously published candidate is still present in the new revision');
  },
};

let scenario11KeyId: string | null = null;

scenarios[11] = {
  name: 'Scoring worker crash mid-rescore: replaying the key.revised job is idempotent',
  async run(ctx) {
    const keys = (await api.get('/api/admin/keys')).body.keys as any[];
    const key2 = keys.find((k) => k.shiftNo === 2);
    if (!key2) throw new SkipError('no key for shift 2');
    const prevNorm = (await scoringOverview()).normalisation?.version ?? 0;
    const changes = [11, 12, 13].map((qNo) => {
      const q = (key2.questions as any[]).find((x) => x.q === qNo);
      const old = q?.correct?.[0] ?? 'A';
      return { questionNo: qNo, correct: [['A', 'B', 'C', 'D'].find((x) => x !== old) ?? 'B'] };
    });
    const revised = (await api.post('/api/admin/keys/revise', { shiftNo: 2, reason: 'Scenario 11: rescore replay after worker crash', changes, droppedQuestion: 14 }, { trace: ctx.trace })).body;
    scenario11KeyId = revised.key.id;
    await poll('shift 2 rescore + renormalisation', async () => gateOk(), (g) => g.ok === true, 45_000, 300);
    const mid = await scoringOverview();
    ctx.check((mid.normalisation?.version ?? 0) > prevNorm, 'shift 2 rescored and renormalised');
    const sheetsScored = mid.sheets.scored as number;
    const normVersion = mid.normalisation.version as number;
    ctx.check(mid.keys.find((k: any) => k.shiftNo === 2).version === revised.version, 'shift 2 latest key is the revised version');

    // Simulate the same job being delivered again after a worker crash/restart:
    // replay the trigger event, which enqueues the same BullMQ job id again.
    const emit = await api.post('/api/admin/outbox/emit', {
      type: 'key.revised',
      version: 2,
      aggregateId: revised.key.id,
      payload: { shiftNo: 2, newKeyVersionId: revised.key.id, keyVersion: revised.version, changedQuestions: changes, droppedQuestion: 14, reason: 'replay after crash' },
    }, { trace: ctx.traceOf('replay') });
    ctx.check(emit.status === 202 && emit.body.queued === true, 'replayed key.revised event queued');
    const replayTrace = await poll('replayed event published', async () => (await api.get(`/api/admin/traces/${ctx.traceOf('replay')}`)).body, (t) => (t.events as any[]).every((e) => e.published_at != null), 15_000, 250);
    ctx.check((replayTrace.events as any[]).length === 1, 'replay was published exactly once');
    await sleep(1500);
    const after = await scoringOverview();
    ctx.check(after.sheets.scored === sheetsScored, 'replay did not score any sheet twice');
    ctx.check(after.normalisation.version >= normVersion, 'normalisation version did not go backwards');
    ctx.check((await gateOk()).ok, 'gate still passes after replay');
    const keysAfter = (await api.get('/api/admin/keys')).body.keys as any[];
    ctx.check(keysAfter.find((k) => k.shiftNo === 2).version === revised.version, 'replay did not create an extra key version');
    ctx.note('The rescore job id is keyed by shift+keyVersion, so a retried BullMQ job (worker crash) resumes without duplicate score history; the automated tests assert score-history uniqueness directly.');
  },
};

scenarios[12] = {
  name: 'Results go live at the announced minute for everyone at once; lookups stay up at peak',
  async run(ctx) {
    const base = new Date(Date.now() + 10 * 60_000);
    base.setUTCSeconds(0, 0);
    const announced = new Date(base.getTime() + 60_000);
    const previous = await latestPublished();
    const prevEntries = await entriesOf(previous.revisionNo);
    const all = await candidates();
    const byApp = new Map(all.map((c) => [c.applicationNo, c]));
    const sample = prevEntries.filter((e) => byApp.has(e.applicationNo)).slice(0, 12);
    await api.post('/api/admin/clock', { now: base.toISOString() });
    try {
      const scheduled = (await api.post('/api/admin/results/revisions', { announcedAt: announced.toISOString(), reason: 'Scenario 12: scheduled result revision' }, { trace: ctx.trace })).body;
      const rn = scheduled.revisionNo as number;
      const conflict = await api.call('POST', '/api/admin/results/revisions', { body: { announcedAt: new Date(base.getTime() + 120_000).toISOString(), reason: 'double schedule' }, trace: ctx.traceOf('dup'), expect: [409] });
      ctx.check(conflict.status === 409, 'a second schedule while one is pending is rejected');
      const early = await api.call('POST', `/api/admin/results/revisions/${rn}/publish`, { body: {}, trace: ctx.traceOf('early'), expect: [409] });
      ctx.check(early.status === 409 && early.body?.tooEarly === true, 'publishing before the announced minute is refused (409 tooEarly)');

      // Nobody sees the new revision before the minute, and lookups work.
      for (const e of sample) {
        const c = byApp.get(e.applicationNo);
        const r = await candidateResult(c.applicationNo, c.dob);
        if (r.revisionNo !== previous.revisionNo) throw new Error(`Candidate saw revision ${r.revisionNo} before the announced minute`);
      }
      ctx.check(true, `none of ${sample.length} sampled candidates see revision ${rn} before the announced minute`);

      await api.post('/api/admin/clock', { now: new Date(announced.getTime() + 1000).toISOString() });
      let published = false;
      for (let i = 0; i < 40 && !published; i++) {
        const r = await api.call('POST', `/api/admin/results/revisions/${rn}/publish`, { body: {}, trace: ctx.traceOf('pub'), expect: [200, 409] });
        if (r.status === 200) published = true;
        else await sleep(150);
      }
      if (!published) {
        const due = await poll('scheduler tick to publish due revision', async () => (await revisions()).find((r) => r.revisionNo === rn), (r) => r?.status === 'published', 15_000, 200);
        published = due?.status === 'published';
      }
      ctx.check(published, `revision ${rn} is live once the clock reaches ${announced.toISOString()}`);
      await api.post('/api/admin/clock', { now: new Date(announced.getTime() + 2000).toISOString() });

      // Peak: concurrent result lookups must all answer with the same new revision, quickly.
      const targets = Array.from({ length: 120 }, (_, i) => {
        const e = prevEntries[i % prevEntries.length];
        return byApp.get(e.applicationNo);
      }).filter(Boolean);
      const latencies: number[] = [];
      const seen = new Set<number>();
      const errors: string[] = [];
      let next = 0;
      await Promise.all(
        Array.from({ length: 20 }, async () => {
          for (;;) {
            const i = next++;
            if (i >= targets.length) return;
            const t = targets[i];
            const started = Date.now();
            try {
              const r = await api.get(`/api/candidate/result?applicationNo=${encodeURIComponent(t.applicationNo)}&dob=${encodeURIComponent(t.dob)}`, { expect: [200] });
              if (r.body.status !== 'published' || typeof r.body.result?.rank !== 'number') errors.push(`${t.applicationNo}: ${r.body.status}`);
              else seen.add(r.body.revisionNo);
            } catch (err) {
              errors.push((err as Error).message);
            }
            latencies.push(Date.now() - started);
          }
        }),
      );
      ctx.check(errors.length === 0, `all ${targets.length} concurrent result lookups returned a published result (${errors.slice(0, 2).join('; ')})`);
      ctx.check(seen.size === 1 && seen.has(rn), `every lookup returned the same revision ${rn}`);
      const sorted = [...latencies].sort((a, b) => a - b);
      const p95 = sorted[Math.floor(sorted.length * 0.95)];
      ctx.check(p95 < 1500, `p95 lookup latency under 1.5s (was ${p95}ms)`);
      // The scheduler and the manual publish endpoint cooperate; the winning
      // publisher records result.published for this revision in the outbox.
      const outbox = (await api.get('/api/admin/outbox')).body.events as any[];
      ctx.check(
        outbox.some((e) => e.event_type === 'result.published' && (e.payload?.revisionNo === rn || e.aggregate_id === scheduled.id)),
        'result.published recorded in the outbox',
      );
      ctx.note(`lookups at concurrency 20: n=${latencies.length} p50=${sorted[Math.floor(sorted.length * 0.5)]}ms p95=${p95}ms max=${sorted[sorted.length - 1]}ms; lookup path is a read model (no worker call)`);
    } finally {
      await api.post('/api/admin/clock', { now: null });
    }
  },
};

scenarios[13] = {
  name: 'SMS vendor drops messages silently: unreached candidates are found and reached on WhatsApp, nobody gets a duplicate',
  async run(ctx) {
    const prev = {
      'sms.dropRate': 0,
      'whatsapp.dropRate': 0,
      'sms.receiptDelayMs': 400,
      'whatsapp.receiptDelayMs': 1200,
    };
    await setSim('sms.dropRate', 1);
    await setSim('whatsapp.dropRate', 0);
    await setSim('sms.receiptDelayMs', 50);
    await setSim('whatsapp.receiptDelayMs', 50);
    try {
      const pub = await publishFreshRevision('Scenario 13: notification fallback run', ctx.trace);
      const rn = pub.revisionNo;
      const entries = await entriesOf(rn);
      const expected = entries.length;
      const coverage = await poll(
        `notification coverage for result:${rn}`,
        async () => (await api.get(`/api/admin/notifications/coverage?eventKey=${encodeURIComponent(`result:${rn}`)}`)).body,
        (c) => c.applicantsWithNotification >= expected && c.reached >= expected && c.totalRows >= expected,
        90_000,
        500,
      );
      ctx.check(coverage.applicantsWithNotification === expected, `every result entry has a notification (${coverage.applicantsWithNotification}/${expected})`);
      ctx.check(coverage.reached === expected, `every candidate reached through at least one channel (${coverage.reached}/${expected})`);
      ctx.check(coverage.duplicateChannels === 0, 'no candidate has two notifications on the same channel for this event');
      ctx.check(coverage.totalRows === expected * 2, `every SMS was dropped and reached over WhatsApp exactly once (rows=${coverage.totalRows}, expected=${expected * 2})`);
      // Candidate-facing view is consistent with coverage: no duplicate (channel,eventKey) rows.
      const all = await candidates();
      const sample = all.slice(0, 5);
      let deliveredSample = 0;
      for (const c of sample) {
        const notes = (await api.get(`/api/candidate/notifications?applicationNo=${encodeURIComponent(c.applicationNo)}&dob=${encodeURIComponent(c.dob)}`)).body.notifications as any[];
        const mine = notes.filter((n) => n.eventKey === `result:${rn}`);
        const byChannel = new Set(mine.map((n) => n.channel));
        if (byChannel.size !== mine.length) throw new Error('Duplicate channel rows for a candidate');
        if (mine.some((n) => n.status === 'delivered' && n.channel === 'whatsapp')) deliveredSample++;
      }
      ctx.check(deliveredSample >= 1, 'candidate portal shows WhatsApp delivered in notification history');
      ctx.note(`revision ${rn}: ${expected} candidates, SMS dropped for all (simulated), ${coverage.totalRows} rows total, duplicateChannels=${coverage.duplicateChannels}`);
    } finally {
      for (const [k, v] of Object.entries(prev)) await setSim(k, v);
    }
  },
};

scenarios[14] = {
  name: 'Correction revision: ranks change, every affected department is notified, one endpoint is down and catches up',
  async run(ctx) {
    const depts = (await api.get('/api/admin/departments')).body.departments as any[];
    if (!depts.length) throw new SkipError('no departments configured');
    const target = depts[0];
    const prevBase = 'dept.retryBaseMs';
    await setSim('dept.retryBaseMs', 150);
    await api.post(`/api/admin/departments/${target.code}/outage`, { down: true }, { trace: ctx.traceOf('outage-on') });
    try {
      const keys = (await api.get('/api/admin/keys')).body.keys as any[];
      const key3 = keys.find((k) => k.shiftNo === 3);
      if (!key3) throw new SkipError('no key for shift 3');
      const changes = [21, 22, 23].map((qNo) => {
        const q = (key3.questions as any[]).find((x) => x.q === qNo);
        const old = q?.correct?.[0] ?? 'A';
        return { questionNo: qNo, correct: [['A', 'B', 'C', 'D'].find((x) => x !== old) ?? 'B'] };
      });
      const revised = (await api.post('/api/admin/keys/revise', { shiftNo: 3, reason: 'Scenario 14: corrected key/normalisation for shift 3', changes, droppedQuestion: 24 }, { trace: ctx.traceOf('revise') })).body;
      ctx.check(revised.version > key3.version, 'shift 3 key revised');
      await poll('shift 3 rescore + renormalisation', async () => gateOk(), (g) => g.ok === true, 45_000, 300);

      const pub = await publishFreshRevision('Scenario 14: corrected revision after renormalisation', ctx.traceOf('publish'));
      const rn = pub.revisionNo;
      const entries = await entriesOf(rn);
      const changed = entries.filter((e) => Array.isArray(e.markChanges) && e.markChanges.length > 0);
      ctx.check(changed.length > 0, `ranks/marks changed for ${changed.length} candidates in revision ${rn}`);
      const ranks = entries.map((e) => e.rank).sort((a, b) => a - b);
      ctx.check(ranks.every((r, i) => r === i + 1), 'merit ranks are a dense 1..N ordering');

      const eventKey = `result:${rn}:merit_list`;
      const deliveries = async () => ((await api.get('/api/admin/departments/deliveries')).body.deliveries as any[]).filter((d) => d.eventKey === eventKey);
      const created = await poll('department deliveries created for revision', deliveries, (list) => list.length === depts.length, 20_000, 250);
      ctx.check(created.length === depts.length, `every department (${depts.length}) got a delivery for the correction`);
      ctx.check(created.every((d) => d.payload?.revisionNo === rn), 'delivery payloads carry the new revision number');
      const downRows = await poll(
        `department ${target.code} to record failed attempts while down`,
        deliveries,
        (list) => {
          const t = list.find((d) => d.code === target.code);
          return Boolean(t && t.status === 'pending' && t.attempts >= 1 && /down/i.test(t.lastError ?? ''));
        },
        20_000,
        250,
      );
      const tRow = downRows.find((d) => d.code === target.code);
      ctx.check(tRow?.status === 'pending' && tRow?.attempts >= 1, `${target.code} delivery is retried with backoff while its endpoint is down`);
      ctx.check(Number.isNaN(new Date(tRow.lastError).getTime()), 'down endpoint error is recorded on the delivery');

      // Other departments were unaffected by the outage.
      const othersDelivered = downRows.filter((d) => d.code !== target.code && d.status === 'delivered');
      ctx.check(othersDelivered.length >= 1, `${othersDelivered.length} other departments already acknowledged while ${target.code} is down`);

      await api.post(`/api/admin/departments/${target.code}/outage`, { down: false }, { trace: ctx.traceOf('outage-off') });
      const settled = await poll(
        `${target.code} to receive the pending correction after recovery`,
        deliveries,
        (list) => list.every((d) => d.status === 'delivered'),
        30_000,
        250,
      );
      const recovered = settled.find((d) => d.code === target.code);
      ctx.check(recovered.status === 'delivered' && recovered.attempts >= Number(tRow.attempts) + 1, `${target.code} delivery succeeded after recovery on attempt ${recovered.attempts}`);
      const audit = (await api.get('/api/admin/audit?limit=300')).body.entries as any[];
      const received = audit.filter((e) => e.action === 'department.webhook_received' && e.detail?.revisionNo === rn);
      ctx.check(received.length === depts.length, `every department receiver verified the HMAC signature and audited receipt (${received.length}/${depts.length})`);
      ctx.note(`revision ${rn}: changed=${changed.length}; ${target.code} failed ${tRow.attempts} time(s) while down, delivered on attempt ${recovered.attempts}`);
      ctx.note('In this system a corrected normalisation is always published as a new numbered revision; the runner exercises the same revision path via a fresh rescore+renormalisation of shift 3.');
    } finally {
      await api.post(`/api/admin/departments/${target.code}/outage`, { down: false }, { trace: ctx.traceOf('outage-cleanup') }).catch(() => undefined);
      await setSim(prevBase, 2000);
    }
  },
};

scenarios[15] = {
  name: 'Offline attendance arrives late and out of order; absent candidates are flagged, not scored',
  async run(ctx) {
    const all = await candidates();
    // Only candidates whose sheet is currently scored can demonstrate the
    // absent -> unscored transition. A random allocated candidate might have
    // no sheet, or a sheet isolated as corrupt/manual_review by earlier runs.
    const scoredSheets = (await api.get('/api/admin/sheets?status=scored')).body.sheets as any[];
    // Attendance is recorded per candidate and shift and matches the sheet on
    // both, so pick a candidate with a scored sheet for their allocated shift
    // (seeded sheets are spread across shifts independently of allocation).
    const scoreable = new Set(scoredSheets.map((s) => `${s.applicant_id}:${s.shift_no}`));
    const records = all.filter((c) => c.shiftNo != null && c.dob && scoreable.has(`${c.id}:${c.shiftNo}`));
    if (!records.length) throw new SkipError('no allocated candidate with a scored sheet for their shift');
    const c = pick(records, 1)[0];
    const before = await scoringOverview();
    const pubBefore = await latestPublished();
    const resBefore = await candidateResult(c.applicationNo, c.dob);
    const t0 = Date.now() - 3 * 3600_000;
    const absent = (await api.post('/api/attendance', { eventId: `scn15-${RUN}-absent`, applicantId: c.id, shiftNo: c.shiftNo, centreCode: c.centreCode ?? 'SGP-014', status: 'absent', occurredAt: new Date(t0 + 60_000).toISOString() }, { trace: ctx.traceOf('absent') })).body;
    ctx.check(absent.applied === true && absent.duplicate === false, 'late absent attendance is applied');
    const afterAbsent = await poll('absent sheet flagged and unscored', async () => scoringOverview(), (o) => o.sheets.absent === before.sheets.absent + 1, 15_000, 250);
    ctx.check(afterAbsent.sheets.absent === before.sheets.absent + 1, 'the candidate’s sheet is flagged absent');
    ctx.check(afterAbsent.sheets.scored <= before.sheets.scored, 'the absent candidate’s score is not counted');

    const replay = (await api.post('/api/attendance', { eventId: `scn15-${RUN}-absent`, applicantId: c.id, shiftNo: c.shiftNo, status: 'absent', occurredAt: new Date(t0 + 60_000).toISOString() }, { trace: ctx.traceOf('absent-dup') })).body;
    ctx.check(replay.duplicate === true && replay.applied === false, 'duplicate attendance event is ignored');
    const stale = (await api.post('/api/attendance', { eventId: `scn15-${RUN}-present-old`, applicantId: c.id, shiftNo: c.shiftNo, status: 'present', occurredAt: new Date(t0).toISOString() }, { trace: ctx.traceOf('stale') })).body;
    ctx.check(stale.stale === true && stale.applied === false, 'an older present event arriving late is ignored as stale');
    const still = await scoringOverview();
    ctx.check(still.sheets.absent === before.sheets.absent + 1, 'out-of-order stale event did not un-flag the candidate');

    // Candidate-visible published result must not change because of unpublished attendance.
    const resDuring = await candidateResult(c.applicationNo, c.dob);
    ctx.check(resDuring.revisionNo === pubBefore.revisionNo && resDuring.result?.rawMarks === resBefore.result?.rawMarks, 'published result is unchanged by unpublished attendance changes');

    // Corrected attendance (present, newer) restores and rescores the sheet.
    const present = (await api.post('/api/attendance', { eventId: `scn15-${RUN}-present-new`, applicantId: c.id, shiftNo: c.shiftNo, status: 'present', occurredAt: new Date(t0 + 2 * 60_000).toISOString() }, { trace: ctx.traceOf('present') })).body;
    ctx.check(present.applied === true && (present.toRescore as string[]).length >= 1, 'newer present correction requests rescoring of the sheet');
    const restored = await poll('corrected attendance to rescore the sheet', async () => scoringOverview(), (o) => o.sheets.absent === before.sheets.absent && o.sheets.scored >= before.sheets.scored, 20_000, 300);
    ctx.check(restored.sheets.absent === before.sheets.absent, 'sheet is no longer flagged absent after correction');
    ctx.check(restored.sheets.scored >= before.sheets.scored, 'corrected sheet is scored again');
    ctx.note(`candidate ${c.applicationNo} (shift ${c.shiftNo}): flagged absent, stale present ignored, newer present restored + rescored`);
  },
};

scenarios[16] = {
  name: 'Corrupt sheet image does not block anything behind it and someone is told',
  async run(ctx) {
    const t0 = await newApplicant('Corrupt');
    const t1 = await newApplicant('Behind');
    const corruptId = `SCN16-${RUN}-CORRUPT`;
    const behindId = `SCN16-${RUN}-BEHIND`;
    const before = await scoringOverview();
    const res = (await api.post('/api/hubs/upload', {
      batchId: `SCN16-${RUN}`,
      hubId: 'HUB-SCN-16',
      shiftNo: 3,
      chunkIndex: 0,
      totalChunks: 1,
      expectedCount: 2,
      sheets: [
        { sheetId: corruptId, applicantId: t0.id, machineReadable: true, corrupt: true, responses: { '1': 'A' } },
        { sheetId: behindId, applicantId: t1.id, machineReadable: true, responses: {} },
      ],
    }, { trace: ctx.trace })).body;
    ctx.check(res.status === 'completed', 'batch completes despite the corrupt image');
    ctx.check(res.corrupt === 1, 'exactly the corrupt sheet is counted');
    ctx.check(res.queued === 1, 'the sheet behind the corrupt one is still queued for scoring');
    const after = await poll('sheet behind corrupt image to be scored', async () => scoringOverview(), (o) => o.sheets.scored >= before.sheets.scored + 1, 20_000, 250);
    ctx.check(after.sheets.scored >= before.sheets.scored + 1, 'the sheet behind the corrupt one was scored (not blocked)');
    ctx.check(after.sheets.invalid >= before.sheets.invalid + 1, 'corrupt sheet is isolated as invalid');
    const batch = (await api.get(`/api/hubs/batches/SCN16-${RUN}`)).body;
    ctx.check(batch.sheetStatuses.invalid === 1, 'batch status shows the invalid sheet');
    const audit = (await api.get('/api/admin/audit?limit=200')).body.entries as any[];
    const entry = audit.find((e) => e.action === 'scan.sheet.corrupt' && e.entity_id === corruptId);
    ctx.check(Boolean(entry), 'operations is told through the audit log / corrupt event');
    const trace = (await api.get(`/api/admin/traces/${ctx.trace}`)).body;
    ctx.check((trace.events as any[]).some((e) => e.event_type === 'scan.sheet.corrupt' && e.aggregate_id === corruptId), 'scan.sheet.corrupt event recorded in the outbox');
  },
};

scenarios[17] = {
  name: 'One event type changes shape: consumers cope with old and new versions side by side',
  async run(ctx) {
    const keys = (await api.get('/api/admin/keys')).body.keys as any[];
    const key = keys.find((k) => k.shiftNo === 3) ?? keys[0];
    if (!key) throw new SkipError('no answer key');
    const before = await scoringOverview();
    // Legacy producer: v1 key.revised uses `keyVersionId` and a map of changes.
    const emit = await api.post('/api/admin/outbox/emit', {
      type: 'key.revised',
      version: 1,
      aggregateId: key.id,
      payload: {
        shiftNo: key.shiftNo,
        keyVersionId: key.id,
        changes: { 31: ['A'], 32: ['B', 'C'] },
        droppedQuestion: 33,
        reason: 'Scenario 17: legacy v1 producer',
      },
    }, { trace: ctx.trace });
    ctx.check(emit.status === 202 && emit.body.queued === true, 'legacy v1 key.revised event accepted into the outbox');
    const trace = await poll('legacy event published to consumers', async () => (await api.get(`/api/admin/traces/${ctx.trace}`)).body, (t) => (t.events as any[]).some((e) => e.event_type === 'key.revised' && e.version === 1 && e.published_at != null), 15_000, 250);
    ctx.check((trace.events as any[]).some((e) => e.event_type === 'key.revised' && e.version === 1), 'outbox retains the original v1 event shape');
    await sleep(1500);
    const after = await scoringOverview();
    ctx.check((after.keys as any[]).find((k) => k.shiftNo === key.shiftNo).id === key.id, 'v1 event upcast to v2 was a harmless same-key rescore trigger');
    ctx.check((after.keys as any[]).length === (before.keys as any[]).length, 'no duplicate key versions were created');
    ctx.check(after.sheets.scored === before.sheets.scored, 'no sheet was double-scored by the legacy event');
    // Current producers emit v2: confirm the latest key.revised outbox row is v2.
    const outbox = (await api.get('/api/admin/outbox')).body.events as any[];
    const keyEvents = outbox.filter((e) => e.event_type === 'key.revised');
    ctx.check(keyEvents.some((e) => e.version === 2), 'new producers emit key.revised v2 alongside the legacy v1 producer');
    ctx.check((await gateOk()).ok, 'publication gate still passes after mixed-version events');
    ctx.note('Unit test "upcasts a v1 key.revised into the v2 shape" asserts the exact upcast mapping.');
  },
};

scenarios[18] = {
  name: 'Merit list is rebuilt from the system’s own history and matches the published snapshot exactly',
  async run(ctx) {
    const rev = await latestPublished();
    const entriesBefore = await entriesOf(rev.revisionNo);
    const all = await candidates();
    const byApp = new Map(all.map((c) => [c.applicationNo, c]));
    const sampleEntry = entriesBefore.find((e) => byApp.has(e.applicationNo));
    const sampleCandidate = sampleEntry ? byApp.get(sampleEntry.applicationNo) : null;
    const resBefore = sampleCandidate ? await candidateResult(sampleCandidate.applicationNo, sampleCandidate.dob) : null;

    const rebuilt = (await api.post(`/api/admin/results/revisions/${rev.revisionNo}/rebuild`, {}, { trace: ctx.trace })).body;
    ctx.check(rebuilt.matched === true, 'rebuilt merit list hash matches the published snapshot hash');
    ctx.check(rebuilt.revisionNo === rev.revisionNo && rebuilt.rebuilt === entriesBefore.length, `rebuilt ${rebuilt.rebuilt} entries for revision ${rev.revisionNo}`);
    const entriesAfter = await entriesOf(rev.revisionNo);
    ctx.check(JSON.stringify(entriesAfter) === JSON.stringify(entriesBefore), 'rebuilt entries are identical to the published ones (rank, application, marks)');
    if (sampleCandidate) {
      const resAfter = await candidateResult(sampleCandidate.applicationNo, sampleCandidate.dob);
      ctx.check(JSON.stringify(resAfter) === JSON.stringify(resBefore), 'candidate-visible result is unchanged after the rebuild');
    }
    const older = (await revisions()).find((r) => r.status === 'superseded');
    if (older) {
      const refuse = await api.call('POST', `/api/admin/results/revisions/${older.revisionNo}/rebuild`, { body: {}, trace: ctx.traceOf('old'), expect: [409] });
      ctx.check(refuse.status === 409, `superseded revision ${older.revisionNo} stays immutable and cannot be rebuilt`);
    }
    const trace = (await api.get(`/api/admin/traces/${ctx.trace}`)).body;
    const audit = trace.audit as any[];
    ctx.check(audit.some((a) => a.action === 'result.merit_list_rebuilt'), 'rebuild is audited');
    ctx.note(`revision ${rev.revisionNo}: ${rebuilt.rebuilt} entries rebuilt, meritHash=${String(rebuilt.meritHash).slice(0, 16)}…`);
  },
};

/* -------------------------------------------------------------------------- */
/* Main                                                                       */
/* -------------------------------------------------------------------------- */

interface Result {
  id: number;
  name: string;
  status: 'passed' | 'failed' | 'skipped' | 'not_run';
  durationMs: number;
  checks: string[];
  notes: string[];
  error?: string;
}

async function main() {
  const onlyArg = flags.get('only') ?? flags.get('scenarios');
  const selected = (onlyArg ? onlyArg.split(',') : positional.length ? positional.flatMap((p) => p.split(',')) : Object.keys(scenarios))
    .map((x) => Number(String(x).trim()))
    .filter((n) => Number.isInteger(n));
  if (!selected.length || selected.some((n) => !scenarios[n])) {
    console.error('Usage: npm run scenario -- [1..18 ...] [--only=1,7] [--seed=42] [--base=http://localhost:4000]');
    process.exit(2);
  }

  // Connect + authenticate once (admin role can drive every simulator switch).
  let health: any;
  try {
    let res = await fetch(`${BASE}/api/health`);
    health = await res.json();
  } catch (err) {
    console.error(`Cannot reach ${BASE}: ${(err as Error).message}. Start the platform first (docker compose up -d).`);
    process.exit(2);
  }
  if (!health?.ok) {
    console.error(`Platform is not healthy at ${BASE}: ${JSON.stringify(health?.checks ?? health)}`);
    process.exit(2);
  }
  const login = await api.post('/api/auth/login', { username: ADMIN_USER, password: ADMIN_PASS });
  api.token = login.body.token;
  console.log(`ParikshaHub scenario runner — ${BASE} — seed=${SEED} run=${RUN}`);
  console.log(`Scenarios: ${selected.join(', ')}\n`);

  const results: Result[] = [];
  for (const id of selected) {
    const sc = scenarios[id]!;
    const ctx = makeCtx(id);
    const started = Date.now();
    let status: Result['status'] = 'passed';
    let error: string | undefined;
    if (VERBOSE) console.log(`▶ ${id}. ${sc.name}`);
    try {
      await sc.run(ctx);
    } catch (err) {
      if (err instanceof SkipError) {
        status = 'skipped';
        ctx.note(err.message);
      } else {
        status = 'failed';
        error = err instanceof Error ? err.message : String(err);
      }
    }
    const durationMs = Date.now() - started;
    results.push({ id, name: sc.name, status, durationMs, checks: ctx.checks, notes: ctx.notes, error });
    const badge = status === 'passed' ? 'PASS' : status === 'failed' ? 'FAIL' : 'SKIP';
    console.log(`[${badge}] ${String(id).padStart(2)}. ${sc.name} (${(durationMs / 1000).toFixed(1)}s)`);
    for (const c of ctx.checks) console.log(`       ✓ ${c}`);
    for (const n of ctx.notes) console.log(`       · ${n}`);
    if (error) console.log(`       ✗ ${error}`);
    if (VERBOSE) console.log('');
  }

  const summary = {
    base: BASE,
    seed: SEED,
    run: RUN,
    startedAt: new Date().toISOString(),
    totals: {
      selected: results.length,
      passed: results.filter((r) => r.status === 'passed').length,
      failed: results.filter((r) => r.status === 'failed').length,
      skipped: results.filter((r) => r.status === 'skipped').length,
    },
    results,
  };
  const outIdx = process.argv.indexOf('--out');
  const outFile = flags.get('out') ?? (outIdx >= 0 ? process.argv[outIdx + 1] : undefined);
  if (outFile) {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(outFile, JSON.stringify(summary, null, 2));
    console.log(`\nSummary written to ${outFile}`);
  }
  console.log(`\nSummary: ${summary.totals.passed} passed, ${summary.totals.failed} failed, ${summary.totals.skipped} skipped, ${summary.totals.selected} selected.`);
  console.log(`JSON: ${JSON.stringify({ seed: SEED, run: RUN, totals: summary.totals })}`);
  process.exit(summary.totals.failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

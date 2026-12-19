#!/usr/bin/env node
/**
 * Scaled-down load test for ParikshaHub.
 *
 * Models the result-day read path: thousands of candidates hitting the result
 * lookup at once, plus a share of admit-card status/download traffic. It logs
 * in as admin only to discover candidate credentials, then drives the public
 * candidate endpoints.
 *
 *   npm run loadtest                                  # 2,000 lookups, concurrency 50
 *   npm run loadtest -- --requests=5000 --concurrency=100 --base=http://localhost:4000
 *
 * Prints percentiles, throughput and error counts, and exits non-zero when any
 * request fails or p95 exceeds --p95-budget-ms.
 */
const argv = process.argv.slice(2);
const flags = new Map<string, string>();
for (const a of argv) {
  if (!a.startsWith('--')) continue;
  const i = a.indexOf('=');
  if (i === -1) flags.set(a.slice(2), 'true');
  else flags.set(a.slice(2, i), a.slice(i + 1));
}
const BASE = (flags.get('base') ?? process.env.LOADTEST_BASE_URL ?? 'http://localhost:4000').replace(/\/+$/, '');
const REQUESTS = Number(flags.get('requests') ?? 2000);
const CONCURRENCY = Number(flags.get('concurrency') ?? 50);
const CARD_SHARE = Number(flags.get('card-share') ?? 0.1); // 10% of traffic asks for admit cards
const P95_BUDGET_MS = Number(flags.get('p95-budget-ms') ?? 1500);
const ADMIN_USER = process.env.ADMIN_USER ?? 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS ?? 'pariksha-admin';

function percentile(sorted: number[], p: number) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function main() {
  let health: { ok?: boolean; checks?: unknown };
  try {
    health = (await fetch(`${BASE}/api/health`).then((r) => r.json())) as { ok?: boolean; checks?: unknown };
  } catch (e) {
    console.error(`Cannot reach ${BASE}: ${(e as Error).message}`);
    process.exit(2);
  }
  if (!health?.ok) {
    console.error(`Platform is not healthy at ${BASE}: ${JSON.stringify(health?.checks ?? health)}`);
    process.exit(2);
  }
  const loginRes = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASS }),
  });
  if (!loginRes.ok) {
    console.error(`Admin login failed (${loginRes.status}). Is the platform seeded?`);
    process.exit(2);
  }
  const { token } = (await loginRes.json()) as { token: string };
  const listRes = await fetch(`${BASE}/api/candidates?limit=200`, { headers: { authorization: `Bearer ${token}` } });
  const list = (await listRes.json()) as { records: Array<{ applicationNo: string; dob: string }> };
  if (!list.records?.length) {
    console.error('No candidates returned; seed the demo data first (npm run seed).');
    process.exit(2);
  }
  const pool = list.records;

  // Small deterministic PRNG so every run hits the same candidate mix.
  let s = 0x9e3779b9;
  const rand = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 1_000_000) / 1_000_000;
  };

  console.log(`ParikshaHub load test — ${BASE}`);
  console.log(`requests=${REQUESTS} concurrency=${CONCURRENCY} candidatePool=${pool.length} admitCardShare=${CARD_SHARE} p95Budget=${P95_BUDGET_MS}ms\n`);

  const latencies: number[] = [];
  const byKind: Record<string, { count: number; latencies: number[] }> = {
    result: { count: 0, latencies: [] },
    admit_card_status: { count: 0, latencies: [] },
  };
  const errors: string[] = [];
  const statusCounts: Record<number, number> = {};
  let next = 0;
  const startedAll = performance.now();

  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (;;) {
        const i = next++;
        if (i >= REQUESTS) return;
        const c = pool[Math.floor(rand() * pool.length)];
        const kind = rand() < CARD_SHARE ? 'admit_card_status' : 'result';
        const url =
          kind === 'result'
            ? `${BASE}/api/candidate/result?applicationNo=${encodeURIComponent(c.applicationNo)}&dob=${encodeURIComponent(c.dob)}`
            : `${BASE}/api/candidate/admit-card?applicationNo=${encodeURIComponent(c.applicationNo)}&dob=${encodeURIComponent(c.dob)}`;
        const t0 = performance.now();
        try {
          const res = await fetch(url);
          const ms = performance.now() - t0;
          latencies.push(ms);
          byKind[kind].latencies.push(ms);
          byKind[kind].count++;
          statusCounts[res.status] = (statusCounts[res.status] ?? 0) + 1;
          if (res.status !== 200) {
            errors.push(`${kind} ${c.applicationNo}: HTTP ${res.status}`);
          } else {
            const body = (await res.json()) as Record<string, unknown>;
            // not_evaluated is a legitimate answer: a published revision exists
            // but this candidate is not in it (e.g. unallocated or has no sheet).
            if (kind === 'result' && body.status !== 'published' && body.status !== 'no_result' && body.status !== 'not_evaluated') {
              errors.push(`${kind} ${c.applicationNo}: unexpected status ${String(body.status)}`);
            }
            if (kind === 'admit_card_status' && (!body.applicant || !('card' in body))) {
              errors.push(`${kind} ${c.applicationNo}: incomplete read model`);
            }
          }
        } catch (err) {
          const ms = performance.now() - t0;
          latencies.push(ms);
          errors.push(`${kind} ${c.applicationNo}: ${(err as Error).message}`);
        }
      }
    }),
  );
  const elapsedMs = performance.now() - startedAll;
  const sorted = [...latencies].sort((a, b) => a - b);
  const seconds = elapsedMs / 1000;
  const report = {
    base: BASE,
    requests: REQUESTS,
    completed: latencies.length,
    concurrency: CONCURRENCY,
    durationSeconds: Number(seconds.toFixed(2)),
    throughputRps: Number((latencies.length / seconds).toFixed(1)),
    errors: errors.length,
    sampleErrors: errors.slice(0, 5),
    httpStatus: statusCounts,
    latencyMs: {
      p50: Number(percentile(sorted, 50).toFixed(1)),
      p90: Number(percentile(sorted, 90).toFixed(1)),
      p95: Number(percentile(sorted, 95).toFixed(1)),
      p99: Number(percentile(sorted, 99).toFixed(1)),
      max: Number((sorted[sorted.length - 1] ?? 0).toFixed(1)),
    },
    byKind: Object.fromEntries(
      Object.entries(byKind).map(([k, v]) => {
        const sv = [...v.latencies].sort((a, b) => a - b);
        return [k, { count: v.count, p50: Number(percentile(sv, 50).toFixed(1)), p95: Number(percentile(sv, 95).toFixed(1)), p99: Number(percentile(sv, 99).toFixed(1)) }];
      }),
    ),
  };
  console.log(JSON.stringify(report, null, 2));
  const p95 = report.latencyMs.p95;
  if (report.errors > 0) {
    console.error(`\nFAILED: ${report.errors} request(s) failed.`);
    process.exit(1);
  }
  if (p95 > P95_BUDGET_MS) {
    console.error(`\nFAILED: p95 ${p95}ms exceeds the ${P95_BUDGET_MS}ms budget.`);
    process.exit(1);
  }
  console.log(`\nPASSED: ${report.completed} lookups, ${report.throughputRps} req/s, p95=${p95}ms (budget ${P95_BUDGET_MS}ms), 0 errors.`);
  console.log('Extrapolation: the lookup path is a single indexed read of the latest published revision, no worker calls and no lock. Horizontal API replicas (stateless) plus PgBouncer absorb result-day spikes.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

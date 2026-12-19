# ParikshaHub — Operations document

This document covers how the platform is deployed, what happens on admit-card release day and result day, what scales and what breaks first, how queues drain and recover, how marks and money stay correct, what to monitor, and what it costs.

All local measurements below were taken on a single Windows development machine running the API (`tsx`), one worker in-process, and the four backing services in Docker Desktop. They are small-sample numbers intended to show the shape of the system and the order of magnitude, not a production benchmark. Extrapolations are labelled as such.

---

## 1. Deployed setup

### 1.1 Free public deployment (single container)

`render.yaml` describes one Render **free** Docker web service:

- Built from the repository `Dockerfile` (multi-stage: API `dist` + built `apps/web/dist`).
- Start command: `migrate.js && seed.js && index.js` — migrations and the idempotent seed run on every boot, so a cold start on a fresh database produces demo data; an existing database is left untouched.
- `RUN_WORKERS=1`: outbox relay, Rabbit consumers, BullMQ workers and sweepers run inside the API process.
- `STATIC_DIR=/app/apps/web/dist`: the same origin serves the SPA and all SPA routes.
- `RENDER` injects `PORT`; health check is `GET /api/health`.

Managed backing services (free tiers, filled in the Render dashboard):

| Concern | Service | Notes |
| --- | --- | --- |
| PostgreSQL | Neon free | `DATABASE_URL`; SSL required |
| Redis | Upstash free | `REDIS_URL` (`rediss://…`); BullMQ connects over TLS |
| RabbitMQ | CloudAMQP Little Lemur | `RABBIT_URL` (`amqps://…`); optional — if empty the relay runs in-process consumers |
| Object storage | Cloudflare R2 free tier | `S3_ENDPOINT=https://<account>.r2.cloudflarestorage.com`, `S3_REGION=auto`, bucket + API token |

Free-tier caveats to know up front:

- The free Render service sleeps after inactivity; the first request cold-starts it (tens of seconds), so scheduled result publication and background retries only run while it is awake. For a demo, open the URL before testing.
- Neon free branch storage and Upstash free command limits are small; the demo dataset is tiny (72 applicants, ~2,000 rows in normal use) and fits comfortably. The load test's ~2,000 requests are also within Upstash's free range.
- `RABBIT_URL` may be left empty to avoid managing a broker; RabbitMQ is still exercised locally in Compose.

### 1.2 Local full stack (Compose)

`docker compose up --build` runs Postgres, Redis, RabbitMQ, SeaweedFS (S3), the API (`RUN_WORKERS=0`, serves web static) and a separate worker container. This is the topology to use when demonstrating worker scaling or killing the worker container.

### 1.3 Configuration and secrets

- `AUTH_SECRET` and `QR_SECRET` must be strong random values in production (Render blueprint uses `generateValue: true`). Rotating `AUTH_SECRET` invalidates all sessions; rotating `QR_SECRET` invalidates already-printed QR tokens.
- `PUBLIC_BASE_URL` is the public origin embedded in QR verification links; `DEPT_WEBHOOK_BASE_URL` is where signed department webhooks are posted (defaults to the API host).
- Never commit `.env`. Demo credentials are intentionally public and documented in the README; they only exist for the fictional dataset.

### 1.4 Deployment procedure

1. Push the repository (public GitHub repo, no secrets).
2. Create Neon/Upstash/CloudAMQP/R2 resources and copy connection strings.
3. Render → New → Blueprint → select repo (`render.yaml`) and fill the `sync: false` variables.
4. Wait for `/api/health` to return `ok: true` with all checks true (with R2 configured) or postgres/redis/rabbitmq true.
5. Open the URL, sign in with the demo accounts, and optionally run `npm run scenario -- --only=1,2,4,7,10 --base=https://<service>.onrender.com` from any machine.
6. For local Compose: `docker compose up --build`, then `docker compose down -v` to reset.

---

## 2. Admit-card release

### 2.1 Workload

- 9 lakh candidates, one PDF per candidate with photo, centre, shift and QR token.
- Release window: ~48 hours for downloads; the bulk push creates all cards in the background.
- Typical sizes: a generated PDF is a few hundred KB; 9 lakh cards ≈ hundreds of GB in object storage, plus the same again in egress over the download window.

### 2.2 How the system handles it

1. **Create the batch** (`POST /api/admit-cards/generate`) in one short transaction: inserts the batch, enqueues chunked `admit_card_items` (1,000 per insert), emits `admit.batch.created`, returns immediately.
2. **Fan-out and generate** (`admit-cards` queue, concurrency 8 per worker): `generate-bulk` walks pending items and generates each card: PDF + QR token → S3, card row active, `admit.card.issued`, optional notification. Progress is visible through `GET /api/admit-cards/batches/:id` and `/api/admit-cards/stats`.
3. **Crash recovery**: the batch is just rows. A killed worker's BullMQ job is retried after the lock expires and resumes at unfinished items; on boot `resumePendingWork` re-enqueues pending `pending` batches. Card creation is idempotent per applicant (one active card, version incremented only when reissued), so a resumed run has no gaps and no duplicates.
4. **Urgent lane**: `admit.reissue.requested` (photo change, centre move, manual reissue) enqueues `generate-one` at **priority 1** with job id `admit-one-<batchId>-<applicantId>`, ahead of bulk jobs at priority 10. Only that candidate's card is regenerated; the old row becomes `invalid` and its QR token stops verifying.
5. **Download storm**: status and PDF endpoints read `admit_cards` / object storage only; they never call workers or scoring. Status responses are small indexed reads; downloads are object-storage reads. Under generation load the read path stays independent.

### 2.3 Measured locally

| Test | Result |
| --- | --- |
| Scenario 4 — bulk generate for 55 eligible candidates, worker + API in-process | batch completed in **~1.0 s** (scenario wall time), 0 gaps/duplicates |
| Scenario 6 — 90 admit-card status lookups at concurrency 12 **while generation was running** | **p50 = 78 ms, p95 = 94 ms, max = 200 ms**, zero errors |
| Crash test (Vitest `admit-cards.test.ts`) — worker stops halfway through a batch, then resumes | all remaining cards generated, no duplicate active cards, old cards invalid |

### 2.4 Extrapolation to 9 lakh and what to do

A single demo worker generates ~55 cards/s including PDF + QR + S3 put in the same process. Pure PDF/QR generation is CPU-bound; S3 puts are network-bound. Rough planning figures (to be validated with a k6/artillery run on production-class hardware):

- **CPU per card:** ~20–60 ms PDF render + QR; at 4 vCPU per worker, 2–4 PDF-heavy replicas ≈ 60–150 cards/s.
- **9 lakh cards at ~100 cards/s ≈ 2.5 hours** of bulk generation; comfortably inside the 48 h window, and the release can start earlier.
- **Queue:** BullMQ holds the batches in Redis; per-item jobs are only created by the batch dispatcher as it walks, keeping Redis memory proportional to in-flight work (item rows live in Postgres).
- **Downloads:** serving 9 lakh PDFs over 48 h averages ~5/s, with peaks concentrated in the first hours. Put Cloudflare/CDN in front of the PDF endpoint (signed URLs with short TTL) so S3 egress and the API stay small; the API only issues the status/URL.
- **Scale command:** `docker compose up -d --scale worker=4` (or Run `worker-main.js` on more hosts). Workers are safe to duplicate: deterministic job ids, one active card per applicant, unique item rows.

---

## 3. Result day

### 3.1 Workload

- ~20 lakh result lookups in the first hour (≈ 556 req/s average; assume 2–3× bursts, so 1,000–1,700 req/s).
- ~9 lakh notifications within 30 minutes of publication (≈ 500/s); SMS vendor cap **100/s** and silently drops ~2%.
- ~40 departments receive signed merit-list notifications; one may be down for a day.
- Candidates must not see results before the announced minute; lookups must keep working even if scoring workers are stopped.

### 3.2 How the system handles it

- **Atomic publish:** `publishRevision` verifies the gate (all sheets scored, none in review, no pending rescores), writes `result_revisions` + `result_entries` and the `result.published` outbox event in one transaction. Candidate lookups read only `result_revisions` / `result_entries` keyed by `(revision_id, applicant_id)` (unique index) — no joins to scoring tables, no aggregation at read time.
- **Announced minute:** a scheduled revision has `announced_at`; the candidate lookup filters on `published_at <= platform clock now`, and the worker sweeper `publishDueRevisions` publishes it when the clock reaches the minute. Nobody sees it earlier; at the minute it appears for everyone at once.
- **Lookups stay up without scoring:** stop the worker or scoring queue; lookups still serve from the published snapshot. Results are rebuilt from stored history only on explicit `rebuild` (current published revision).
- **Notifications:** `result.published` creates one SMS notification per candidate (9,00,000 rows), then the notifications worker dispatches with receipt timeouts; failures/timeouts fall back to WhatsApp then email, with a unique `(applicant, channel, event)` key guaranteeing no duplicate.
- **Departments:** `result.published` creates one delivery per department with its signed payload; `deliver` jobs retry with exponential backoff up to 1 h between attempts and never give up.

### 3.3 Measured locally

| Test | Result |
| --- | --- |
| `npm run loadtest` — 2,000 requests, concurrency 50, 10% admit-card status traffic, 1 API process, local Docker Postgres | **206 req/s**, 0 errors, **p50 = 227 ms, p95 = 309 ms, p99 = 399 ms, max = 494 ms** (budget 1,500 ms) |
| Scenario 12 — 120 candidate lookups at concurrency 20 right after scheduled publication | **p50 = 92 ms, p95 = 129 ms, max = 138 ms**, zero errors |
| Scenario 13 — publish for 76 candidates with **all SMS silently dropped** | 76 SMS failed → 76 WhatsApp delivered; 152 rows total; **duplicate channels = 0**; all reached |
| Scenario 14 — correction revision changing 75 ranks, one department endpoint down | department failed once while down, then delivered on attempt 2; ranks/changes delivered to every affected department |

### 3.4 Extrapolation to 20 lakh lookups / hour

- One API process on the dev machine sustained **~206 req/s at p95 309 ms** with local Postgres. To reach **~2,000 req/s peak** (2–3× the 556/s average) you need roughly **8–10 stateless API replicas** behind a load balancer, or fewer if each replica is larger, plus **PgBouncer/Neon pooler** so the database sees a bounded connection pool. The bottleneck is Postgres CPU/IO on the primary-key/unique-index lookup, not locks: lookups are read-only single-row reads.
- Add a short-TTL cache/CDN in front of the static result page if the same response is repeatedly requested, and keep the API stateless (signed tokens, no server sessions) so replicas scale horizontally.
- **Notifications at scale:** 9 lakh messages in 30 minutes is 500/s. The simulated SMS vendor is capped at 100/s by design (the simulator exposes drop rate and receipt delay; a production adapter would own the token bucket). With a hard 100/s SMS cap, SMS alone needs ~2.5 h for 9 lakh; the design therefore (a) sends SMS first with the receipt-timeout fallback to WhatsApp/email, (b) lets the notifications queue scale horizontally (concurrency 4 per worker × N workers), and (c) retries/reconciles via the 600 ms sweeper. In production, split the 9 lakh across vendors/parallel numbers or start sending as each candidate's revision row is confirmed rather than after all rows are written; the current implementation writes all notification rows in the publish transaction and dispatches asynchronously.
- **Cost of notification fan-out in Postgres:** 9 lakh inserts in one transaction is heavy. For real scale, create notifications in batches from the outbox consumer (cursor over `result_entries`) instead of a single insert statement; the current demo writes them in one transaction for 72 candidates, which is why the atomicity is trivially correct here.

---

## 4. What scales, what breaks first

| Component | Scales by | Notes |
| --- | --- | --- |
| API (Express) | Horizontal replicas | Stateless tokens; no in-memory sessions; SPA served statically or via CDN |
| Admit-card workers | More worker processes/replicas | Queue concurrency 8 each; urgent lane always preempts bulk (`generate-one` priority 1 vs `generate-bulk` 10) |
| Scoring workers | More replicas | Queue concurrency 1 per worker keeps each worker's writes ordered; correctness does not rely on a single worker (unique keys, job ids) |
| Notification workers | More replicas | Receipt timeouts and sweeper reconcile; unique key prevents duplicates across workers |
| Department delivery workers | More replicas | Retry schedule owned by `next_attempt_at` in Postgres, not in memory |
| RabbitMQ consumers | More replicas | One queue per consumer; inbox dedupes; DLX catches failures |
| Outbox relay | Single publisher per deployment is expected | Multiple relays are safe because `published_at` is set with a conditional update; throughput can be raised by running targeted relays |
| PostgreSQL | Vertical first, then read replicas/partitioning | Single writer; the first bottleneck at volume |
| Redis | Vertical | Queue metadata only (bounded by removeOnComplete/Fail counts) |

**Order in which things break under a real result-day load:**

1. **SMS vendor rate limit / drops** — already expected by design; fallback and per-channel dedupe absorb it. If all channels are slow, notifications queue backs up but nothing is lost.
2. **Single PostgreSQL primary (connections + write IOPS)** — 9 lakh notification inserts + department deliveries + outbox rows in one publication transaction is the first wall. Mitigate with batched consumer inserts, PgBouncer, and a larger instance; then partition `result_entries`/`notifications` by revision.
3. **API process CPU / event loop on a single small container** — the read path is cheap, but 556–2,000 req/s needs 6–10 small replicas or 2–3 larger ones. On free hosting the single free instance will queue long before that.
4. **PDF generation CPU & object-storage egress** during admit-card release — add worker replicas and put a CDN in front of downloads.
5. **Redis memory** if `removeOnComplete` limits are raised without bound — keep retention bounded.
6. **RabbitMQ / outbox relay lag** — bounded batches of 200 every 150 ms; if consumers fall behind, outbox `published_at` backlog is the visible metric. Consumers are horizontally scalable.
7. **Department endpoints** — slow or down receivers only grow `department_deliveries.pending` and their `next_attempt_at` schedule; they never block publication because delivery rows are created inside the consumer, not the publish transaction, and each delivery is a separate job.

---

## 5. How queues drain and recover

- **Defaults:** 5 attempts per job, exponential backoff from 2 s; a 30 s BullMQ lock and 10 s stalled check mean a killed worker's job is picked up by another worker and retried.
- **Priorities:** `generate-one` (1) > `dispatch` notifications (3) > `deliver` departments (4) > `process-sheet` (5) > `rescore-shift` (8) > `generate-bulk` (10) > `normalise` (20). Urgent reissues overtake bulk card runs; normalisation runs after scoring is idle.
- **Delayed retries:** department deliveries are re-enqueued by the 900 ms sweeper from `next_attempt_at`, computed as `min(base × 2^attempts, max)` (base 2 s, max 1 h, both tunable via the simulator/key `dept.retryBaseMs`/`dept.retryMaxMs`).
- **Notification sweep:** every 600 ms, `queued` rows are re-enqueued and `sent` rows past the receipt deadline are reconciled (marked failed → next channel).
- **Publication sweep:** every 700 ms, scheduled revisions whose `announced_at <= clock now` are published.
- **On worker boot:** `resumePendingWork` re-enqueues queued notifications, pending admit batches, and flushes the outbox. Combined with the sweepers, a crash loses no work.
- **Dead letters:** failed BullMQ jobs stay in Redis (`removeOnFail` keeps the last 5,000); Rabbit consumer failures go to `parikshahub.dlx`; admit-card items that exceed attempts are marked failed on the batch so the batch completes and the failure is visible.
- **Draining after an outage:** restart the worker (or scale it); sweepers pick up pending rows within a second, delayed deliveries fire when `next_attempt_at` passes, retried jobs resume from BullMQ. To force-drain from the UI/API: `POST /api/admin/outbox/flush` (one batch) or `/flush-all` (ops role).

---

## 6. How marks and money stay correct

### Money

- One `payments` row per applicant; a second successful gateway event for the same payment is a no-op (dedupe by `eventId` stored in processed events, and guarded update `where status != 'paid'`).
- Amount mismatch callbacks are rejected without changing state.
- Waivers create a `waived` payment without checkout; no money moves.
- Objection fee rows are unique per objection; `pay` transitions `unpaid → paid` once; `resolve` transitions once and only `upheld` refunds `paid → refunded` once, with a unique `refundId`.
- Every transition writes an audit row and an outbox event in the same transaction.

### Marks

- Answer key versions are immutable; a revision inserts a new version and emits `key.revised` v2. Score history has unique `(sheet, key_version)` rows; score rows reference the key version and sheet. Every mark traces back to sheet image (object storage), key version and normalisation version (Invariant 5).
- `process-sheet`/`rescore-shift` jobs are idempotent: a retried or replayed job cannot add a second score for the same key version.
- Normalisation is versioned (`normalisation_versions`) and computed from the current scores; a new version is produced when scores change and the publication gate uses the latest.
- Attendance is ordered by `occurredAt`; absent sheets are flagged and unscored; a newer `present` event requeues scoring.
- The publication gate checks: no unscored readable sheet, no pending manual review, no in-flight rescore, keys final. Publication writes immutable snapshots (`result_revisions`, `result_entries`) and a merit hash; rebuild recomputes and compares.
- The injectable clock (`app_clock`) controls announced minutes and retries, so scheduled publication and deadline behaviour are testable without waiting and cannot drift per process.

---

## 7. Monitoring and alerts

Signals available today:

| Signal | Where | Suggested alert |
| --- | --- | --- |
| Dependency health | `GET /api/health` (`ok`, `checks`) | Alert after 2 consecutive failures (2xx expected; `ok:false` on dependency down) |
| Outbox backlog | `GET /api/admin/outbox` (`counts.unpublished`) | Warn > 100 for 2 min; page > 1,000 |
| Publication gate blockers | `GET /api/admin/results/gate` | Warn if gate not ok near announced time |
| Scoring progress | `GET /api/admin/scoring/overview` (`sheets.scored` / `manualReview` / `invalid`, `absent`) | Alert if `manualReview` or `invalid` rises unexpectedly; watch rate of scoring before an announced minute |
| Notifications | `GET /api/admin/notifications/stats`, `.../coverage?eventKey=…` | Alert if `failed` grows without `delivered` recovery; coverage `duplicateChannels > 0` or `reached < applicantsWithNotification` after the send window |
| Department deliveries | `GET /api/admin/departments/deliveries` (`counts.pending`, `attempts`, `lastError`) | Warn pending > 0 for > 10 min; page if a department pending > 30 min or attempts > 6 |
| Admit-card batches | `GET /api/admit-cards/stats`, `/batches/:id` | Alert if a batch stays `pending`/`running` with no progress for 10 min |
| Queue failures / logs | pino JSON logs (`job failed`, `queue error`, `rabbit connection error`, `department delivery failed`) | Alert on sustained error rate; capture `traceId`/`jobId` from logs |
| Load test / synthetic checks | `npm run loadtest` or external uptime check | Run before each result window; p95 budget 1,500 ms local, tighter in prod |
| DB size / connections | provider metrics (Neon) or `pg_stat_activity` | Connections > 80% pool; storage > 80% quota |
| DLX depth | RabbitMQ management (`parikshahub.dlx`) | Alert on any message |

Every API response carries `x-trace-id`; `GET /api/admin/traces/:traceId` shows the audit entries and outbox events for one action, so an alert can be followed straight to the failing command. The developer-facing Event log and Engineering pages are not part of the product UI; use the API (or the scenario runner) for trace lookups.

---

## 8. Rough monthly cost

### Demo / free-tier deployment (what this repository targets)

| Item | Monthly |
| --- | --- |
| Render free Docker web service | $0 (sleeps when idle) |
| Neon free Postgres | $0 |
| Upstash free Redis | $0 |
| CloudAMQP Little Lemur (optional) | $0 |
| Cloudflare R2 free tier (10 GB storage, no egress fees) | $0 |
| Domain (optional) | ~$1–2/mo amortised |
| **Total** | **~$0–2** |

Beyond free limits (numbers are rough list prices in USD, check current pricing): Render Starter instance ~$7/mo; Neon Launch ~$19/mo; Upstash pay-as-you-go usage-based (a few dollars at demo volumes); CloudAMQP dedicated plans from ~$15–30/mo; R2 storage $0.015/GB-month beyond 10 GB (9 lakh admit-card PDFs at ~300 KB avg ≈ 270 GB ≈ **$4/mo**, egress free).

### Rough production-shaped estimate (result day at full scale)

| Component | Rough sizing | Order of magnitude / month |
| --- | --- | --- |
| API replicas | 6–10 small instances / 2–3 medium, autoscaled | $50–200 |
| Worker replicas | 4–8 small/medium (PDF, scoring, notifications) | $50–200 |
| PostgreSQL | managed HA, 4–8 vCPU, hundreds of GB, backups | $200–600 |
| Redis | managed, small/medium | $20–60 |
| RabbitMQ | managed HA | $50–150 |
| Object storage + CDN | ~300 GB cards + result page CDN | $10–60 |
| SMS / WhatsApp / email | 9 lakh messages per result publication; SMS in India roughly ₹0.15–0.25 each before volume discounts, WhatsApp higher | **dominant variable cost**; tens of thousands of rupees per full result broadcast if all SMS; email is near-zero marginal cost |
| Observability | hosted logs/metrics | $20–100 |
| **Total excluding messaging** | | **roughly $400–1,400 / month** |

The single biggest lever is messaging cost: use SMS only for the first attempt where it adds value, then WhatsApp/email, and batch by vendor pricing. The second is Postgres sizing and indexing for `result_entries`.

---

## 9. Runbooks

| Situation | Action |
| --- | --- |
| Fresh local environment | `docker compose up --build`; reset with `docker compose down -v` |
| Reset demo data without dropping infra | `FORCE_SEED=1 npm run seed` (PowerShell: `$env:FORCE_SEED='1'; npm run seed`) |
| Scale workers | `docker compose up -d --scale worker=3`; for bare processes start more `node apps/api/dist/worker-main.js` |
| Worker killed mid-batch | Restart the worker; BullMQ retries locked jobs and `resumePendingWork` re-enqueues pending batches |
| Worker only (simulate scoring outage) | `docker compose stop worker`; publication and lookups stay up on the read model; start it again to drain |
| Department endpoint down | Toggle outage via `POST /api/admin/departments/:code/outage` or UI; deliveries back off and deliver when restored |
| Freeze/set platform time | `POST /api/admin/clock { now: ISO|null }` (developer API; the UI no longer exposes clock controls); reset to wall clock when done |
| Outbox stalled | Check RabbitMQ; `POST /api/admin/outbox/flush`; when `RABBIT_URL` is empty the relay dispatches in-process |
| Notifications not delivered | Check `notifications/stats`, run coverage check for the event key, inspect simulator drop rates, verify worker is running |
| Result published at wrong time | Confirm revision `announcedAt` vs platform clock; lookups reject future revisions by design |
| Suspected duplicate marks / money | Check audit by trace, `GET /api/admin/traces/:traceId`; unique constraints on payment/scores/notifications should prevent duplicates — if a violation appears, capture the trace before any manual fix |

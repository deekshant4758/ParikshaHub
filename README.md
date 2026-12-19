# ParikshaHub

Exam operations platform for the **Saptagiri State Recruitment Board** (a fictional board, demo data only). It covers one recruitment cycle end to end: candidate applications and fees, centre and seat allocation, admit cards with QR verification, hub-based OMR ingestion, answer-key revisions and objections, scoring and normalisation, gated result publication with merit lists, candidate notifications and signed hand-offs to recruiting departments.

> **Live URL:** <https://parikshahub-bb4v.onrender.com> — hosted on Render (free tier, so the first request after idle may take a moment to wake).
>
> **Walkthrough video:** _link to be added before submission._

Every screen in the web app is wired to the real API and database — there are no static mock screens. The UI uses a restrained operational design: a cool light canvas, white cards with thin borders, deep-blue primary actions, Inter for text and IBM Plex Mono for identifiers and hashes.

---

## Contents

- [Quick start (one command)](#quick-start-one-command)
- [Demo logins](#demo-logins)
- [What you can do in the UI](#what-you-can-do-in-the-ui)
- [Running tests and verification](#running-tests-and-verification)
- [Scaling and running the worker separately](#scaling-and-running-the-worker-separately)
- [Free hosting from scratch](#free-hosting-from-scratch)
- [Environment variables](#environment-variables)
- [Repository layout](#repository-layout)
- [Documentation index](#documentation-index)

---

## Quick start (one command)

Prerequisites: **Docker Desktop** (with Compose v2). Node.js 22+ is only needed for running tests or scripts on the host.

```bash
git clone <your-repo-url> parikshahub && cd parikshahub
docker compose up --build
```

On first start the `api` container runs database migrations, seeds the demo cycle (72 applicants, centres, answer keys, allocations, admit cards, a published result revision and the signed department webhooks), then serves both the API and the built web app.

| URL | What |
| --- | --- |
| <http://localhost:4000> | Web app (landing page, staff console, candidate portal) |
| <http://localhost:4000/api/health> | Liveness + dependency checks (Postgres, Redis, RabbitMQ, object storage) |
| <http://localhost:4000/api/meta> | Cycle metadata used by the landing page |
| <http://localhost:15673> | RabbitMQ management UI (`pariksha` / `pariksha`) |

The compose stack runs:

| Service | Image / build | Port | Role |
| --- | --- | --- | --- |
| `postgres` | `postgres:16-alpine` | 55432 | System of record, Drizzle migrations |
| `redis` | `redis:7-alpine` | 56379 | BullMQ queues, priority lanes, rate limiting |
| `rabbitmq` | `rabbitmq:3.13-management-alpine` | 5673 / 15673 | Domain-event broker (topic exchange + DLX) |
| `objectstore` | SeaweedFS S3 gateway | 9000 | S3-compatible storage for admit-card PDFs |
| `api` | built from `Dockerfile` | 4000 | Express API, serves `apps/web/dist`, `RUN_WORKERS=0` |
| `worker` | built from `Dockerfile` | — | Outbox relay, Rabbit consumers and BullMQ workers (`RUN_WORKERS=0` container since the workers own lanes in `worker-main.ts`) |

Reset everything (drops volumes and re-seeds):

```bash
docker compose down -v && docker compose up --build
```

### Running without the worker container

The single-container profile (`RUN_WORKERS=1`) starts the same worker loops inside the API process. This is what the free-hosting blueprint uses. To mix and match locally after `docker compose up`, you can stop the worker container (`docker compose stop worker`) only if the API was started with `RUN_WORKERS=1`; otherwise keep both running.

### Running on the host (development)

```bash
docker compose up -d postgres redis rabbitmq objectstore   # backing services only
cp .env.example .env                                        # adjust if you change ports
npm install
npm run db:migrate -w apps/api
npm run seed -w apps/api                                    # idempotent; FORCE_SEED=1 to wipe + reseed
npm run dev:api                                             # http://localhost:4000 (RUN_WORKERS from .env)
npm run dev:web                                             # http://localhost:5173, proxies /api -> :4000
```

`npm run seed -w apps/api` needs the workspace context; from the repo root use `FORCE_SEED=1 npm run seed` (PowerShell: `$env:FORCE_SEED='1'; npm run seed`). On Windows use `npm run db:migrate` and `npm run seed` root scripts.

---

## Demo logins

### Staff (sign in at `/login` or the **Staff sign in** button)

| Username | Password | Role | Can do |
| --- | --- | --- | --- |
| `admin` | `pariksha-admin` | `admin` | Everything, simulator knobs, raw outbox emit, outages |
| `controller` | `pariksha-controller` | `controller` | Operations: allocation, admit cards, publication, clock, departments, notifications coverage |
| `finance` | `pariksha-finance` | `finance` | Payments, fee collection, objection fee payment/refund, payment simulator |
| `examiner` | `pariksha-examiner` | `examiner` | Answer keys, objections filing/resolution, sheet review |

Role checks are server-side (`requireRole`); the UI hides actions the signed-in role cannot perform.

### Candidate (sign in at `/portal`)

| Application number | Date of birth | Who |
| --- | --- | --- |
| `AP-26-100001` | `1994-01-01` | First seeded candidate, Aarav Reddy (fee paid, allocated, admit card issued, result published) |

All seeded applicants use `AP-26-100001` … `AP-26-100072`; their DOB is shown for staff in the Candidates page lookup. The candidate portal shows admit-card validity (with QR token download), result lookup, result history across revisions, and notification delivery attempts.

---

## What you can do in the UI

| Route | Page | Highlights |
| --- | --- | --- |
| `/` | Landing | Cycle overview, live stats from `/api/meta`, live operations preview, connected cycle record, links to console and portal |
| `/login` | Sign in | Split staff/candidate sign-in with one-click demo staff account cards |
| `/portal` | Candidate portal | Guest lookup (application number + DOB), admit card PDF/validity, result lookup with revision history and scoring history, notification attempts |
| `/app/operations` | Operations overview | Live allocation/result/card counters, scheduled result banner, pending work |
| `/app/candidates` | Candidates | Search/filter applicants, create applicants, update photo (triggers card reissue), profile drawer |
| `/app/payments` | Payments | Fee stats, collect via gateway simulator, receipts, callback outcomes |
| `/app/allocation` | Seat allocation | Run allocation, deterministic rerun, centre cancellation with reassignment preview |
| `/app/admit-cards` | Admit cards | Bulk generate, batch progress, urgent reissue, stats, verify token, download PDF |
| `/app/scoring` | Scanning & scoring | Key versions, revise key (with dropped question), finalise, normalise, sheet worklist and manual review |
| `/app/objections` | Key objections | File objection, pay fee, resolve (upheld → refund, rejected keeps fee), duplicate guard |
| `/app/results` | Results | Publication gate, live snapshot, schedule/publish revision, merit list drawer, rebuild from evidence, revision history |
| `/app/notifications` | Notifications | Channel coverage, delivery stats, attempts table with filters/search |
| `/app/departments` | Departments | Department cards with routed candidates, outage toggle, delivery log with payload viewer |

---

## Running tests and verification

All commands run from the repository root.

### Automated test suite (Vitest)

```bash
npm test
```

Runs against the compose Postgres/Redis (no RabbitMQ needed; in-memory bus and `NODE_ENV=test` disable deferred jobs). Tests use the same database configured in `.env` — point `DATABASE_URL` at a disposable database, because the suite truncates tables between tests.

### Scenario runner (scenarios 1–18)

Requires the full stack running on `http://localhost:4000` (compose or host dev). It drives the **public HTTP API**, injects faults through the simulator/clock/outage endpoints, checks invariants and exits non-zero on any failure.

```bash
npm run scenario                               # all 18 scenarios, seed 42
npm run scenario -- --only=1,2,4,7,10          # selected scenarios
npm run scenario -- 1 7 10                    # positional ids also accepted
npm run scenario -- --only=14 --seed=7 --base=http://localhost:4000
```

| # | Scenario | # | Scenario |
| --- | --- | --- | --- |
| 1 | Gateway timeout + duplicate/late success callback: exactly one payment, one seat | 10 | Revised key changes 3 answers, drops 1: rescore, renormalise, explained changes |
| 2 | Deterministic, capacity-safe allocation; rerun identical | 11 | Scoring worker crash mid-rescore: replay is idempotent |
| 3 | Centre cancels: only affected candidates move, cards reissue, old invalid, each notified | 12 | Results go live at announced minute for everyone; lookups stay up at peak |
| 4 | Admit-card bulk run completes in background, no gaps/duplicates | 13 | SMS vendor drops silently: reach candidates on WhatsApp, no duplicates |
| 5 | Photo update regenerates only that card, ahead of bulk lane | 14 | Correction revision: ranks change, departments notified; one down, catches up |
| 6 | Download storm during generation: progress visible, nothing falls over | 15 | Offline attendance arrives late/out of order: absent flagged, not scored |
| 7 | Hub upload breaks halfway, resumes out of order; duplicate batch replay harmless | 16 | Corrupt sheet does not block anything behind it, someone is told |
| 8 | Unreadable/corrupt sheets to review/isolation while scoring continues | 17 | One event type changes shape: old and new versions side by side |
| 9 | Objections: duplicate rejected, fee paid once, upheld refunded exactly once | 18 | Merit list rebuilt from history matches published snapshot exactly |

Scenarios that depend on earlier state (e.g. 3 → 2, 5 → 4) run in sequence when you run the whole set.

### Load test

Models the result-day read path: candidate result lookups plus admit-card status/download traffic.

```bash
npm run loadtest                                          # 2000 requests, concurrency 50, 10% card traffic
npm run loadtest -- --requests=5000 --concurrency=100 --base=http://localhost:4000 --p95-budget-ms=1500
```

It prints throughput, p50/p95/p99 latency and error counts, and exits non-zero if any request fails or p95 exceeds the budget.

---

## Scaling and running the worker separately

Queue lanes live in `apps/api/src/platform/queues.ts`; the worker entry point is `apps/api/src/worker-main.ts`. Each queue (`admit-cards`, `scoring`, `notifications`, `departments`) runs with concurrency 4 per worker process.

- **Docker Compose:** `api` runs with `RUN_WORKERS=0` (HTTP only). `worker` runs `node apps/api/dist/worker-main.js`. Scale it with `docker compose up -d --scale worker=3`, or add `deploy.replicas`.
- **Single process / free hosting:** `RUN_WORKERS=1` starts workers in-process with the API.
- **Bare host:** `RUN_WORKERS=0 npm run dev:api` plus one or more `node apps/api/dist/worker-main.js` processes with the same `.env`.
- **Safe to run N workers:** BullMQ job ids are trace/key scoped, consumers record `processed_events` in the same transaction as the work, deliveries and notifications rely on unique keys, and allocations take a Postgres advisory lock. Add workers to drain admit-card generation, scoring and notification fan-out; the API can be scaled horizontally behind a load balancer because it holds no session state (signed tokens).

Priority lanes: urgent admit-card reissues use priority 1, bulk generation priority 10; notification dispatch priority 3; department deliveries are scheduled by retry time.

---

## Free hosting from scratch

The repo ships a `render.yaml` blueprint for **Render's free Docker web service** plus free managed Postgres, Redis, RabbitMQ and S3-compatible storage. Free tiers change; treat the providers below as current recommendations and check limits at sign-up.

| Component | Free option | Notes |
| --- | --- | --- |
| API + web | Render **Web Service** (Docker, Free) | `render.yaml` in repo root; health check `/api/health`; cold-starts after idle on free tier |
| PostgreSQL | Neon **Free** | Copy the pooled/direct connection string into `DATABASE_URL` |
| Redis | Upstash **Redis Free** | TLS `rediss://…` URL into `REDIS_URL`; BullMQ uses it as-is |
| RabbitMQ | CloudAMQP **Little Lemur** (free) | `RABBIT_URL=amqps://…`. Optional: leave `RABBIT_URL` empty and events are relayed to in-process consumers |
| Object storage | Cloudflare R2 (free tier) or any S3-compatible endpoint | `S3_ENDPOINT`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`, `S3_REGION` (use `auto` for R2) |

`render.yaml` starts the service with `RUN_WORKERS=1`, runs migrations and the idempotent seed on boot, then starts the server; `STATIC_DIR=/app/apps/web/dist` serves the built UI. Set `AUTH_SECRET` and `QR_SECRET` from the blueprint's generated values.

Manual deploy without the blueprint:

1. Create the managed Postgres, Redis, (optionally) RabbitMQ and bucket; note their connection details.
2. Create a Render **Web Service** from this repository, runtime **Docker**, Dockerfile `./Dockerfile`.
3. Set the environment variables from `.env.example` plus `RUN_WORKERS=1`, `NODE_ENV=production`, `STATIC_DIR=/app/apps/web/dist`, `PUBLIC_BASE_URL=https://<service>.onrender.com`, `DEPT_WEBHOOK_BASE_URL=https://<service>.onrender.com`, and strong random `AUTH_SECRET` / `QR_SECRET`.
4. Set the Docker command to `sh -c "node apps/api/dist/scripts/migrate.js && node apps/api/dist/scripts/seed.js && node apps/api/dist/index.js"` and health check path `/api/health`.
5. Open the URL, sign in with the demo accounts, and optionally run the scenario runner against the public URL: `npm run scenario -- --base=https://<service>.onrender.com`.

> A live deployment URL and the walkthrough video link must be added here and in the submission form before submitting.

---

## Environment variables

| Variable | Default (local) | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | `postgres://pariksha:pariksha@localhost:55432/parikshahub` | PostgreSQL connection |
| `REDIS_URL` | `redis://localhost:56379` | Redis for BullMQ |
| `RABBIT_URL` | `amqp://pariksha:pariksha@localhost:5673` | RabbitMQ URL; empty → in-process event bus |
| `S3_ENDPOINT` | `http://localhost:9000` | S3-compatible endpoint; empty → local filesystem storage |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` / `S3_BUCKET` / `S3_REGION` | local dev values | Object storage config |
| `PORT` | `4000` | API port |
| `AUTH_SECRET` | dev secret | HMAC key for staff/candidate session tokens |
| `QR_SECRET` | dev secret | HMAC key for admit-card QR tokens |
| `PUBLIC_BASE_URL` | empty | Base URL embedded in generated links/QR verification |
| `DEPT_WEBHOOK_BASE_URL` | empty | Base URL the system POSTs signed department webhooks to (defaults to the API host) |
| `STATIC_DIR` | auto-detected `apps/web/dist` | Built web assets served by the API |
| `RUN_WORKERS` | `1` | Start outbox relay, consumers and BullMQ workers in-process |
| `FORCE_SEED` | unset | `1` wipes all tables before seeding (developer only) |
| `SIM_SMS_RATE` / `SIM_SMS_DROP_RATE` / `SIM_GATEWAY_DUP_RATE` | `100` / `0.02` / `0` | Default simulator drop rates |

---

## Repository layout

```
apps/
  api/                 Express + TypeScript API, workers, simulators, scripts, tests
    src/
      app.ts           Routes, guards, static SPA fallback
      index.ts         API process entry
      worker-main.ts   Worker-only process entry (outbox relay + consumers + queues)
      platform/        env, db, redis, queues, events (outbox/relay/consumers), auth, clock, storage, logger
      services/        allocation, admit-cards, applications, departments, notifications,
                       payments, results, scanning, scoring, simulator, workers
      scripts/         migrate, seed, scenario (1–18), loadtest
      __tests__/       Vitest suites
    drizzle/           SQL migrations
  web/                 React + Vite + Tailwind UI (restrained light operational theme)
    src/pages/         Landing, Login, Portal, Operations, Candidates, Payments, Allocation,
                       AdmitCards, Scoring, Objections, Results, Notifications, Departments
    src/components/    StaffLayout, UI primitives (cards, tables, modals, drawers, toasts)
    src/lib/           api client, auth, formatters
docker/                SeaweedFS S3 config
docker-compose.yml     One-command local platform
Dockerfile             Multi-stage build (API + built web)
render.yaml            Free-hosting blueprint (single container, RUN_WORKERS=1)
docs/                  solution.md, events.md, operations.md, openapi.yaml
```

---

## Documentation index

| Document | Contents |
| --- | --- |
| [`docs/solution.md`](docs/solution.md) | Derived requirements, conflicts and decisions, architecture diagram, service/worker boundaries, decision records, scenario pass table, known limitations, AI usage |
| [`docs/events.md`](docs/events.md) | Event catalogue (shapes, versions, producers, consumers, retry rules), queue catalogue, department webhook signature verification |
| [`docs/operations.md`](docs/operations.md) | Deployed setup, admit-card release and result-day playbook with numbers, scale/break-first analysis, monitoring and alerts, monthly cost |
| [`docs/openapi.yaml`](docs/openapi.yaml) | OpenAPI 3.0 specification for every public, staff, candidate and department endpoint |

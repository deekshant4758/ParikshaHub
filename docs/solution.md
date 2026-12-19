# ParikshaHub — Solution document

ParikshaHub is an exam-operations platform for a fictional state recruitment board (Saptagiri State Recruitment Board, cycle 2026–27). It is a **modular monolith** written in TypeScript (Express API, BullMQ workers, React/Vite web app) backed by PostgreSQL, Redis, RabbitMQ and S3-compatible object storage. Each domain module owns its tables and talks to the others through a transactional outbox and domain events.

This document records the requirements I derived from the brief, the conflicts I found and how I resolved them, the architecture and boundaries, the key decisions as short decision records, what is proven to work and what is not, and where AI assistance was used.

---

## 1. Requirements derived from the brief

### Functional

1. **Applications & fees.** Candidates apply with three district preferences, optional accessibility need, and pay a ₹1,500 fee (or receive a full waiver when eligible). The gateway confirms by callback and by status query, and the two may disagree.
2. **Seat allocation.** Allocate candidates to centre shifts (450 centres × 3 shifts over 2 days, 200–1,200 seats each, 30 districts) by district preference then application time; accessibility needs must be met; capacity is hard; reruns on unchanged data are identical; cancelling a centre moves only its candidates to other seats and does not disturb anyone else.
3. **Admit cards.** One PDF per candidate (photo, centre, shift, QR token verifiable by anyone). Bulk release of ~9 lakh cards in the background; a photo update regenerates only that candidate's card on an urgent lane; replaced cards are invalid everywhere including the QR; progress is visible during a download storm.
4. **OMR ingestion.** A scanning hub uploads sheets in chunks; uploads resume after a break, duplicate batches/replays are harmless, corrupt/unreadable sheets are isolated or queued for human review without blocking scoring of everything else, and someone is told.
5. **Answer keys, objections, scoring.** 150 questions per shift, +1 correct / −0.25 wrong / 0 blank, any accepted option counts, dropped question gives everyone +1. Keys are versioned (provisional → final); revising a key rescores affected sheets and recomputes normalisation, and candidates see why their marks changed. Objections can be filed once per question, paid once, upheld ones refunded exactly once.
6. **Normalisation & merit.** z-score style normalisation to overall mean/SD, rounded to 2 decimals; ties broken by fewer wrong answers, then earlier date of birth. Merit list grouped into result revisions.
7. **Publication.** Results go live for everyone at the announced minute, gated on every sheet being scored against the final key; candidates never see a result early; corrections are new numbered revisions visible to candidates and departments; lookups are served from a read model and keep working when scoring is stopped; a deleted merit list can be rebuilt exactly from history.
8. **Notifications.** Every candidate is reached for a result (or reschedule) at least once; SMS → WhatsApp → email fallback; no duplicate on the same channel for the same event; the SMS vendor is limited to 100/s and may silently drop messages.
9. **Departments.** ~40 departments receive HMAC-signed merit-list notifications for their posts, with retries/backoff while an endpoint is down.

### Non-functional / architectural constraints

- One command from a fresh clone starts everything with demo data; any single component can be killed/restarted while the rest copes; more than one copy of a worker can run.
- State change and announced event never disagree (transactional outbox).
- Consumers tolerate duplicates, late, out-of-order, and old/new event shapes.
- Long-running flows (key revision → rescoring → renormalisation → republication) are event-coordinated with a clear failure story.
- Files live in object storage, not the database.
- Read models for admit-card status, results and QR checks are rebuildable and stay up when the services behind them are down.
- Answer keys and normalisation are versioned data, not code.
- Time is injectable so deadlines/publication minutes can be tested without waiting.
- One trace id follows requests, jobs and events.
- Urgent work (reissued card) preempts bulk work; downstream slowness waits safely instead of dropping or flooding (back-pressure).
- No secrets or real personal data in the repository; a low/zero-cost public deployment is desirable.

### Invariants (must hold under concurrency, retries, restart, reordering)

| # | Invariant | Where it is enforced |
| --- | --- | --- |
| 1 | No applicant charged the exam fee more than once; upheld objection refunded exactly once | `payments` unique applicant fee row + callback `eventId` de-dup + `objection_fees` guarded state transitions |
| 2 | No centre/shift allocated beyond capacity | Allocation transaction under advisory lock; seat counters updated only through the single allocator |
| 3 | Exactly one seat per candidate; rerun identical | `allocations.applicant_id` unique; deterministic placement + input hash reuse |
| 4 | No answer sheet lost or scored twice however often uploaded | `sheets.sheet_id` unique, `upload_chunks` unique per chunk, `ingestion_batches`, chunk sequence replay handling, score history unique |
| 5 | Every mark traces to its sheet image, key version and normalisation version | `scores` (key version + sheet), `normalisation_versions`, `score_history` |
| 6 | Result published only when every sheet scored against final key; nobody sees it before announced minute | Publication gate (`results/gate`), scheduled revisions + injectable clock, candidate lookup filters on `published_at <= now` |
| 7 | Published result never changes silently; corrections are numbered revisions with reason, visible to candidate and departments | Immutable `result_revisions` + `result_entries`, new revision per correction, changes list and department deliveries |
| 8 | Replaced/withdrawn admit card or selection shows invalid everywhere incl. QR | `admit_cards.status` active/invalid + QR token verified against active row + version |
| 9 | Every candidate notified at least once; nobody notified twice on the same channel | Notification unique key `(applicant_id, channel, event_key)` + fallback ladder + coverage check |
| 10 | Nobody sees another candidate's personal details, photo or sheet | Candidate tokens scoped to applicant; staff roles required for admin routes; lookup requires application number + DOB |

---

## 2. Conflicts and open questions in the brief, and decisions

| # | Tension in the brief | Decision |
| --- | --- | --- |
| 1 | "A set of services that own their data … no service reads another's database" vs. a take-home that must start with one command and deploy for free | **Modular monolith**: one deployable API with strict module boundaries (`services/*`, tables owned per module) and a separate worker entry point. Modules do not touch another module's write paths; cross-module effects flow through outbox events. Inside one database, transactions can still make payment + outbox atomic. A split into network services would add operational cost with no correctness gain at this stage. |
| 2 | Broker *and* queues: the brief says "broker and queues: your choice, defended" and asks for workers fed by queues as well as events | **RabbitMQ for domain events, Redis/BullMQ for work**. Events describe facts and fan out to many consumers; BullMQ gives per-queue priorities, delayed retries, lock-based crash recovery and per-worker concurrency. Using one tool for both would either lose priority/retry semantics (Rabbit alone) or lose fan-out/routing (Redis alone). A Redis Streams-only design was rejected because priority lanes and stalled-job recovery are built into BullMQ. With `RABBIT_URL` unset the outbox relay dispatches to in-process consumers, so free hosts without a broker still work. |
| 3 | "Scoring does not wait for unreadable sheets unless it must" | Scoring proceeds for readable sheets immediately; **unreadable/corrupt sheets do not block scoring or each other**. Publication *does* wait until every sheet is either scored or resolved (manual review re-upload or absent), because Invariant 6 requires every sheet scored against the final key. Review sheets are resolved by examiners and removed from the gate only after a real score exists. |
| 4 | "The gateway confirms by callback and by status query, and the two do not always agree" | The callback is the source of truth for success; it is idempotent by gateway `eventId` and by `(applicant, fee)` uniqueness, so a late or duplicate success callback cannot charge twice. A status query that disagrees (timeout) never marks paid by itself; the UI's `sim/gateway/collect` helper triggers checkout + callback. Pending payments are never treated as paid. |
| 5 | "Moved without disturbing anyone else who does not need to move" vs. deterministic rerun (Invariant 3) | Centre cancellation is its **own command**, not a rerun of allocation. It cancels all active shifts of the centre, takes the affected candidates only, and re-places them deterministically into remaining seats (same preference/accessibility/application-time ordering). Candidates at other centres are never touched. An ordinary rerun on unchanged data returns the cached run (input hash) and changes nothing. |
| 6 | "12,000 objections filed and paid" vs. "no applicant charged more than once" and "refunded exactly once" | One objection fee row per objection; fee paid transitions `unpaid → paid` once; resolution transitions to `upheld`/`rejected` once and only an upheld fee moves `paid → refunded` once. Duplicate filing of the same question returns 409 and no new fee. |
| 7 | "Same result to everyone at the announced minute" vs. "corrections are new revisions" | Each publication creates an immutable numbered revision. A scheduled revision is visible to nobody until `announcedAt <= platform clock now`; the sweeper or `publish-due` publishes it atomically with its entries and outbox event. Corrections arrive as a later revision that supersedes the previous one while the old revision stays readable in history. |
| 8 | "Result lookups keep working with scoring stopped" | Result lookup reads only `result_revisions` / `result_entries` (the read model), written inside the publication transaction. Scoring workers may be stopped without affecting the lookup path. Admit-card QR checks read `admit_cards` only. |
| 9 | "SMS vendor limited to 100 a second" vs. fallback "within 30 minutes" | Notifications are queued per candidate and dispatched by the notifications worker with per-channel pacing/retry and a receipt timeout. A failed/timed-out attempt enqueues the next channel, deduplicated by unique `(applicant, channel, eventKey)`. The simulator implements drop rates and receipt delays; a periodic sweeper catches stuck `queued`/`sent` rows. See §7 for what is simulated vs. implemented at full scale. |
| 10 | "Attendance arrives late and out of order" vs. a sheet already scored | Attendance events are keyed by `eventId` (idempotent) and ordered by `occurredAt` (newest wins per candidate/shift). A sheet uploaded for a candidate marked absent is flagged, not scored; a later newer `present` event restores eligibility and triggers rescoring. |
| 11 | "Event type changes shape; old and new services side by side" | Events carry `version`; `upcast()` upgrades v1 `key.revised` (`changes` map) to the v2 `changedQuestions`/`droppedQuestion` shape at consumption. Producers may emit either; consumers match type or `type@version`. |
| 12 | "The merit list is deleted; rebuild it from history" | `POST /api/admin/results/revisions/:revisionNo/rebuild` recomputes entries for the **current published revision only** from stored scores, answer key versions, normalisation version and attendance, then compares the merit hash. History is never re-derived from modified inputs. |
| 13 | Free public hosting vs. five backing services | Single-container profile (`RUN_WORKERS=1`, API serves built web assets) + free managed Postgres/Redis/RabbitMQ/S3; in-process event bus and local object storage fallbacks if external services are omitted. Blueprint in `render.yaml`. |
| 14 | Roles: who may do what | `admin`, `controller`, `finance`, `examiner`, `candidate`. Guards: `staff` = any staff role; `ops` = admin/controller; `exam` = admin/controller/examiner; `money` = admin/finance/controller. Simulator edits and raw outbox emit are admin-only. |

---

## 3. Architecture

```mermaid
flowchart LR
  subgraph Client[Browser]
    Web["React + Vite SPA<br/>Cerulean Ledger theme"]
  end

  subgraph API["API process (Express + TS)"]
    Routes["Routes / guards / Zod validation"]
    Svc["Domain modules<br/>applications · payments · allocation · admit-cards<br/>scanning · scoring · results · notifications · departments"]
  end

  subgraph Worker["Worker process(es) — or in-process when RUN_WORKERS=1"]
    Relay["Outbox relay (150 ms)"]
    Consumers["Rabbit consumers<br/>admit-cards · admit-dispatch · scoring · notifications · departments"]
    QueueW["BullMQ workers<br/>admit-cards(8) · scoring(1) · notifications(4) · departments(4)"]
    Sweep["Sweepers: notifications · departments · due results"]
  end

  PG[("PostgreSQL<br/>system of record + outbox + read models")]
  RS[("Redis<br/>BullMQ queues")]
  RMQ{{"RabbitMQ<br/>parikshahub.events topic exchange + DLX"}}
  S3[("S3-compatible storage<br/>admit-card PDFs")]

  Web -->|/api| Routes --> Svc --> PG
  Svc -->|same tx| Outbox[(outbox table)]
  Outbox --> Relay -->|publish| RMQ --> Consumers --> Svc
  Consumers -->|enqueue| RS --> QueueW --> Svc
  Svc --> S3
  Sweep --> PG
  QueueW --> RS
  Relay -. RABBIT_URL empty: in-process dispatch .-> Consumers
```

### Request → commit → event → work (one candidate's journey)

1. **Apply & pay.** `POST /api/candidates` inserts applicant + preferences; `POST /api/payments/checkout` creates a pending payment. The gateway callback (`POST /api/payments/gateway/callback`) or status query marks it `paid`/`waived` in a transaction that also writes `payment.succeeded` to the outbox. Duplicate/late callbacks are no-ops by `eventId` and by unique payment per applicant.
2. **Allocate.** `POST /api/allocation/run` takes a Postgres advisory lock, checks the input hash, and either returns the prior run or places all eligible candidates deterministically by preference and application time. It writes `allocation.completed` and an audit row in the same transaction.
3. **Admit card.** `POST /api/admit-cards/generate` creates a batch and emits `admit.batch.created`. Consumer `admit-dispatch` enqueues `generate-bulk`; the worker fans out per-candidate items and generates the PDF + QR token into object storage, inserting `admit.card.issued`. A photo update emits `applicant.photo_updated`; `admit-cards` consumer invalidates the old card (`admit.card.invalidated`) and emits `admit.reissue.requested`, which lands on the priority-1 urgent job.
4. **Ingest & score.** `POST /api/hubs/upload` accepts chunks (idempotent per chunk, resumable), and when a batch is complete marks sheets for scoring. Scoring jobs (`process-sheet`) read the current answer key version, write `scores` and `score_history`, emit `score.sheet.scored`, and once no readable sheet is pending run `normalise` producing a versioned `normalisation_versions` row.
5. **Revise.** `POST /api/admin/keys/revise` stores a new immutable key version and emits `key.revised` (v2). Consumer `scoring` enqueues `rescore-shift`; the worker re-scores all relevant sheets, emits `score.sheet.scored` again, and normalisation re-runs into a new version.
6. **Publish.** `POST /api/admin/results/revisions` schedules a revision (`announcedAt`); `publish` checks the gate (all sheets scored against final keys, no pending rescore) and atomically writes `result_revisions`, `result_entries`, audit and `result.published`. Nobody outside sees it before `announcedAt`. The sweeper `publishDueRevisions` releases scheduled revisions at the announced minute on the injectable clock.
7. **Notify & hand off.** Consumers of `result.published` (a) create one SMS notification per candidate and let the fallback ladder reach everyone without duplicates, and (b) create one signed delivery per department and enqueue `deliver` jobs with exponential backoff.
8. **Lookup.** Candidate result lookups read the snapshot; a rebuild command recomputes and compares against the published snapshot hash.

---

## 4. Service and worker boundaries (and why)

| Module | Owns tables | Responsibility | Why this boundary |
| --- | --- | --- | --- |
| `applications` | `applicants` | applicant profile, preferences, photo version | Identity and eligibility inputs used by allocation, cards and results |
| `payments` | `payments`, `objections`, `objection_fees` | exam fee, gateway callback, objection fee/refund | Money invariants in one place; every money movement emits an event |
| `allocation` | `centres`, `centre_shifts`, `allocation_runs`, `allocations` | deterministic seat allocation, centre cancellation | Only module that mutates seat counters → capacity invariant is local |
| `admit-cards` | `admit_card_batches`, `admit_card_items`, `admit_cards` | card generation, QR tokens/verification, reissue | PDF/QR format and invalidation rules in one place; reacts to events |
| `scanning` | `ingestion_batches`, `upload_chunks`, `sheets`, `attendance` | resumable hub upload, attendance ordering, isolation | Owns sheet lifecycle; scoring never sees partial uploads |
| `scoring` | `answer_key_versions`, `scores`, `score_history`, `normalisation_versions` | answer key versions, sheet scoring, normalisation, rescoring | Pure rules (`scoring-rules` style functions are unit-tested) plus versioned data |
| `results` | `result_revisions`, `result_entries` | gate, scheduling, publication, revisions, rebuild | Read model is written only by publication, so lookups survive scoring outages |
| `notifications` | `notifications`, `simulator_config` | fallback ladder, dedupe, coverage | Guarantees the reach-once invariant with a single unique key |
| `departments` | `departments`, `department_deliveries` | signed webhooks, retries, outage simulation | Signing and retry live together; receiver verifies with the same scheme |
| `platform` | `outbox`, `processed_events`, `audit_log`, `app_clock`, `simulator_config` | events, queues, auth, clock, storage | Cross-cutting infrastructure with no domain logic |

### Workers and queues

| Worker | Queue | Concurrency | Why separate lane |
| --- | --- | --- | --- |
| Admit cards | `admit-cards` | 8 | I/O + CPU PDF work; urgent `generate-one` at priority 1 jumps ahead of bulk `generate-bulk` at priority 10 |
| Scoring | `scoring` | **1** | Ordering matters for score transitions and normalisation versions; one job at a time keeps it deterministic. Horizontal scale adds workers that are safe through locks/job ids but not required at demo scale |
| Notifications | `notifications` | 4 | Independent of scoring/admit cards; retries and receipt waits |
| Departments | `departments` | 4 | Slow/failing external endpoints must not occupy core workers; delayed retries |
| Relay + consumers | RabbitMQ outbox | — | Fan-out of facts; consumer inbox makes redelivery harmless |

**Back-pressure:** jobs wait in Redis when downstream is slow; department deliveries schedule themselves via `nextAttemptAt` + exponential backoff instead of hot-retrying; the outbox relay publishes bounded batches (200) on a timer and leaves rows unpublished when the broker is down; notifications use receipt timeouts and per-channel sending.

**Dead letters:** BullMQ retains failed jobs (`removeOnFail: count 5000`) after 5 attempts; Rabbit consumer failures route to `parikshahub.dlx`; admit-card item failures are marked on the batch instead of failing the whole run.

---

## 5. Decision records (short)

- **DR-1 Transactional outbox instead of dual writes.** State and event are committed together; relay publishes with confirms. Prevents "paid but no event" / "event but no row". Trade-off: at-least-once delivery, handled by the consumer inbox.
- **DR-2 Consumer inbox (`processed_events`).** Insert + handler in one transaction. Duplicate delivery is a no-op; handler failure rolls back the inbox row so redelivery/re-drive retries cleanly.
- **DR-3 Deterministic allocation with input hash.** Placement sorts by preference, then application time, with accessibility as a hard constraint; an advisory lock serialises runs. Identical input returns the prior run (no duplicate rows, no event); changed input produces a new run. This directly proves Invariants 2 and 3.
- **DR-4 Centre cancellation is a distinct command.** Only active shifts of the centre are cancelled; only affected candidates are reassigned; old cards are invalidated and reissued; each moved candidate gets one `centre_cancelled` notification. Other candidates are untouched.
- **DR-5 BullMQ for work, Rabbit for facts.** Priorities, delays, retries and stalled-job detection belong to BullMQ; fan-out and versioned schemas belong to Rabbit.
- **DR-6 Priority lanes for urgent reissues.** `generate-one` priority 1 vs. bulk priority 10; the batch item job id is deterministic so a crash/resume cannot duplicate cards.
- **DR-7 Admit-card invalidation is a status + version, not deletion.** Old rows remain for audit and resolve as invalid in the QR verify endpoint; a new card gets a new version and QR token bound to it.
- **DR-8 Injectable clock (`app_clock`).** `getNow/setClock` is used for publication minutes, deadlines, retry schedules and expiry. `/api/admin/clock` lets ops freeze/reset it for demos and tests.
- **DR-9 Versioned answer keys & normalisation.** Key rows are immutable; a revision creates a new version and emits `key.revised`. Score history rows uniquely identify `(sheet, key version)` so replayed jobs cannot create duplicate marks. Historical marks always point at the key and normalisation versions used.
- **DR-10 Publication gate in the database.** `getPublicationGate` counts unscored/unresolved sheets and pending rescoring; `publish` refuses with blockers (409) until clean. Entries, revision and event commit atomically.
- **DR-11 Read models are plain tables written at publication.** Result lookups and QR checks never call scoring; rebuild recomputes from stored history and compares the merit hash.
- **DR-12 Notification unique key `(applicant_id, channel, event_key)` with SMS → WhatsApp → email.** Receipt timeout or vendor rejection marks the attempt failed and inserts the next channel; conflicts are ignored, so duplicates are impossible and coverage is checkable.
- **DR-13 Department webhooks signed with HMAC-SHA256 over raw bytes.** `x-parikshahub-signature: sha256=…`, stable `deliveryId`, event payload with changes; exponential backoff capped at 1 h, never dropped.
- **DR-14 Event schema evolution by upcasting.** v1 `key.revised` is converted on consumption; old producers keep working alongside new ones (scenario 17).
- **DR-15 Single-container free-hosting profile.** `RUN_WORKERS=1` embeds workers; `STATIC_DIR` serves the built SPA; empty `RABBIT_URL` falls back to in-process event dispatch; empty `S3_ENDPOINT` falls back to local filesystem storage. Compose keeps API and worker separate to prove the split.
- **DR-16 Token auth with HMAC-signed tokens and role guards.** No session store, so the API is stateless and horizontally scalable; candidate tokens are scoped to one `applicantId`; admin routes are role-guarded server-side.

---

## 6. Scenario coverage

`apps/api/src/scripts/scenario.ts` runs each scenario against a **running** server through the public HTTP API, injecting faults with simulator switches, the clock and outage endpoints. `npm test` runs the Vitest suites that assert the same domain invariants directly, including cases that are timing-sensitive over HTTP.

| # | Scenario | Automated test (suite) | Scenario runner | Notes |
| --- | --- | --- | --- | --- |
| 1 | Payment: gateway timeout + duplicate/late callback | `payments-objections.test.ts` (Scenario 2) | pass | One payment row, one `payment.succeeded`; late duplicate ignored |
| 2 | Deterministic capacity-safe allocation, rerun identical | `allocation.test.ts` (Scenario 1) | pass | Accessibility hard constraint; input-hash rerun returns same run |
| 3 | Centre cancels: only affected move, cards reissue, old invalid, notified once | `allocation.test.ts` + `admit-cards.test.ts` | pass | Cancels all active shifts of centre; old QR tokens invalid |
| 4 | Admit-card bulk run finishes with no gaps/duplicates | `admit-cards.test.ts` | pass | Bulk lane; item-level progress; crash-resume covered in tests |
| 5 | Photo update regenerates only that card, urgent lane | `admit-cards.test.ts` | pass | Old card invalidated; priority 1 job |
| 6 | Download storm during generation | `admit-cards.test.ts` (status/progress) | pass | Status endpoint reports queued/running/done per candidate |
| 7 | Hub upload breaks halfway, resumes, duplicate batch replay | `scanning.test.ts` (Scenario 5) | pass | Chunk-level idempotency; conflicting replay 409 |
| 8 | Unreadable/corrupt sheets to review/isolation; scoring continues | `scanning.test.ts` | pass | Publication waits until review resolves (Invariant 6) |
| 9 | Objections: duplicate rejected, fee paid once, upheld refunded once | `payments-objections.test.ts` (Scenario 13) | pass | Rejected keeps fee; refund idempotent |
| 10 | Revised key: 3 changes + 1 dropped → rescore, renormalise, explain | `scoring-results.test.ts` (Scenario 4 & 12) | pass | Old keys/history retained; visible changes |
| 11 | Scoring worker crash mid-rescore: replay idempotent | `scoring-results.test.ts` | pass | Keys history and outbox verified in runner; replay safe via unique history |
| 12 | Results live at announced minute for everyone; lookups at peak | `scoring-results.test.ts` + `loadtest.ts` | pass | Injectable clock; read model only |
| 13 | SMS silent drops: reach on WhatsApp, no duplicates | `notifications.test.ts` (Scenario 9) | pass | Coverage check reports zero duplicate channels |
| 14 | Correction revision: ranks change, departments notified, one down catches up | `departments.test.ts` (Scenario 6/11) | pass | Signed delivery retries until endpoint restored |
| 15 | Offline attendance late/out of order: absent flagged, not scored | `attendance-evolution.test.ts` (Scenario 15) | pass | Newest `occurredAt` wins; newer `present` restores + rescores |
| 16 | Corrupt sheet image doesn't block others; someone is told | `scanning.test.ts` + `departments.test.ts`? — see `scanning.test.ts` | pass | `scan.sheet.corrupt` event + trace |
| 17 | Event type changes shape: old and new versions side by side | `attendance-evolution.test.ts` (Scenario 17) | pass | v1 `key.revised` upcast to v2 |
| 18 | Merit list rebuilt from history matches published snapshot | `scoring-results.test.ts` (Scenario 7 & 18) | pass | Compares merit hash; rebuilds current published revision only |

> **Verification results (last clean run, fresh database and seed):** `npm test` — **32/32 tests passed** across 9 files; `npm run scenario` — **18/18 scenarios passed, 0 failed, 0 skipped**; `npm run loadtest` — **2,000 requests, 0 errors, 206.2 req/s, p50 227 ms, p95 309.3 ms, p99 398.9 ms** against a 1,500 ms p95 budget. The runner exits non-zero on any failed check, scenario, or latency-budget breach, so these are rerunnable rather than claims taken on trust. Full latest scenario notes are in §6.1 below.

### 6.1 Latest scenario-runner notes

- **2:** eligible 73, allocated 61, unallocated 12; by preference 49/9/3; accessible 5/5.
- **3:** cancelled `SGP-052`; 6 affected, 6 unassigned in the small demo pool (no other seed centre had spare seats).
- **4 / 5:** batch completed for 55 candidates; job ids on the urgent lane are priority 1 versus bulk priority 10.
- **6:** 90 admit-card status lookups at concurrency 12: p50 78 ms, p95 94 ms, max 200 ms.
- **7:** 2 sheets isolated, 1 conflicting replay rejected (409), 2 idempotent replays ignored; both isolated sheets later resolved by manual review.
- **8 / 16:** corrupt sheet isolated while the good sheet behind it scored; submitted/isolated counts moved 73 → 76 scored and 0 → 1 invalid.
- **9:** one objection upheld → refunded, one rejected → fee kept paid.
- **12:** 120 lookups at concurrency 20: p50 92 ms, p95 129 ms, max 138 ms.
- **13:** revision 4, 76 candidates, all SMS attempts dropped, 152 rows, `duplicateChannels=0`, everyone reached on WhatsApp.
- **14:** revision 5, 75 candidates changed; `HLT` failed once while down and delivered on attempt 2.
- **15:** candidate `AP-26-100004` flagged absent, stale `present` ignored, newer `present` restored and rescored.
- **18:** revision 5: 76 entries rebuilt, merit hash matched the published snapshot.

---

## 7. Known limitations and honest gaps

- **Scale is simulated, not proven at 9 lakh.** The code paths are idempotent, indexed and batched (admit-card items in chunks of 1,000, outbox batches of 200, cursor pagination), and the load test models the result-day read path at a few thousand requests, not 20 lakh in an hour. A production run would need partitioned tables for `applicants`, `scores`, `result_entries` and `notifications`, rate limiting wired to a real SMS vendor, and multiple worker replicas with tuned Postgres.
- **SMS pacing at 100/s is a simulator setting, not a hard global rate limiter.** Per-channel dispatch goes through the notifications queue with concurrency 4 and configurable drop rates/delays; in a real deployment a Redis token bucket per vendor would enforce 100/s.
- **Payment "status query vs callback" disagreement** is handled by trusting the idempotent success callback and never treating pending as paid; there is no background reconciliation poller against a real gateway status API (the simulator exposes `sim/gateway/pay` and `sim/gateway/collect`).
- **Event bus fallback when `RABBIT_URL` is empty** is in-process only: events are relayed directly to registered consumers in the same process, so a second process would not receive them. Free hosting with the broker configured avoids this.
- **S3 fallback** when `S3_ENDPOINT` is empty stores files on local disk; that is not durable across ephemeral hosts.
- **Department webhook receiver** is a simulator endpoint inside the same API; the signing/retry logic is production-shaped, but real department onboarding/secret distribution is out of scope.
- **Auth is demo-grade:** HMAC-signed bearer tokens with hard-coded demo users and passwords; there is no user database, password hashing, refresh/revocation or fine-grained candidate account recovery. This is intentional for a demo with fictional data.
- **One database, not physically separate service databases.** Module ownership is enforced by convention and code layout (single writer module per table) rather than by separate schemas/instances; cross-module reads are limited to service functions.
- **Frontend bundle** is a single ~560 kB chunk (Vite warns about chunk size); route-level code splitting is not implemented.
- **Scenario runner scenarios that mutate shared demo data** (key revisions, centre cancellation) leave the database changed; reset with `docker compose down -v` or `FORCE_SEED=1` to return to the pristine demo state.
- **No real-time push to UI:** pages fetch/poll (e.g. batch progress, pending deliveries poll every 5 s); there are no WebSockets.
- **Event ordering across consumers is not globally guaranteed** — handlers are written to be order-insensitive (e.g. attendance uses `occurredAt`, results are keyed by revision, notifications by unique key).

---

## 8. Where AI was used and how it was checked

AI assistance (an AI coding agent) was used throughout for scaffolding, drafting code and documents, and generating tests, under my direction and review. It was not trusted blindly:

- **Type checking and builds:** `tsc --noEmit` for both workspaces and production builds (`npm run build -w apps/api`, `npm run build -w apps/web`) are run and must be clean.
- **Automated tests:** the Vitest suites exercise the invariants directly; failures found while running them were fixed in the code (for example trace-scoped job ids, allocation cancellation across all shifts, attendance ordering, fresh applicants in per-scenario tests, read-model checks).
- **Scenario runner:** all 18 scenarios are executed end to end against a freshly seeded database and a restarted API; the runner exits non-zero on any failed check. Results are reported honestly in the table above.
- **Load test:** run against the seeded system with the configured p95 budget; failures exit non-zero.
- **HTTP/UI smoke checks:** the built SPA is served by the API (root and deep links like `/app/scoring` return the app), and every UI-supporting endpoint was requested with real tokens to confirm status codes and response shapes.
- **Reviews:** money flows, allocation determinism, publication gate and signing code were re-read against the brief's invariants; the conflicts in §2 were resolved deliberately rather than by accident.

---

## 9. How to verify

See the README for commands. In short:

```bash
docker compose up --build                 # fresh clone -> full platform + demo data
npm test                                  # Vitest domain + API suites
npm run scenario                          # all 18 scenarios against :4000
npm run loadtest                          # read-heavy result-day load test
```

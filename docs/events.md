# Events, queues and webhooks

ParikshaHub moves work asynchronously through two channels with different jobs:

- **RabbitMQ** carries **domain events** (facts that already happened: a payment succeeded, a key was revised, a result revision was published). Events are written to a transactional outbox in the same database transaction as the state change, then relayed by the outbox publisher at-least-once. Consumers are idempotent.
- **Redis / BullMQ** carries **work commands** (things a worker must do: generate this card, score this sheet, dispatch this notification, deliver this webhook). Jobs are retried with exponential backoff.

Nothing depends on a single process: with `RABBIT_URL` unset the relay falls back to an in-process consumer bus, and with `RUN_WORKERS=0` workers can run in a separate container or process.

---

## 1. Event envelope

Every event is persisted in `outbox` and published to the topic exchange `parikshahub.events` with routing key = `event.type`. The envelope:

```json
{
  "id": "uuid",
  "type": "result.published",
  "version": 1,
  "occurredAt": "2026-12-19T07:00:00.000Z",
  "producer": "parikshahub",
  "traceId": "tr_...",
  "aggregateId": "uuid of the aggregate",
  "payload": {}
}
```

- **Outbox columns:** `id`, `topic`, `event_type`, `version`, `aggregate_id`, `dedupe_key` (unique when set), `payload`, `trace_id`, `producer`, `published_at`, `attempts`, `created_at`.
- **Relay:** a timer (150 ms in `startWorkers`) calls `publishOutboxBatch(200)`: unpublished rows are published to the exchange with publisher confirms, then marked `published_at`. A failed publish leaves the row unpublished for the next tick.
- **Consumer inbox:** each consumer registration is identified by `(consumer, eventId)` in `processed_events`. The inbox insert and the handler run inside one transaction; a redelivered event hits the unique key and is skipped. This gives effective exactly-once handling over at-least-once delivery.
- **Rabbit topology:** durable topic exchange `parikshahub.events`, dead-letter exchange `parikshahub.dlx`, one durable queue per consumer (`parikshahub.<consumer>`) bound with `#`, with `x-dead-letter-exchange` set. A handler that throws leaves the inbox rollback in place; the message is rejected without requeue and lands on the DLX. Because the inbox rolled back, replaying the dead-lettered message is safe.
- **Schema evolution:** `upcast()` upgrades older versions to the newest shape at consumption time. `key.revised` v1 (`changes` map) is upcast to v2 (`changedQuestions` array + `droppedQuestion`); handlers may also subscribe to `type@version`.

---

## 2. Event catalogue

Producer column lists the service that writes the outbox row (always in the same transaction as the state change). Traceless fields omitted.

### `payment.succeeded` — v1

- **Producer:** `services/payments.ts` (`handleGatewayCallback`, idempotent callback path)
- **Aggregate:** payment id
- **Payload:** `{ paymentId, applicantId, amountPaise, gatewayPaymentId }`
- **Consumers:** none required (payments state is committed atomically); available to external subscribers / audit.
- **Rules:** callback deduplicated by gateway `eventId`; replaying the same or a late duplicate returns the existing payment and emits nothing new (`dedupeKey: payment.succeeded:<paymentId>`).

### `payment.waived` — v1

- **Producer:** `services/payments.ts`
- **Payload:** `{ paymentId, applicantId }`
- **Meaning:** fee waived (e.g. exempt category) — applicant is eligible without money moving.

### `allocation.completed` — v1

- **Producer:** `services/allocation.ts` (`runAllocation`)
- **Aggregate:** allocation run id
- **Payload:** `{ runId, eligible, allocated, unallocated, byPreference, accessibleAllocated, accessibleCandidates, ...summary }`
- **Consumers:** none (read model / audit).

### `allocation.unassigned` — v1

- **Producer:** `services/allocation.ts` (centre cancellation)
- **Aggregate:** applicant id
- **Payload:** `{ applicantId, fromCentreCode, fromShiftNo, reason: 'centre_cancelled' }`
- **Meaning:** an affected candidate could not be placed elsewhere; the allocation row is removed.

### `allocation.reassigned` — v1

- **Producer:** `services/allocation.ts` (centre cancellation)
- **Aggregate:** applicant id (one event per moved candidate)
- **Payload:** `{ applicantId, fromCentreCode, fromShiftNo, toCentreCode, toCentreName, toShiftNo, toDistrict, fromDistrict, seatType, reassignedAt }`
- **Consumers:**
  - `admit-cards` → `handleAllocationReassigned`: invalidates the old card, creates an urgent reissue batch.
  - `notifications` → creates one `centre_cancelled` notification (SMS first) with event key `reassignment:<aggregateId>:<from>:<to>:<toShift>:<reassignedAt>` so a candidate is told once.
- **Rules:** only candidates of the cancelled centre are moved; deterministic same placement function; `dedupeKey: allocation.reassigned:<applicantId>:<fromShiftId>:<toShiftId>` (one per move).

### `applicant.photo_updated` — v1

- **Producer:** `services/applications.ts`
- **Aggregate:** applicant id
- **Payload:** `{ applicantId, photoVersion }`
- **Consumers:** `admit-cards` → `handleApplicantPhotoUpdated`: invalidates the active card and requests an urgent reissue (`admit.reissue.requested`).
- **Dedupe:** `applicant.photo_updated:<applicantId>:v<photoVersion>`.

### `admit.batch.created` — v1

- **Producer:** `services/admit-cards.ts` (bulk release)
- **Aggregate:** batch id
- **Payload:** `{ batchId, kind: 'bulk', total }`
- **Consumers:** `admit-dispatch` → enqueues BullMQ `admit-cards/generate-bulk` (priority 10).
- **Dedupe:** `admit.batch.created:<batchId>`.

### `admit.reissue.requested` — v1

- **Producer:** `services/admit-cards.ts`
- **Aggregate:** applicant id
- **Payload:** `{ applicantId, batchId, reason }`
- **Consumers:** `admit-dispatch` → enqueues `admit-cards/generate-one` on the urgent lane (priority 1, job id `admit-one-<batchId>-<applicantId>`).
- **Dedupe:** `admit.reissue.requested:<batchId>`.

### `admit.card.issued` — v1

- **Producer:** `services/admit-cards.ts` (`generateCardForApplicant`)
- **Aggregate:** applicant id
- **Payload:** `{ applicantId, cardId, version, photoVersion }`
- **Consumers:** none required (card row, PDF and notifications are written in the same flow).

### `admit.card.invalidated` — v1

- **Producer:** `services/admit-cards.ts`
- **Aggregate:** applicant id
- **Payload:** `{ applicantId, reason, invalidatedCardIds }`
- **Dedupe:** `admit.card.invalidated:<first invalidated card id>`.

### `scan.sheet.corrupt` — v1

- **Producer:** `services/scanning.ts` (hub chunk ingest)
- **Aggregate:** sheet id
- **Payload:** `{ sheetId, batchId, hubId }`
- **Consumers:** none (the sheet is isolated and surfaced on the Scanning & scoring worklist and review queue).

### `score.sheet.scored` — v1

- **Producer:** `services/scoring.ts` (`processSheet`)
- **Aggregate:** sheet id
- **Payload:** `{ sheetId, applicantId, shiftNo, keyVersionId, rawMarks }`
- **Dedupe:** `score.sheet.scored:<sheetId>:<keyVersionId>:<rawMarks>`.

### `key.revised` — v1 (legacy) / v2 (current)

- **Producer:** `services/scoring.ts` (`reviseAnswerKey`)
- **Aggregate:** new key version id
- **Payload v2:** `{ shiftNo, newKeyVersionId, keyVersion, changedQuestions: [{ questionNo, correct[] }], droppedQuestion: number|null, reason }`
- **Payload v1 (legacy):** `{ shiftNo, keyVersionId?, newKeyVersionId?, changes: { "<q>": string[] }, droppedQuestion?, reason }`
- **Upcast:** v1 is converted to v2 on consumption (`changes` map → `changedQuestions`, `droppedQuestion` renamed).
- **Consumers:** `scoring` → `handleKeyRevised` → enqueues `scoring/rescore-shift` (priority 8, job id `rescore-shift-<shiftNo>-<keyVersionId>-<traceId>`). Replaying the same event is a no-op through the inbox; replaying the same job is idempotent through unique score-history rows and the immutable key version.
- **Dedupe:** `key.revised:<new key version id>`.

### `scores.normalised` — v1

- **Producer:** `services/scoring.ts` (`normaliseScores`)
- **Aggregate:** normalisation version id
- **Payload:** `{ normalisationVersionId, version, count, reason }`.

### `objection.filed` — v1

- **Producer:** `services/payments.ts` (objections section)
- **Aggregate:** objection id
- **Payload:** `{ objectionId, applicantId, feeId, questionNo }`
- **Rules:** one open objection per `(applicantId, shiftNo, questionNo, keyVersionId)`; duplicates return 409. A fee row is created unpaid.

### `objection.paid` — v1

- **Producer:** `services/payments.ts` (`payObjectionFee`)
- **Aggregate:** objection id
- **Payload:** `{ objectionId, feeId, amountPaise, gatewayRef }`
- **Rules:** fee transitions once to `paid`; repeated pay is a no-op with `duplicate: true`.

### `objection.refunded` — v1

- **Producer:** `services/payments.ts` (`resolveObjection`)
- **Aggregate:** objection id
- **Payload:** `{ objectionId, feeId, amountPaise, refundId, refundedAt }`
- **Rules:** upheld → fee refunded exactly once (a second resolve is a no-op); rejected → fee is kept.

### `result.published` — v1

- **Producer:** `services/results.ts` (`publishRevision`, also via `publishDueRevisions`)
- **Aggregate:** result revision id
- **Payload:** `{ revisionNo, revisionId, publishedAt, supersedesRevisionNo, count, changedCandidates, reason, meritHash }`
- **Consumers:**
  - `notifications` → `handleResultPublishedForNotifications`: for every candidate in the revision, inserts an SMS notification row (`eventKey: result:<revisionNo>`, unique on applicant × channel × event key) and notifications fan out through the fallback ladder.
  - `departments` → `handleResultPublishedForDepartments`: for each department that owns posts present in the revision, creates a **pending delivery** row with the signed payload (merit entries for that department's posts, plus `changes` versus the superseded revision) and enqueues `departments/deliver` (priority 4, delayed per `nextAttemptAt`).
- **Publication is gated and atomic:** entries and the outbox event commit together only when the gate passes, and the read model (`result_entries`) is updated in the same transaction so lookups never see a partial revision.

---

## 3. Queue catalogue (BullMQ on Redis)

All queues share `DEFAULT_JOB_OPTS`: **attempts: 5**, **exponential backoff starting at 2000 ms**, `removeOnComplete: { count: 2000 }`, `removeOnFail: { count: 5000 }`. Workers use a 30 s lock and 10 s stalled interval, so a killed worker's job is re-delivered after the lock expires and retried idempotently.

| Queue | concurrency (per worker) | Job name | Priority | Job id | Data | Purpose / retry behaviour |
| --- | --- | --- | --- | --- | --- | --- |
| `admit-cards` | 8 | `generate-bulk` | 10 (bulk lane) | BullMQ default | `{ kind: 'bulk', batchId, traceId }` | Fans a batch out to per-candidate items and generates cards. A crash mid-batch leaves `admit_card_items` unfinished; restart/replay resumes without duplicates. After final attempt a single item is marked failed, the batch still completes. |
| `admit-cards` | 8 | `generate-one` | 1 (urgent lane) | `admit-one-<batchId>-<applicantId>` | `{ kind: 'one', applicantId, reason, traceId, batchId }` | Photo updates, cancellations and reissues jump ahead of bulk work. |
| `scoring` | **1** (strict ordering) | `process-sheet` | 5 | `score-sheet-<sheetId>-<traceId>` | `{ kind: 'process-sheet', sheetId, traceId }` | Scores one readable sheet against the current final/provisional key, writes score history, then schedules normalisation when nothing readable is pending. Unreadable/corrupt sheets go to manual review/isolation instead of retrying. |
| `scoring` | 1 | `rescore-shift` | 8 | `rescore-shift-<shiftNo>-<keyVersionId>-<traceId>` | `{ kind: 'rescore-shift', shiftNo, keyVersionId, reason, traceId }` | Re-scores every scored sheet of a shift when a key is revised; score history rows are unique per sheet/key version so a replayed job cannot duplicate marks. |
| `scoring` | 1 | `normalise` | 20 | BullMQ default | `{ kind: 'normalise', reason, traceId }` | z-score normalisation per shift (rounded to 4 dp stored / revision uses 2 dp as specified), versioned snapshot `normalisation_versions`. |
| `notifications` | 4 | `dispatch` | 3 | `notify-<notificationId>-<timestamp>` | `{ kind: 'dispatch', notificationId, traceId }` | Sends on the row's channel; SMS rejected or receipt timed out → mark `failed`, insert next channel (WhatsApp → email) with `onConflictDoNothing` on `(applicantId, channel, eventKey)`. Receipt sweeper reconciles late/missing receipts. |
| `departments` | 4 | `deliver` | 4 | `dept-<deliveryId>-<timestamp>` | `{ kind: 'deliver', deliveryId, traceId }` | POSTs the HMAC-signed payload to the department endpoint. Failure (non-2xx, network error, simulated outage) schedules a retry with delay `min(base * 2^attempts, max)` (defaults base 2000 ms, max 1 h) and never drops the payload. |

### Job & event traceability

Every API request or worker run carries a `traceId` (`tr_...`). It is stored on audit rows, outbox events, queue job data, notification rows and department deliveries, and is returned in the `x-trace-id` response header. `GET /api/admin/traces/:traceId` stitches together audit entries and outbox events for a trace; the Event log and Engineering pages are not part of the product UI, so this lookup is available through the API (and the scenario runner) only.

### Periodic sweepers (workers)

Safe to run on every worker replica; each uses guarded state and idempotent DB writes:

| Sweeper | Interval | Job |
| --- | --- | --- |
| Notifications | 600 ms | re-enqueue `queued` notifications; reconcile `sent` rows whose receipt timed out and trigger fallback |
| Departments | 900 ms | enqueue `deliver` for pending deliveries whose `nextAttemptAt <= now` |
| Results | 700 ms | `publishDueRevisions`: publish scheduled revisions whose `announcedAt <= platform clock now` |
| On worker boot | once | `resumePendingWork`: re-enqueue queued notifications and pending admit batches, flush outbox |

### Failure handling summary

- **Worker killed mid-job:** BullMQ lock expires, job is retried with same job id; domain writes are idempotent (unique card version, score-history unique keys, notification unique key, delivery unique key).
- **Redis unavailable:** API keeps accepting synchronous commands; enqueue failures are logged and the DB rows (`queued` notifications, pending items, pending deliveries, unpublished outbox) are swept when Redis returns.
- **RabbitMQ unavailable:** outbox rows stay unpublished and are retried by the relay each tick; no event is lost because events are only ever removed from the outbox after confirm. With `RABBIT_URL` empty the relay dispatches to in-process handlers instead.
- **Consumer handler fails:** inbox insert rolls back and the message goes to `parikshahub.dlx` (no infinite hot loop); re-drive from the DLX replays safely.

---

## 4. Department webhook contract

When a result revision is published, each department with posts in the revision gets one signed delivery.

- **Endpoint:** `POST {DEPT_WEBHOOK_BASE_URL}/api/sim/departments/:code/webhook` (simulated receiver in this repo; production URL is whatever the department exposes).
- **Headers:**
  - `content-type: application/json`
  - `x-parikshahub-signature: sha256=<hex hmac>`
  - `x-parikshahub-event: result.published`
  - `x-parikshahub-delivery-id: <deliveryId>` (idempotency key for the receiver)
- **Signature:** `hex( HMAC-SHA256( rawRequestBodyBytes, departmentSecret ) )`, compared in constant time. The receiver must verify against the **raw** body bytes before parsing.
- **Body:**

```json
{
  "revisionNo": 2,
  "supersedesRevisionNo": 1,
  "publishedAt": "2026-12-19T07:00:00.000Z",
  "reason": "Corrected key for shift 3",
  "posts": ["Junior Assistant", "..."],
  "candidates": [
    { "applicationNo": "AP-26-100001", "name": "Aarav Reddy", "postName": "Junior Assistant", "rank": 1, "normalisedMarks": 82.14 }
  ],
  "changes": [
    { "applicantId": "...", "applicationNo": "...", "type": "added|removed|changed", "from": { "rank": 5, "normalisedMarks": 70.12 }, "to": { "rank": 2, "normalisedMarks": 78.30 } }
  ]
}
```

- **Retries:** failures schedule exponential backoff (`dept.retryBaseMs` × 2^attempts, capped by `dept.retryMaxMs`, default max 1 h); attempts and `lastError` are recorded and never give up. The `POST /api/admin/departments/:code/outage` simulator switch forces failures so retry/outage recovery can be demonstrated (scenario 14). On recovery the next retry is accepted with 200 and the delivery becomes `delivered`.
- **Idempotency:** `deliveryId` is stable across retries and `(departmentId, eventKey)` is unique, so departments can drop duplicates they have already applied.

The simulator receiver is documented in `docs/openapi.yaml` (`/api/sim/departments/{code}/webhook`) and validates the same signature; tampered bodies return `401 invalid_signature`.

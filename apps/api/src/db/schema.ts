import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const now = () => timestamp('created_at', { withTimezone: true }).defaultNow().notNull();

/* ------------------------------------------------------------------ */
/* Application service                                                 */
/* ------------------------------------------------------------------ */
export const applicants = pgTable(
  'applicants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    applicationNo: text('application_no').notNull(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    mobile: text('mobile').notNull(),
    dob: date('dob').notNull(),
    district: text('district').notNull(),
    postName: text('post_name').notNull(),
    preferences: jsonb('preferences').$type<string[]>().notNull(),
    accessibleSeat: boolean('accessible_seat').default(false).notNull(),
    scribeRequired: boolean('scribe_required').default(false).notNull(),
    feeWaived: boolean('fee_waived').default(false).notNull(),
    photoKey: text('photo_key').default('').notNull(),
    photoVersion: integer('photo_version').default(1).notNull(),
    createdAt: now(),
  },
  (t) => ({
    appNoIdx: uniqueIndex('applicants_application_no_uq').on(t.applicationNo),
    emailIdx: index('applicants_email_idx').on(t.email),
  }),
);

export const auditLog = pgTable('audit_log', {
  id: uuid('id').primaryKey().defaultRandom(),
  actor: text('actor').notNull(),
  action: text('action').notNull(),
  entity: text('entity').notNull(),
  entityId: text('entity_id').notNull(),
  detail: jsonb('detail').$type<Record<string, unknown>>().default({}).notNull(),
  traceId: text('trace_id'),
  createdAt: now(),
});

/* ------------------------------------------------------------------ */
/* Payment service                                                     */
/* ------------------------------------------------------------------ */
export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    applicantId: uuid('applicant_id')
      .notNull()
      .references(() => applicants.id),
    amountPaise: integer('amount_paise').default(50000).notNull(),
    status: text('status').default('created').notNull(), // created | paid | waived | refunded
    waived: boolean('waived').default(false).notNull(),
    gatewayPaymentId: text('gateway_payment_id'),
    gatewayRef: text('gateway_ref'),
    idempotencyKey: text('idempotency_key'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    refundStatus: text('refund_status').default('none').notNull(), // none | refunded
    refundId: text('refund_id'),
    refundedAt: timestamp('refunded_at', { withTimezone: true }),
    createdAt: now(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    applicantUq: uniqueIndex('payments_applicant_uq').on(t.applicantId),
    gatewayPayUq: uniqueIndex('payments_gateway_payment_uq').on(t.gatewayPaymentId),
    idemUq: uniqueIndex('payments_idempotency_uq').on(t.idempotencyKey),
    refundUq: uniqueIndex('payments_refund_uq').on(t.refundId),
  }),
);

export const objections = pgTable(
  'objections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    applicantId: uuid('applicant_id')
      .notNull()
      .references(() => applicants.id),
    shiftNo: integer('shift_no').notNull(),
    questionNo: integer('question_no').notNull(),
    keyVersionId: uuid('key_version_id').notNull(),
    reason: text('reason').notNull(),
    status: text('status').default('filed').notNull(), // filed | upheld | rejected
    createdAt: now(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  },
  (t) => ({
    onePerQuestion: uniqueIndex('objections_one_per_question_uq').on(t.applicantId, t.shiftNo, t.questionNo, t.keyVersionId),
  }),
);

export const objectionFees = pgTable(
  'objection_fees',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    objectionId: uuid('objection_id')
      .notNull()
      .references(() => objections.id),
    applicantId: uuid('applicant_id').notNull(),
    amountPaise: integer('amount_paise').default(10000).notNull(),
    status: text('status').default('created').notNull(), // created | paid | refunded
    gatewayRef: text('gateway_ref'),
    refundId: text('refund_id'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    refundedAt: timestamp('refunded_at', { withTimezone: true }),
    createdAt: now(),
  },
  (t) => ({
    objectionUq: uniqueIndex('objection_fees_objection_uq').on(t.objectionId),
    refundUq: uniqueIndex('objection_fees_refund_uq').on(t.refundId),
  }),
);

/* ------------------------------------------------------------------ */
/* Allocation service                                                  */
/* ------------------------------------------------------------------ */
export const centres = pgTable(
  'centres',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    district: text('district').notNull(),
    createdAt: now(),
  },
  (t) => ({ codeUq: uniqueIndex('centres_code_uq').on(t.code) }),
);

export const centreShifts = pgTable(
  'centre_shifts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    centreId: uuid('centre_id')
      .notNull()
      .references(() => centres.id),
    shiftNo: integer('shift_no').notNull(),
    examDate: date('exam_date').notNull(),
    capacity: integer('capacity').notNull(),
    accessibleCapacity: integer('accessible_capacity').notNull(),
    status: text('status').default('active').notNull(), // active | cancelled
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    centreShiftUq: uniqueIndex('centre_shifts_centre_shift_uq').on(t.centreId, t.shiftNo),
  }),
);

export const allocationRuns = pgTable(
  'allocation_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runNo: text('run_no').notNull(),
    inputHash: text('input_hash').notNull(),
    status: text('status').default('completed').notNull(),
    summary: jsonb('summary').$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: now(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => ({ runNoUq: uniqueIndex('allocation_runs_run_no_uq').on(t.runNo) }),
);

export const allocations = pgTable(
  'allocations',
  {
    applicantId: uuid('applicant_id')
      .primaryKey()
      .references(() => applicants.id),
    runId: uuid('run_id')
      .notNull()
      .references(() => allocationRuns.id),
    centreShiftId: uuid('centre_shift_id')
      .notNull()
      .references(() => centreShifts.id),
    seatType: text('seat_type').default('general').notNull(), // general | accessible
    createdAt: now(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({ shiftIdx: index('allocations_centre_shift_idx').on(t.centreShiftId) }),
);

/* ------------------------------------------------------------------ */
/* Admit card service                                                  */
/* ------------------------------------------------------------------ */
export const admitCardBatches = pgTable('admit_card_batches', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: text('kind').default('bulk').notNull(),
  total: integer('total').notNull(),
  status: text('status').default('pending').notNull(), // pending | running | completed
  reason: text('reason').default('').notNull(),
  createdAt: now(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
});

export const admitCards = pgTable(
  'admit_cards',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    applicantId: uuid('applicant_id')
      .notNull()
      .references(() => applicants.id),
    batchId: uuid('batch_id').references(() => admitCardBatches.id),
    version: integer('version').notNull(),
    photoVersion: integer('photo_version').notNull(),
    status: text('status').default('active').notNull(), // active | invalid
    objectKey: text('object_key').notNull(),
    sha256: text('sha256').notNull(),
    qrToken: text('qr_token').notNull(),
    issuedAt: timestamp('issued_at', { withTimezone: true }).defaultNow().notNull(),
    invalidatedAt: timestamp('invalidated_at', { withTimezone: true }),
    reason: text('reason').default('').notNull(),
  },
  (t) => ({
    applicantVersionUq: uniqueIndex('admit_cards_applicant_version_uq').on(t.applicantId, t.version),
    oneActive: uniqueIndex('admit_cards_one_active_uq')
      .on(t.applicantId)
      .where(sql`status = 'active'`),
    qrUq: uniqueIndex('admit_cards_qr_token_uq').on(t.qrToken),
  }),
);

export const admitCardItems = pgTable(
  'admit_card_items',
  {
    batchId: uuid('batch_id')
      .notNull()
      .references(() => admitCardBatches.id),
    applicantId: uuid('applicant_id')
      .notNull()
      .references(() => applicants.id),
    status: text('status').default('pending').notNull(), // pending | done
    error: text('error'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.batchId, t.applicantId] }) }),
);

/* ------------------------------------------------------------------ */
/* Scanning + scoring services                                         */
/* ------------------------------------------------------------------ */
export const answerKeyVersions = pgTable(
  'answer_key_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shiftNo: integer('shift_no').notNull(),
    version: integer('version').notNull(),
    status: text('status').default('provisional').notNull(), // provisional | final | superseded
    questions: jsonb('questions')
      .$type<Array<{ q: number; correct: string[]; dropped?: boolean }>>()
      .notNull(),
    createdBy: text('created_by').default('system').notNull(),
    createdAt: now(),
  },
  (t) => ({ shiftVersionUq: uniqueIndex('answer_key_shift_version_uq').on(t.shiftNo, t.version) }),
);

export const ingestionBatches = pgTable('ingestion_batches', {
  batchId: text('batch_id').primaryKey(),
  hubId: text('hub_id').notNull(),
  shiftNo: integer('shift_no').notNull(),
  totalChunks: integer('total_chunks').notNull(),
  expectedCount: integer('expected_count').notNull(),
  checksum: text('checksum').notNull(),
  status: text('status').default('receiving').notNull(), // receiving | completed
  createdAt: now(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
});

export const uploadChunks = pgTable(
  'upload_chunks',
  {
    batchId: text('batch_id').notNull(),
    chunkIndex: integer('chunk_index').notNull(),
    checksum: text('checksum').notNull(),
    sheetCount: integer('sheet_count').notNull(),
    createdAt: now(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.batchId, t.chunkIndex] }) }),
);

export const sheets = pgTable(
  'sheets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sheetId: text('sheet_id').notNull().unique(),
    applicantId: uuid('applicant_id')
      .notNull()
      .references(() => applicants.id),
    shiftNo: integer('shift_no').notNull(),
    batchId: text('batch_id'),
    hubId: text('hub_id'),
    imageKey: text('image_key').default('').notNull(),
    imageSha256: text('image_sha256').default('').notNull(),
    status: text('status').default('uploaded').notNull(), // uploaded | needs_review | manual_review | scored | invalid | absent
    machineReadable: boolean('machine_readable').default(true).notNull(),
    responses: jsonb('responses').$type<Record<string, string | null> | null>(),
    createdAt: now(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    applicantIdx: index('sheets_applicant_idx').on(t.applicantId),
    shiftIdx: index('sheets_shift_idx').on(t.shiftNo),
  }),
);

export const scores = pgTable('scores', {
  sheetId: text('sheet_id')
    .primaryKey()
    .references(() => sheets.sheetId),
  applicantId: uuid('applicant_id')
    .notNull()
    .references(() => applicants.id),
  shiftNo: integer('shift_no').notNull(),
  keyVersionId: uuid('key_version_id')
    .notNull()
    .references(() => answerKeyVersions.id),
  normalisationVersionId: uuid('normalisation_version_id'),
  rawMarks: numeric('raw_marks', { precision: 10, scale: 2 }).notNull(),
  correctCount: integer('correct_count').default(0).notNull(),
  wrongCount: integer('wrong_count').default(0).notNull(),
  blankCount: integer('blank_count').default(0).notNull(),
  normalisedMarks: numeric('normalised_marks', { precision: 10, scale: 2 }),
  status: text('status').default('scored').notNull(), // scored | needs_review
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const scoreHistory = pgTable(
  'score_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sheetId: text('sheet_id').notNull(),
    applicantId: uuid('applicant_id').notNull(),
    shiftNo: integer('shift_no').notNull(),
    keyVersionId: uuid('key_version_id').notNull(),
    normalisationVersionId: uuid('normalisation_version_id'),
    rawMarks: numeric('raw_marks', { precision: 10, scale: 2 }).notNull(),
    normalisedMarks: numeric('normalised_marks', { precision: 10, scale: 2 }),
    reason: text('reason').default('initial_score').notNull(),
    createdAt: now(),
  },
  (t) => ({ sheetIdx: index('score_history_sheet_idx').on(t.sheetId), appIdx: index('score_history_app_idx').on(t.applicantId) }),
);

export const attendance = pgTable(
  'attendance',
  {
    applicantId: uuid('applicant_id').notNull(),
    shiftNo: integer('shift_no').notNull(),
    centreCode: text('centre_code'),
    status: text('status').notNull(), // present | absent
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.applicantId, t.shiftNo] }) }),
);

export const normalisationVersions = pgTable(
  'normalisation_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    version: integer('version').notNull(),
    overallMean: numeric('overall_mean', { precision: 10, scale: 4 }).notNull(),
    overallStddev: numeric('overall_stddev', { precision: 10, scale: 4 }).notNull(),
    shiftStats: jsonb('shift_stats')
      .$type<Record<string, { mean: number; stddev: number; count: number }>>()
      .notNull(),
    signature: text('signature').default('').notNull(),
    reason: text('reason').default('').notNull(),
    createdAt: now(),
  },
  (t) => ({ versionUq: uniqueIndex('normalisation_version_uq').on(t.version) }),
);

/* ------------------------------------------------------------------ */
/* Result service (read models)                                        */
/* ------------------------------------------------------------------ */
export const resultRevisions = pgTable(
  'result_revisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    revisionNo: integer('revision_no').notNull(),
    status: text('status').default('scheduled').notNull(), // scheduled | published | superseded
    announcedAt: timestamp('announced_at', { withTimezone: true }).notNull(),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    reason: text('reason').default('').notNull(),
    supersedesRevisionNo: integer('supersedes_revision_no'),
    summary: jsonb('summary').$type<Record<string, unknown>>().default({}).notNull(),
    createdBy: text('created_by').default('system').notNull(),
    createdAt: now(),
  },
  (t) => ({ revisionUq: uniqueIndex('result_revisions_no_uq').on(t.revisionNo) }),
);

export const resultEntries = pgTable(
  'result_entries',
  {
    revisionId: uuid('revision_id')
      .notNull()
      .references(() => resultRevisions.id, { onDelete: 'cascade' }),
    applicantId: uuid('applicant_id')
      .notNull()
      .references(() => applicants.id),
    applicationNo: text('application_no').notNull(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    mobile: text('mobile').notNull(),
    shiftNo: integer('shift_no').notNull(),
    rawMarks: numeric('raw_marks', { precision: 10, scale: 2 }).notNull(),
    normalisedMarks: numeric('normalised_marks', { precision: 10, scale: 2 }).notNull(),
    rank: integer('rank').notNull(),
    wrongCount: integer('wrong_count').default(0).notNull(),
    dob: date('dob').notNull(),
    centreCode: text('centre_code'),
    centreName: text('centre_name'),
    sheetId: text('sheet_id').notNull(),
    keyVersionId: uuid('key_version_id').notNull(),
    normalisationVersionId: uuid('normalisation_version_id').notNull(),
    markChanges: jsonb('mark_changes').$type<Array<Record<string, unknown>>>().default([]).notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.revisionId, t.applicantId] }),
    appIdx: index('result_entries_app_no_idx').on(t.applicationNo),
    rankIdx: index('result_entries_rank_idx').on(t.revisionId, t.rank),
  }),
);

/* ------------------------------------------------------------------ */
/* Notification + department services                                  */
/* ------------------------------------------------------------------ */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    applicantId: uuid('applicant_id')
      .notNull()
      .references(() => applicants.id),
    channel: text('channel').notNull(), // sms | whatsapp | email
    template: text('template').notNull(),
    eventKey: text('event_key').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().default({}).notNull(),
    status: text('status').default('queued').notNull(), // queued | sent | delivered | failed
    providerMessageId: text('provider_message_id'),
    attempts: integer('attempts').default(0).notNull(),
    lastError: text('last_error'),
    createdAt: now(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  },
  (t) => ({
    onePerChannel: uniqueIndex('notifications_once_uq').on(t.applicantId, t.channel, t.eventKey),
  }),
);

export const departments = pgTable(
  'departments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    postNames: jsonb('post_names').$type<string[]>().notNull(),
    webhookUrl: text('webhook_url').notNull(),
    secret: text('secret').notNull(),
    createdAt: now(),
  },
  (t) => ({ codeUq: uniqueIndex('departments_code_uq').on(t.code) }),
);

export const departmentDeliveries = pgTable(
  'department_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    departmentId: uuid('department_id')
      .notNull()
      .references(() => departments.id),
    eventKey: text('event_key').notNull(),
    eventType: text('event_type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: text('status').default('pending').notNull(), // pending | delivered | failed
    attempts: integer('attempts').default(0).notNull(),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).defaultNow().notNull(),
    lastError: text('last_error'),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    createdAt: now(),
  },
  (t) => ({ onceUq: uniqueIndex('department_deliveries_once_uq').on(t.departmentId, t.eventKey) }),
);

/* ------------------------------------------------------------------ */
/* Platform / infrastructure                                           */
/* ------------------------------------------------------------------ */
export const outbox = pgTable(
  'outbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    topic: text('topic').default('domain').notNull(),
    eventType: text('event_type').notNull(),
    version: integer('version').default(1).notNull(),
    aggregateId: text('aggregate_id').notNull(),
    dedupeKey: text('dedupe_key'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    producer: text('producer').default('parikshahub').notNull(),
    traceId: text('trace_id').notNull(),
    attempts: integer('attempts').default(0).notNull(),
    createdAt: now(),
    publishedAt: timestamp('published_at', { withTimezone: true }),
  },
  (t) => ({ dedupeUq: uniqueIndex('outbox_dedupe_uq').on(t.dedupeKey) }),
);

export const processedEvents = pgTable(
  'processed_events',
  {
    consumer: text('consumer').notNull(),
    eventId: text('event_id').notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.consumer, t.eventId] }) }),
);

export const simulatorConfig = pgTable('simulator_config', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const appClock = pgTable('app_clock', {
  id: integer('id').primaryKey(),
  fixedNow: timestamp('fixed_now', { withTimezone: true }),
});

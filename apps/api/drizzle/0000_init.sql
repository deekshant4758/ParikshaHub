CREATE TABLE "admit_card_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text DEFAULT 'bulk' NOT NULL,
	"total" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "admit_card_items" (
	"batch_id" uuid NOT NULL,
	"applicant_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admit_card_items_batch_id_applicant_id_pk" PRIMARY KEY("batch_id","applicant_id")
);
--> statement-breakpoint
CREATE TABLE "admit_cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"applicant_id" uuid NOT NULL,
	"batch_id" uuid,
	"version" integer NOT NULL,
	"photo_version" integer NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"object_key" text NOT NULL,
	"sha256" text NOT NULL,
	"qr_token" text NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"invalidated_at" timestamp with time zone,
	"reason" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "allocation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_no" text NOT NULL,
	"input_hash" text NOT NULL,
	"status" text DEFAULT 'completed' NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "allocations" (
	"applicant_id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"centre_shift_id" uuid NOT NULL,
	"seat_type" text DEFAULT 'general' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "answer_key_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shift_no" integer NOT NULL,
	"version" integer NOT NULL,
	"status" text DEFAULT 'provisional' NOT NULL,
	"questions" jsonb NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_clock" (
	"id" integer PRIMARY KEY NOT NULL,
	"fixed_now" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "applicants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_no" text NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"mobile" text NOT NULL,
	"dob" date NOT NULL,
	"district" text NOT NULL,
	"post_name" text NOT NULL,
	"preferences" jsonb NOT NULL,
	"accessible_seat" boolean DEFAULT false NOT NULL,
	"scribe_required" boolean DEFAULT false NOT NULL,
	"fee_waived" boolean DEFAULT false NOT NULL,
	"photo_key" text DEFAULT '' NOT NULL,
	"photo_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "attendance" (
	"applicant_id" uuid NOT NULL,
	"shift_no" integer NOT NULL,
	"centre_code" text,
	"status" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_applicant_id_shift_no_pk" PRIMARY KEY("applicant_id","shift_no")
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"entity" text NOT NULL,
	"entity_id" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"trace_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "centre_shifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"centre_id" uuid NOT NULL,
	"shift_no" integer NOT NULL,
	"exam_date" date NOT NULL,
	"capacity" integer NOT NULL,
	"accessible_capacity" integer NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "centres" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"district" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "department_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"department_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"event_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "departments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"post_names" jsonb NOT NULL,
	"webhook_url" text NOT NULL,
	"secret" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ingestion_batches" (
	"batch_id" text PRIMARY KEY NOT NULL,
	"hub_id" text NOT NULL,
	"shift_no" integer NOT NULL,
	"total_chunks" integer NOT NULL,
	"expected_count" integer NOT NULL,
	"checksum" text NOT NULL,
	"status" text DEFAULT 'receiving' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "normalisation_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" integer NOT NULL,
	"overall_mean" numeric(10, 4) NOT NULL,
	"overall_stddev" numeric(10, 4) NOT NULL,
	"shift_stats" jsonb NOT NULL,
	"signature" text DEFAULT '' NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"applicant_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"template" text NOT NULL,
	"event_key" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"provider_message_id" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"delivered_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "objection_fees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"objection_id" uuid NOT NULL,
	"applicant_id" uuid NOT NULL,
	"amount_paise" integer DEFAULT 10000 NOT NULL,
	"status" text DEFAULT 'created' NOT NULL,
	"gateway_ref" text,
	"refund_id" text,
	"paid_at" timestamp with time zone,
	"refunded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "objections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"applicant_id" uuid NOT NULL,
	"shift_no" integer NOT NULL,
	"question_no" integer NOT NULL,
	"key_version_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'filed' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"topic" text DEFAULT 'domain' NOT NULL,
	"event_type" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"aggregate_id" text NOT NULL,
	"dedupe_key" text,
	"payload" jsonb NOT NULL,
	"producer" text DEFAULT 'parikshahub' NOT NULL,
	"trace_id" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"applicant_id" uuid NOT NULL,
	"amount_paise" integer DEFAULT 50000 NOT NULL,
	"status" text DEFAULT 'created' NOT NULL,
	"waived" boolean DEFAULT false NOT NULL,
	"gateway_payment_id" text,
	"gateway_ref" text,
	"idempotency_key" text,
	"paid_at" timestamp with time zone,
	"refund_status" text DEFAULT 'none' NOT NULL,
	"refund_id" text,
	"refunded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "processed_events" (
	"consumer" text NOT NULL,
	"event_id" text NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "processed_events_consumer_event_id_pk" PRIMARY KEY("consumer","event_id")
);
--> statement-breakpoint
CREATE TABLE "result_entries" (
	"revision_id" uuid NOT NULL,
	"applicant_id" uuid NOT NULL,
	"application_no" text NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"mobile" text NOT NULL,
	"shift_no" integer NOT NULL,
	"raw_marks" numeric(10, 2) NOT NULL,
	"normalised_marks" numeric(10, 2) NOT NULL,
	"rank" integer NOT NULL,
	"wrong_count" integer DEFAULT 0 NOT NULL,
	"dob" date NOT NULL,
	"centre_code" text,
	"centre_name" text,
	"sheet_id" text NOT NULL,
	"key_version_id" uuid NOT NULL,
	"normalisation_version_id" uuid NOT NULL,
	"mark_changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "result_entries_revision_id_applicant_id_pk" PRIMARY KEY("revision_id","applicant_id")
);
--> statement-breakpoint
CREATE TABLE "result_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"revision_no" integer NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"announced_at" timestamp with time zone NOT NULL,
	"published_at" timestamp with time zone,
	"reason" text DEFAULT '' NOT NULL,
	"supersedes_revision_no" integer,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "score_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sheet_id" text NOT NULL,
	"applicant_id" uuid NOT NULL,
	"shift_no" integer NOT NULL,
	"key_version_id" uuid NOT NULL,
	"normalisation_version_id" uuid,
	"raw_marks" numeric(10, 2) NOT NULL,
	"normalised_marks" numeric(10, 2),
	"reason" text DEFAULT 'initial_score' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scores" (
	"sheet_id" text PRIMARY KEY NOT NULL,
	"applicant_id" uuid NOT NULL,
	"shift_no" integer NOT NULL,
	"key_version_id" uuid NOT NULL,
	"normalisation_version_id" uuid,
	"raw_marks" numeric(10, 2) NOT NULL,
	"correct_count" integer DEFAULT 0 NOT NULL,
	"wrong_count" integer DEFAULT 0 NOT NULL,
	"blank_count" integer DEFAULT 0 NOT NULL,
	"normalised_marks" numeric(10, 2),
	"status" text DEFAULT 'scored' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sheets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sheet_id" text NOT NULL,
	"applicant_id" uuid NOT NULL,
	"shift_no" integer NOT NULL,
	"batch_id" text,
	"hub_id" text,
	"image_key" text DEFAULT '' NOT NULL,
	"image_sha256" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'uploaded' NOT NULL,
	"machine_readable" boolean DEFAULT true NOT NULL,
	"responses" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sheets_sheet_id_unique" UNIQUE("sheet_id")
);
--> statement-breakpoint
CREATE TABLE "simulator_config" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "upload_chunks" (
	"batch_id" text NOT NULL,
	"chunk_index" integer NOT NULL,
	"checksum" text NOT NULL,
	"sheet_count" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "upload_chunks_batch_id_chunk_index_pk" PRIMARY KEY("batch_id","chunk_index")
);
--> statement-breakpoint
ALTER TABLE "admit_card_items" ADD CONSTRAINT "admit_card_items_batch_id_admit_card_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."admit_card_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admit_card_items" ADD CONSTRAINT "admit_card_items_applicant_id_applicants_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "public"."applicants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admit_cards" ADD CONSTRAINT "admit_cards_applicant_id_applicants_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "public"."applicants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admit_cards" ADD CONSTRAINT "admit_cards_batch_id_admit_card_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."admit_card_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_applicant_id_applicants_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "public"."applicants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_run_id_allocation_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."allocation_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_centre_shift_id_centre_shifts_id_fk" FOREIGN KEY ("centre_shift_id") REFERENCES "public"."centre_shifts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "centre_shifts" ADD CONSTRAINT "centre_shifts_centre_id_centres_id_fk" FOREIGN KEY ("centre_id") REFERENCES "public"."centres"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "department_deliveries" ADD CONSTRAINT "department_deliveries_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_applicant_id_applicants_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "public"."applicants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "objection_fees" ADD CONSTRAINT "objection_fees_objection_id_objections_id_fk" FOREIGN KEY ("objection_id") REFERENCES "public"."objections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "objections" ADD CONSTRAINT "objections_applicant_id_applicants_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "public"."applicants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_applicant_id_applicants_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "public"."applicants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "result_entries" ADD CONSTRAINT "result_entries_revision_id_result_revisions_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."result_revisions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "result_entries" ADD CONSTRAINT "result_entries_applicant_id_applicants_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "public"."applicants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scores" ADD CONSTRAINT "scores_sheet_id_sheets_sheet_id_fk" FOREIGN KEY ("sheet_id") REFERENCES "public"."sheets"("sheet_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scores" ADD CONSTRAINT "scores_applicant_id_applicants_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "public"."applicants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scores" ADD CONSTRAINT "scores_key_version_id_answer_key_versions_id_fk" FOREIGN KEY ("key_version_id") REFERENCES "public"."answer_key_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sheets" ADD CONSTRAINT "sheets_applicant_id_applicants_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "public"."applicants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "admit_cards_applicant_version_uq" ON "admit_cards" USING btree ("applicant_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "admit_cards_one_active_uq" ON "admit_cards" USING btree ("applicant_id") WHERE status = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "admit_cards_qr_token_uq" ON "admit_cards" USING btree ("qr_token");--> statement-breakpoint
CREATE UNIQUE INDEX "allocation_runs_run_no_uq" ON "allocation_runs" USING btree ("run_no");--> statement-breakpoint
CREATE INDEX "allocations_centre_shift_idx" ON "allocations" USING btree ("centre_shift_id");--> statement-breakpoint
CREATE UNIQUE INDEX "answer_key_shift_version_uq" ON "answer_key_versions" USING btree ("shift_no","version");--> statement-breakpoint
CREATE UNIQUE INDEX "applicants_application_no_uq" ON "applicants" USING btree ("application_no");--> statement-breakpoint
CREATE INDEX "applicants_email_idx" ON "applicants" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "centre_shifts_centre_shift_uq" ON "centre_shifts" USING btree ("centre_id","shift_no");--> statement-breakpoint
CREATE UNIQUE INDEX "centres_code_uq" ON "centres" USING btree ("code");--> statement-breakpoint
CREATE UNIQUE INDEX "department_deliveries_once_uq" ON "department_deliveries" USING btree ("department_id","event_key");--> statement-breakpoint
CREATE UNIQUE INDEX "departments_code_uq" ON "departments" USING btree ("code");--> statement-breakpoint
CREATE UNIQUE INDEX "normalisation_version_uq" ON "normalisation_versions" USING btree ("version");--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_once_uq" ON "notifications" USING btree ("applicant_id","channel","event_key");--> statement-breakpoint
CREATE UNIQUE INDEX "objection_fees_objection_uq" ON "objection_fees" USING btree ("objection_id");--> statement-breakpoint
CREATE UNIQUE INDEX "objection_fees_refund_uq" ON "objection_fees" USING btree ("refund_id");--> statement-breakpoint
CREATE UNIQUE INDEX "objections_one_per_question_uq" ON "objections" USING btree ("applicant_id","shift_no","question_no","key_version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "outbox_dedupe_uq" ON "outbox" USING btree ("dedupe_key");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_applicant_uq" ON "payments" USING btree ("applicant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_gateway_payment_uq" ON "payments" USING btree ("gateway_payment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_idempotency_uq" ON "payments" USING btree ("idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_refund_uq" ON "payments" USING btree ("refund_id");--> statement-breakpoint
CREATE INDEX "result_entries_app_no_idx" ON "result_entries" USING btree ("application_no");--> statement-breakpoint
CREATE INDEX "result_entries_rank_idx" ON "result_entries" USING btree ("revision_id","rank");--> statement-breakpoint
CREATE UNIQUE INDEX "result_revisions_no_uq" ON "result_revisions" USING btree ("revision_no");--> statement-breakpoint
CREATE INDEX "score_history_sheet_idx" ON "score_history" USING btree ("sheet_id");--> statement-breakpoint
CREATE INDEX "score_history_app_idx" ON "score_history" USING btree ("applicant_id");--> statement-breakpoint
CREATE INDEX "sheets_applicant_idx" ON "sheets" USING btree ("applicant_id");--> statement-breakpoint
CREATE INDEX "sheets_shift_idx" ON "sheets" USING btree ("shift_no");
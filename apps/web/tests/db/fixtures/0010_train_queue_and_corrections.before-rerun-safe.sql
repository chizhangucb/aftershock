CREATE TYPE "public"."train_backend" AS ENUM('lerobot', 'openpi');--> statement-breakpoint
CREATE TABLE "run_correction" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"run_frames" integer NOT NULL,
	"position" integer NOT NULL,
	"start_frame" integer NOT NULL,
	"end_frame" integer NOT NULL,
	"jump_deg" double precision NOT NULL,
	"flagged" boolean NOT NULL,
	CONSTRAINT "run_correction_run_id_position_unique" UNIQUE("run_id","position"),
	CONSTRAINT "run_correction_position" CHECK ("run_correction"."position" >= 0),
	CONSTRAINT "run_correction_order" CHECK ("run_correction"."start_frame" >= 0 and "run_correction"."end_frame" > "run_correction"."start_frame"),
	CONSTRAINT "run_correction_within_run" CHECK ("run_correction"."end_frame" <= "run_correction"."run_frames"),
	CONSTRAINT "run_correction_jump" CHECK ("run_correction"."jump_deg" >= 0)
);
--> statement-breakpoint
CREATE TABLE "runner" (
	"id" uuid PRIMARY KEY NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"host" text NOT NULL,
	"gpus" jsonb NOT NULL,
	"backends" jsonb NOT NULL,
	"version" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runner_name" CHECK ("runner"."name" <> '')
);
--> statement-breakpoint
CREATE TABLE "train_job_claim" (
	"id" uuid PRIMARY KEY NOT NULL,
	"runner_id" uuid NOT NULL,
	"job_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "train_job_event" (
	"id" uuid PRIMARY KEY NOT NULL,
	"job_id" uuid NOT NULL,
	"claim_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"state" "train_job_state" NOT NULL,
	"body" jsonb NOT NULL,
	"cancel" boolean NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "train_job_event_job_id_claim_id_seq_unique" UNIQUE("job_id","claim_id","seq"),
	CONSTRAINT "train_job_event_seq" CHECK ("train_job_event"."seq" >= 1),
	CONSTRAINT "train_job_event_state" CHECK ("train_job_event"."state" <> 'queued')
);
--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "backend" "train_backend";--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "batch_size" integer;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "holdout_fraction" double precision DEFAULT 0.1 NOT NULL;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "options" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "estimates" jsonb;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "runner_id" uuid;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "claim_id" uuid;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "lease_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "last_seq" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "claims" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "step" integer;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "loss" double precision;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "eta_s" integer;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "dataset_built" jsonb;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "log_tail" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "seconds_per_step" double precision;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "checkpoint_uri" text;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "checkpoint_size_bytes" bigint;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "checkpoint_sha256" text;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "val_action_error" double precision;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "failure_reason" text;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "cancel_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "blocked_reason" text;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "train_job" ADD COLUMN "finished_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "run_correction" ADD CONSTRAINT "run_correction_run_id_run_frames_run_id_frames_fk" FOREIGN KEY ("run_id","run_frames") REFERENCES "public"."run"("id","frames") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "runner" ADD CONSTRAINT "runner_company_id_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."company"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "train_job_claim" ADD CONSTRAINT "train_job_claim_runner_id_runner_id_fk" FOREIGN KEY ("runner_id") REFERENCES "public"."runner"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "train_job_claim" ADD CONSTRAINT "train_job_claim_job_id_train_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."train_job"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "train_job_event" ADD CONSTRAINT "train_job_event_job_id_train_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."train_job"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "runner_company_id_index" ON "runner" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "train_job_claim_job_id_index" ON "train_job_claim" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "train_job_event_job_id_received_at_index" ON "train_job_event" USING btree ("job_id","received_at");--> statement-breakpoint
ALTER TABLE "train_job" ADD CONSTRAINT "train_job_runner_id_runner_id_fk" FOREIGN KEY ("runner_id") REFERENCES "public"."runner"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "train_job_company_id_state_created_at_index" ON "train_job" USING btree ("company_id","state","created_at");--> statement-breakpoint
ALTER TABLE "train_job" ADD CONSTRAINT "train_job_batch_size" CHECK ("train_job"."batch_size" > 0);--> statement-breakpoint
ALTER TABLE "train_job" ADD CONSTRAINT "train_job_holdout_fraction" CHECK ("train_job"."holdout_fraction" >= 0 and "train_job"."holdout_fraction" < 1);--> statement-breakpoint
ALTER TABLE "train_job" ADD CONSTRAINT "train_job_lease" CHECK (("train_job"."claim_id" is null) = ("train_job"."lease_expires_at" is null) and ("train_job"."claim_id" is null or "train_job"."runner_id" is not null));--> statement-breakpoint
ALTER TABLE "train_job" ADD CONSTRAINT "train_job_finished_holds_no_lease" CHECK ("train_job"."state" not in ('done', 'failed') or "train_job"."claim_id" is null);--> statement-breakpoint
ALTER TABLE "train_job" ADD CONSTRAINT "train_job_failed_has_reason" CHECK (("train_job"."state" = 'failed') = ("train_job"."failure_reason" is not null));--> statement-breakpoint
ALTER TABLE "train_job" ADD CONSTRAINT "train_job_checkpoint_sha256" CHECK ("train_job"."checkpoint_sha256" ~ '^[0-9a-f]{64}$');--> statement-breakpoint
ALTER TABLE "train_job" ADD CONSTRAINT "train_job_checkpoint" CHECK ("train_job"."checkpoint_uri" is null or ("train_job"."state" = 'done' and "train_job"."checkpoint_size_bytes" >= 0));
CREATE TYPE "public"."criterion_group" AS ENUM('cstep', 'cok');--> statement-breakpoint
CREATE TYPE "public"."data_kind" AS ENUM('teleop', 'rec');--> statement-breakpoint
CREATE TYPE "public"."label_source" AS ENUM('auto', 'human');--> statement-breakpoint
CREATE TYPE "public"."model_family" AS ENUM('pi0.5', 'SmolVLA', 'Dream-1');--> statement-breakpoint
CREATE TYPE "public"."policy_host" AS ENUM('local', 'server', 'api');--> statement-breakpoint
CREATE TYPE "public"."robot_type" AS ENUM('so101', 'koch', 'piper', 'other');--> statement-breakpoint
CREATE TYPE "public"."rules_source" AS ENUM('agent', 'file', 'none');--> statement-breakpoint
CREATE TYPE "public"."run_outcome" AS ENUM('autonomous_success', 'completed_with_help', 'failed', 'aborted');--> statement-breakpoint
CREATE TYPE "public"."segment_kind" AS ENUM('policy', 'recovery', 'correction');--> statement-breakpoint
CREATE TYPE "public"."train_job_state" AS ENUM('queued', 'preparing', 'training', 'done', 'failed');--> statement-breakpoint
CREATE TYPE "public"."train_method" AS ENUM('full', 'lora');--> statement-breakpoint
CREATE TABLE "api_key" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"key_hash" text NOT NULL,
	"suffix" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "api_key_key_hash_unique" UNIQUE("key_hash"),
	CONSTRAINT "api_key_hash" CHECK ("api_key"."key_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "api_key_suffix" CHECK (length("api_key"."suffix") = 4)
);
--> statement-breakpoint
CREATE TABLE "client_mutation" (
	"id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "client_mutation_company_id_id_pk" PRIMARY KEY("company_id","id")
);
--> statement-breakpoint
CREATE TABLE "company" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "company_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "criterion" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"station_id" uuid NOT NULL,
	"group" "criterion_group" NOT NULL,
	"position" integer NOT NULL,
	"name" text NOT NULL,
	"sentence" text NOT NULL,
	CONSTRAINT "criterion_station_id_group_position_unique" UNIQUE("station_id","group","position"),
	CONSTRAINT "criterion_position" CHECK ("criterion"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "dataset" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"station_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"name" text NOT NULL,
	"day" date NOT NULL,
	"labeled" boolean DEFAULT false NOT NULL,
	"is_example" boolean DEFAULT false NOT NULL,
	CONSTRAINT "dataset_station_id_position_unique" UNIQUE("station_id","position"),
	CONSTRAINT "dataset_position" CHECK ("dataset"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "dataset_episode" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dataset_id" uuid NOT NULL,
	"index" integer NOT NULL,
	"frames" integer NOT NULL,
	"train_selected" boolean DEFAULT false NOT NULL,
	CONSTRAINT "dataset_episode_dataset_id_index_unique" UNIQUE("dataset_id","index"),
	CONSTRAINT "dataset_episode_index" CHECK ("dataset_episode"."index" >= 0),
	CONSTRAINT "dataset_episode_frames" CHECK ("dataset_episode"."frames" > 0)
);
--> statement-breakpoint
CREATE TABLE "drive_segment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"run_frames" integer NOT NULL,
	"position" integer NOT NULL,
	"kind" "segment_kind" NOT NULL,
	"start_frame" integer NOT NULL,
	"end_frame" integer NOT NULL,
	CONSTRAINT "drive_segment_run_id_position_unique" UNIQUE("run_id","position"),
	CONSTRAINT "drive_segment_position" CHECK ("drive_segment"."position" >= 0),
	CONSTRAINT "drive_segment_order" CHECK ("drive_segment"."start_frame" >= 0 and "drive_segment"."end_frame" > "drive_segment"."start_frame"),
	CONSTRAINT "drive_segment_within_run" CHECK ("drive_segment"."end_frame" <= "drive_segment"."run_frames")
);
--> statement-breakpoint
CREATE TABLE "edit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"edit_id" uuid NOT NULL,
	"seq" integer GENERATED ALWAYS AS IDENTITY (sequence name "edit_log_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"edit" jsonb NOT NULL,
	"inverse" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"undone_at" timestamp with time zone,
	"undo_id" uuid,
	CONSTRAINT "edit_log_edit_id_unique" UNIQUE("edit_id"),
	CONSTRAINT "edit_log_undo_id_unique" UNIQUE("undo_id"),
	CONSTRAINT "edit_log_undo" CHECK (("edit_log"."undone_at" is null) = ("edit_log"."undo_id" is null))
);
--> statement-breakpoint
CREATE TABLE "failure" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"run_frames" integer NOT NULL,
	"frame" integer NOT NULL,
	"reason_id" uuid,
	"source" "label_source" NOT NULL,
	CONSTRAINT "failure_within_run" CHECK ("failure"."frame" >= 0 and "failure"."frame" < "failure"."run_frames")
);
--> statement-breakpoint
CREATE TABLE "failure_reason" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "failure_reason_company_id_position_unique" UNIQUE("company_id","position"),
	CONSTRAINT "failure_reason_company_id_name_unique" UNIQUE("company_id","name"),
	CONSTRAINT "failure_reason_name" CHECK ("failure_reason"."name" <> '')
);
--> statement-breakpoint
CREATE TABLE "hardware" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"station_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"title" text NOT NULL,
	"model" text NOT NULL,
	"img" text NOT NULL,
	"is_arm" boolean NOT NULL,
	"drive_detail" text NOT NULL,
	"log_detail" text NOT NULL,
	CONSTRAINT "hardware_station_id_position_unique" UNIQUE("station_id","position"),
	CONSTRAINT "hardware_position" CHECK ("hardware"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "model" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"family" "model_family",
	"is_base" boolean DEFAULT false NOT NULL,
	"is_current" boolean DEFAULT false NOT NULL,
	"train_order" integer,
	"run_order" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_company_id_name_unique" UNIQUE("company_id","name"),
	CONSTRAINT "model_company_id_train_order_unique" UNIQUE("company_id","train_order"),
	CONSTRAINT "model_company_id_run_order_unique" UNIQUE("company_id","run_order"),
	CONSTRAINT "model_name" CHECK ("model"."name" <> ''),
	CONSTRAINT "model_train_needs_family" CHECK ("model"."train_order" is null or "model"."family" is not null)
);
--> statement-breakpoint
CREATE TABLE "pack" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"station_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"model_id" uuid NOT NULL,
	"planner" text,
	"planner_version" text,
	"day" date,
	"is_example" boolean DEFAULT false NOT NULL,
	"pending" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pack_station_id_position_unique" UNIQUE("station_id","position"),
	CONSTRAINT "pack_batch" UNIQUE NULLS NOT DISTINCT("station_id","model_id","planner","planner_version","day","is_example"),
	CONSTRAINT "pack_position" CHECK ("pack"."position" >= 0),
	CONSTRAINT "pack_planner" CHECK ("pack"."planner" <> ''),
	CONSTRAINT "pack_planner_version_needs_planner" CHECK ("pack"."planner_version" is null or "pack"."planner" is not null),
	CONSTRAINT "pack_pending_has_no_day" CHECK (not "pack"."pending" or "pack"."day" is null)
);
--> statement-breakpoint
CREATE TABLE "planner_llm" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"station_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"name" text NOT NULL,
	"cost" text NOT NULL,
	"connected" boolean DEFAULT false NOT NULL,
	"key_hash" text,
	CONSTRAINT "planner_llm_station_id_position_unique" UNIQUE("station_id","position"),
	CONSTRAINT "planner_llm_station_id_name_unique" UNIQUE("station_id","name"),
	CONSTRAINT "planner_llm_key_means_connected" CHECK ("planner_llm"."key_hash" is null or "planner_llm"."connected"),
	CONSTRAINT "planner_llm_key_hash" CHECK ("planner_llm"."key_hash" is null or "planner_llm"."key_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pack_id" uuid NOT NULL,
	"index" integer NOT NULL,
	"name" text,
	"outcome" "run_outcome" NOT NULL,
	"frames" integer NOT NULL,
	"started_at" timestamp NOT NULL,
	"task_id" uuid,
	"train_selected" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "run_pack_id_index_unique" UNIQUE("pack_id","index"),
	CONSTRAINT "run_id_frames" UNIQUE("id","frames"),
	CONSTRAINT "run_index" CHECK ("run"."index" >= 0),
	CONSTRAINT "run_frames" CHECK ("run"."frames" > 0),
	CONSTRAINT "run_name" CHECK ("run"."name" <> '')
);
--> statement-breakpoint
CREATE TABLE "station" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"robot" "robot_type" DEFAULT 'so101' NOT NULL,
	"policy_host" "policy_host" DEFAULT 'local' NOT NULL,
	"rules" "rules_source" DEFAULT 'agent' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "station_company_id_name_unique" UNIQUE("company_id","name")
);
--> statement-breakpoint
CREATE TABLE "subtask" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	CONSTRAINT "subtask_task_id_position_unique" UNIQUE("task_id","position"),
	CONSTRAINT "subtask_position" CHECK ("subtask"."position" >= 0),
	CONSTRAINT "subtask_name" CHECK ("subtask"."name" <> '')
);
--> statement-breakpoint
CREATE TABLE "subtask_segment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"run_frames" integer NOT NULL,
	"position" integer NOT NULL,
	"label" text NOT NULL,
	"subtask_id" uuid,
	"start_frame" integer NOT NULL,
	"end_frame" integer NOT NULL,
	"source" "label_source" NOT NULL,
	CONSTRAINT "subtask_segment_run_id_position_unique" UNIQUE("run_id","position"),
	CONSTRAINT "subtask_segment_position" CHECK ("subtask_segment"."position" >= 0),
	CONSTRAINT "subtask_segment_label" CHECK ("subtask_segment"."label" <> ''),
	CONSTRAINT "subtask_segment_order" CHECK ("subtask_segment"."start_frame" >= 0 and "subtask_segment"."end_frame" > "subtask_segment"."start_frame"),
	CONSTRAINT "subtask_segment_within_run" CHECK ("subtask_segment"."end_frame" <= "subtask_segment"."run_frames")
);
--> statement-breakpoint
CREATE TABLE "task" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"station_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"name" text NOT NULL,
	"in_use" boolean DEFAULT false NOT NULL,
	"demo" text DEFAULT '' NOT NULL,
	CONSTRAINT "task_station_id_position_unique" UNIQUE("station_id","position"),
	CONSTRAINT "task_position" CHECK ("task"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "train_job" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"model_id" uuid NOT NULL,
	"base_model_id" uuid NOT NULL,
	"method" "train_method" NOT NULL,
	"state" "train_job_state" DEFAULT 'queued' NOT NULL,
	"steps" integer DEFAULT 10000 NOT NULL,
	"recipe" text NOT NULL,
	"data" text NOT NULL,
	"prompts" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "train_job_model_id_unique" UNIQUE("model_id"),
	CONSTRAINT "train_job_steps" CHECK ("train_job"."steps" > 0),
	CONSTRAINT "train_job_not_its_own_base" CHECK ("train_job"."model_id" <> "train_job"."base_model_id")
);
--> statement-breakpoint
CREATE TABLE "train_job_source" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"kind" "data_kind" NOT NULL,
	"episode_id" uuid,
	"run_id" uuid,
	CONSTRAINT "train_job_source_job_id_episode_id_unique" UNIQUE("job_id","episode_id"),
	CONSTRAINT "train_job_source_job_id_run_id_unique" UNIQUE("job_id","run_id"),
	CONSTRAINT "train_job_source_one_target" CHECK (("train_job_source"."kind" = 'teleop' and "train_job_source"."episode_id" is not null and "train_job_source"."run_id" is null) or ("train_job_source"."kind" = 'rec' and "train_job_source"."run_id" is not null and "train_job_source"."episode_id" is null))
);
--> statement-breakpoint
ALTER TABLE "api_key" ADD CONSTRAINT "api_key_company_id_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."company"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_mutation" ADD CONSTRAINT "client_mutation_company_id_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."company"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "criterion" ADD CONSTRAINT "criterion_station_id_station_id_fk" FOREIGN KEY ("station_id") REFERENCES "public"."station"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset" ADD CONSTRAINT "dataset_station_id_station_id_fk" FOREIGN KEY ("station_id") REFERENCES "public"."station"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_episode" ADD CONSTRAINT "dataset_episode_dataset_id_dataset_id_fk" FOREIGN KEY ("dataset_id") REFERENCES "public"."dataset"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drive_segment" ADD CONSTRAINT "drive_segment_run_id_run_frames_run_id_frames_fk" FOREIGN KEY ("run_id","run_frames") REFERENCES "public"."run"("id","frames") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "edit_log" ADD CONSTRAINT "edit_log_run_id_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "failure" ADD CONSTRAINT "failure_reason_id_failure_reason_id_fk" FOREIGN KEY ("reason_id") REFERENCES "public"."failure_reason"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "failure" ADD CONSTRAINT "failure_run_id_run_frames_run_id_frames_fk" FOREIGN KEY ("run_id","run_frames") REFERENCES "public"."run"("id","frames") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "failure_reason" ADD CONSTRAINT "failure_reason_company_id_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."company"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hardware" ADD CONSTRAINT "hardware_station_id_station_id_fk" FOREIGN KEY ("station_id") REFERENCES "public"."station"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model" ADD CONSTRAINT "model_company_id_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."company"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pack" ADD CONSTRAINT "pack_station_id_station_id_fk" FOREIGN KEY ("station_id") REFERENCES "public"."station"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pack" ADD CONSTRAINT "pack_model_id_model_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."model"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planner_llm" ADD CONSTRAINT "planner_llm_station_id_station_id_fk" FOREIGN KEY ("station_id") REFERENCES "public"."station"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_pack_id_pack_id_fk" FOREIGN KEY ("pack_id") REFERENCES "public"."pack"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "station" ADD CONSTRAINT "station_company_id_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."company"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subtask" ADD CONSTRAINT "subtask_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subtask_segment" ADD CONSTRAINT "subtask_segment_subtask_id_subtask_id_fk" FOREIGN KEY ("subtask_id") REFERENCES "public"."subtask"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subtask_segment" ADD CONSTRAINT "subtask_segment_run_id_run_frames_run_id_frames_fk" FOREIGN KEY ("run_id","run_frames") REFERENCES "public"."run"("id","frames") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_station_id_station_id_fk" FOREIGN KEY ("station_id") REFERENCES "public"."station"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "train_job" ADD CONSTRAINT "train_job_company_id_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."company"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "train_job" ADD CONSTRAINT "train_job_model_id_model_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."model"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "train_job" ADD CONSTRAINT "train_job_base_model_id_model_id_fk" FOREIGN KEY ("base_model_id") REFERENCES "public"."model"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "train_job_source" ADD CONSTRAINT "train_job_source_job_id_train_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."train_job"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "train_job_source" ADD CONSTRAINT "train_job_source_episode_id_dataset_episode_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."dataset_episode"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "train_job_source" ADD CONSTRAINT "train_job_source_run_id_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."run"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "api_key_one_active" ON "api_key" USING btree ("company_id") WHERE "api_key"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "edit_log_run_id_seq_index" ON "edit_log" USING btree ("run_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "model_one_current" ON "model" USING btree ("company_id") WHERE "model"."is_current";--> statement-breakpoint
CREATE INDEX "pack_model_id_index" ON "pack" USING btree ("model_id");--> statement-breakpoint
CREATE INDEX "subtask_segment_subtask_id_index" ON "subtask_segment" USING btree ("subtask_id");--> statement-breakpoint
CREATE UNIQUE INDEX "task_one_in_use" ON "task" USING btree ("station_id") WHERE "task"."in_use";
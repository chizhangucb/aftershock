-- Drizzle wrote the statements; their form is by hand. A migrator that goes over HTTP (drizzle's neon-http one) commits
-- after each statement and records the file only after the last, so a file that stopped halfway runs again from the top.
-- Every statement ends the same the second time: a type made in a block that passes over "already exists", IF NOT EXISTS
-- on tables, columns and indexes, and each constraint dropped and added in one ALTER.
DO $$ BEGIN
  CREATE TYPE "public"."ab_arm" AS ENUM('A', 'B');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ab_run" (
	"session_id" uuid NOT NULL,
	"pair" integer NOT NULL,
	"position" integer NOT NULL,
	"arm" "ab_arm" NOT NULL,
	"run_id" uuid,
	"photo_jpeg" text,
	CONSTRAINT "ab_run_session_id_pair_position_pk" PRIMARY KEY("session_id","pair","position"),
	CONSTRAINT "ab_run_run_id_unique" UNIQUE("run_id"),
	CONSTRAINT "ab_run_one_arm_per_pair" UNIQUE("session_id","pair","arm"),
	CONSTRAINT "ab_run_pair" CHECK ("ab_run"."pair" >= 0),
	CONSTRAINT "ab_run_position" CHECK ("ab_run"."position" in (0, 1)),
	CONSTRAINT "ab_run_photo_size" CHECK (length("ab_run"."photo_jpeg") <= 400000)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ab_session" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"station_id" uuid NOT NULL,
	"model_a_id" uuid NOT NULL,
	"planner_a" text,
	"model_b_id" uuid NOT NULL,
	"planner_b" text,
	"pairs" integer NOT NULL,
	"seed" bigint NOT NULL,
	"evaluator" text NOT NULL,
	"lighting_note" text DEFAULT '' NOT NULL,
	"criteria_version" text NOT NULL,
	"criteria" jsonb NOT NULL,
	"day" date NOT NULL,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ab_session_pairs" CHECK ("ab_session"."pairs" between 1 and 200),
	CONSTRAINT "ab_session_seed" CHECK ("ab_session"."seed" between 0 and 4294967295),
	CONSTRAINT "ab_session_evaluator" CHECK ("ab_session"."evaluator" <> ''),
	CONSTRAINT "ab_session_planners" CHECK ("ab_session"."planner_a" <> '' and "ab_session"."planner_b" <> ''),
	CONSTRAINT "ab_session_two_arms" CHECK ("ab_session"."model_a_id" <> "ab_session"."model_b_id" or "ab_session"."planner_a" is distinct from "ab_session"."planner_b")
);
--> statement-breakpoint
ALTER TABLE "pack" ADD COLUMN IF NOT EXISTS "same_setup" boolean;--> statement-breakpoint
ALTER TABLE "ab_run" DROP CONSTRAINT IF EXISTS "ab_run_session_id_ab_session_id_fk", ADD CONSTRAINT "ab_run_session_id_ab_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."ab_session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ab_run" DROP CONSTRAINT IF EXISTS "ab_run_run_id_run_id_fk", ADD CONSTRAINT "ab_run_run_id_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."run"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ab_session" DROP CONSTRAINT IF EXISTS "ab_session_station_id_station_id_fk", ADD CONSTRAINT "ab_session_station_id_station_id_fk" FOREIGN KEY ("station_id") REFERENCES "public"."station"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ab_session" DROP CONSTRAINT IF EXISTS "ab_session_model_a_id_model_id_fk", ADD CONSTRAINT "ab_session_model_a_id_model_id_fk" FOREIGN KEY ("model_a_id") REFERENCES "public"."model"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ab_session" DROP CONSTRAINT IF EXISTS "ab_session_model_b_id_model_id_fk", ADD CONSTRAINT "ab_session_model_b_id_model_id_fk" FOREIGN KEY ("model_b_id") REFERENCES "public"."model"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ab_session_station_id_created_at_index" ON "ab_session" USING btree ("station_id","created_at");
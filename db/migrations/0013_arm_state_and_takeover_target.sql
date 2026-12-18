-- Additive, and each statement can run again on its own: the previews of every open pull request share one database, and code
-- from before this migration never names these columns, so its stations stay idle and are never the Take over target.
DO $$ BEGIN
  CREATE TYPE "public"."arm_state" AS ENUM('idle', 'policy_running', 'needs_help', 'human_driving');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "station" ADD COLUMN IF NOT EXISTS "arm_state" "arm_state" DEFAULT 'idle' NOT NULL;--> statement-breakpoint
ALTER TABLE "station" ADD COLUMN IF NOT EXISTS "arm_state_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "station" ADD COLUMN IF NOT EXISTS "takeover_target" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "station_one_takeover_target" ON "station" USING btree ("company_id") WHERE "station"."takeover_target";

-- Additive, and each statement can run again on its own: a new enum and two columns that code from before this migration never
-- names, so the episodes it opens say nothing about who drives and their stations read "run in progress" as before.
DO $$ BEGIN
  CREATE TYPE "public"."episode_driver" AS ENUM('policy', 'human');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "episode" ADD COLUMN IF NOT EXISTS "driver" "episode_driver";--> statement-breakpoint
ALTER TABLE "episode" ADD COLUMN IF NOT EXISTS "driver_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "episode" DROP CONSTRAINT IF EXISTS "episode_driver_said", ADD CONSTRAINT "episode_driver_said" CHECK (("episode"."driver" is null) = ("episode"."driver_at" is null));

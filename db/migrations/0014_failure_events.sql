-- Additive, and each statement can run again on its own: a new enum and a new table that code from before this migration
-- never reads or writes. Its Review edits, undo and redo leave the rows here as they are.
DO $$ BEGIN
  CREATE TYPE "public"."failure_event_kind" AS ENUM('drop', 'wrong_grasp', 'collision');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "failure_event" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"run_frames" integer NOT NULL,
	"frame" integer NOT NULL,
	"kind" "failure_event_kind" NOT NULL,
	CONSTRAINT "failure_event_within_run" CHECK ("failure_event"."frame" >= 0 and "failure_event"."frame" < greatest("failure_event"."run_frames", 1))
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "failure_event" ADD CONSTRAINT "failure_event_run_id_run_frames_run_id_frames_fk" FOREIGN KEY ("run_id","run_frames") REFERENCES "public"."run"("id","frames") ON DELETE cascade ON UPDATE cascade;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "failure_event_run_id_frame_index" ON "failure_event" USING btree ("run_id","frame");

-- Drizzle's schema builder has no exclusion constraints, so these two live in SQL only.
-- Segments of one run never overlap. Deferred, so one transaction may move a shared boundary row by row.
CREATE EXTENSION IF NOT EXISTS btree_gist;--> statement-breakpoint
ALTER TABLE "drive_segment" ADD CONSTRAINT "drive_segment_no_overlap"
  EXCLUDE USING gist ("run_id" WITH =, int4range("start_frame", "end_frame") WITH &&) DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "subtask_segment" ADD CONSTRAINT "subtask_segment_no_overlap"
  EXCLUDE USING gist ("run_id" WITH =, int4range("start_frame", "end_frame") WITH &&) DEFERRABLE INITIALLY DEFERRED;

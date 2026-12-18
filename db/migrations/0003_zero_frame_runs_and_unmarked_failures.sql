ALTER TABLE "failure" DROP CONSTRAINT "failure_within_run";--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_frames";--> statement-breakpoint
ALTER TABLE "subtask_segment" DROP CONSTRAINT "subtask_segment_order";--> statement-breakpoint
ALTER TABLE "failure" ALTER COLUMN "frame" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "failure" ADD CONSTRAINT "failure_within_run" CHECK ("failure"."frame" >= 0 and "failure"."frame" < greatest("failure"."run_frames", 1));--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_frames" CHECK ("run"."frames" >= 0);--> statement-breakpoint
ALTER TABLE "subtask_segment" ADD CONSTRAINT "subtask_segment_order" CHECK ("subtask_segment"."start_frame" >= 0 and "subtask_segment"."end_frame" >= "subtask_segment"."start_frame");
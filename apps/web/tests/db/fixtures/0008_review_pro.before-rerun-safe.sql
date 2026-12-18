CREATE TABLE "label_proposal" (
	"run_id" uuid NOT NULL,
	"detector" text NOT NULL,
	"proposal" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "label_proposal_run_id_detector_pk" PRIMARY KEY("run_id","detector"),
	CONSTRAINT "label_proposal_detector" CHECK ("label_proposal"."detector" <> '')
);
--> statement-breakpoint
CREATE TABLE "outcome_override" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"from_outcome" "run_outcome" NOT NULL,
	"to_outcome" "run_outcome" NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"by" text DEFAULT 'gate-user' NOT NULL,
	CONSTRAINT "outcome_override_changes" CHECK ("outcome_override"."from_outcome" <> "outcome_override"."to_outcome"),
	CONSTRAINT "outcome_override_by" CHECK ("outcome_override"."by" <> '')
);
--> statement-breakpoint
ALTER TABLE "edit_log" ADD COLUMN "forward" jsonb;--> statement-breakpoint
ALTER TABLE "edit_log" ADD COLUMN "discarded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "failure" ADD COLUMN "confirmed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "outcome_source" "label_source" DEFAULT 'auto' NOT NULL;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "outcome_confirmed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "quality" integer;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "excluded" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "station" ADD COLUMN "train_include_recovery" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "subtask_segment" ADD COLUMN "confirmed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "label_proposal" ADD CONSTRAINT "label_proposal_run_id_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outcome_override" ADD CONSTRAINT "outcome_override_run_id_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "outcome_override_run_id_at_index" ON "outcome_override" USING btree ("run_id","at");--> statement-breakpoint
-- Backfill, written by hand. A label a person already touched is confirmed.
UPDATE "subtask_segment" SET "confirmed" = true WHERE "source" = 'human';--> statement-breakpoint
UPDATE "failure" SET "confirmed" = true WHERE "source" = 'human';--> statement-breakpoint
-- The seed writes the account and its runs in one transaction, so a seeded run carries its company's timestamp.
-- The real session of the seed counts as labelled by hand; the example packs stay proposals.
UPDATE "run" r SET "outcome_confirmed" = true
  FROM "pack" p JOIN "station" s ON s."id" = p."station_id" JOIN "company" c ON c."id" = s."company_id"
  WHERE p."id" = r."pack_id" AND NOT p."is_example" AND r."created_at" = c."created_at";--> statement-breakpoint
UPDATE "subtask_segment" x SET "confirmed" = true
  FROM "run" r JOIN "pack" p ON p."id" = r."pack_id" JOIN "station" s ON s."id" = p."station_id" JOIN "company" c ON c."id" = s."company_id"
  WHERE r."id" = x."run_id" AND NOT p."is_example" AND r."created_at" = c."created_at";--> statement-breakpoint
UPDATE "failure" x SET "confirmed" = true
  FROM "run" r JOIN "pack" p ON p."id" = r."pack_id" JOIN "station" s ON s."id" = p."station_id" JOIN "company" c ON c."id" = s."company_id"
  WHERE r."id" = x."run_id" AND NOT p."is_example" AND r."created_at" = c."created_at";--> statement-breakpoint
-- An outcome a person pressed: on the Run screen (a run with no episode that the seed did not write), or in Review.
UPDATE "run" r SET "outcome_source" = 'human', "outcome_confirmed" = true
  FROM "pack" p JOIN "station" s ON s."id" = p."station_id" JOIN "company" c ON c."id" = s."company_id"
  WHERE p."id" = r."pack_id" AND (
    (r."created_at" <> c."created_at" AND NOT EXISTS (SELECT 1 FROM "episode" e WHERE e."run_id" = r."id"))
    OR EXISTS (SELECT 1 FROM "edit_log" l WHERE l."run_id" = r."id" AND l."undone_at" IS NULL AND l."edit"->>'type' = 'set_outcome')
  );--> statement-breakpoint
-- The rules detector's proposal of a run nobody edited is the labels it still has.
-- An unlabeled segment (label '') is no proposal: such a run gets an empty list, which nothing is compared with.
INSERT INTO "label_proposal" ("run_id", "detector", "proposal")
  SELECT r."id", 'rules', jsonb_build_object('boundaries', coalesce((
    SELECT jsonb_agg(jsonb_build_object('label', x."label", 'subtaskId', x."subtask_id", 'start', x."start_frame", 'end', x."end_frame") ORDER BY x."position")
    FROM "subtask_segment" x WHERE x."run_id" = r."id" AND x."label" <> ''), '[]'::jsonb))
  FROM "run" r
  WHERE NOT EXISTS (SELECT 1 FROM "subtask_segment" x WHERE x."run_id" = r."id" AND x."source" = 'human');--> statement-breakpoint
-- For an edited run it is made again from the detector's fixed cuts (22, 42 and 66 percent, rounded as Math.round does) over the run's own task as it is now.
-- A run without a task of the station was one unlabeled segment, so it has no boundaries to propose.
INSERT INTO "label_proposal" ("run_id", "detector", "proposal")
  SELECT r."id", 'rules', jsonb_build_object('boundaries', coalesce((
    SELECT jsonb_agg(jsonb_build_object('label', st."name", 'subtaskId', st."id",
      'start', floor(cut.a * r."frames" + 0.5)::int, 'end', floor(cut.b * r."frames" + 0.5)::int) ORDER BY st."position")
    FROM "subtask" st
    JOIN (VALUES (0, 0::float8, 0.22::float8), (1, 0.22, 0.42), (2, 0.42, 0.66), (3, 0.66, 1)) AS cut(i, a, b) ON cut.i = st."position"
    WHERE st."task_id" = r."task_id"
  ), '[]'::jsonb))
  FROM "run" r
  WHERE EXISTS (SELECT 1 FROM "subtask_segment" x WHERE x."run_id" = r."id" AND x."source" = 'human');--> statement-breakpoint
ALTER TABLE "edit_log" ADD CONSTRAINT "edit_log_discarded_was_undone" CHECK ("edit_log"."discarded_at" is null or "edit_log"."undone_at" is not null);--> statement-breakpoint
ALTER TABLE "failure" ADD CONSTRAINT "failure_human_is_confirmed" CHECK ("failure"."source" = 'auto' or "failure"."confirmed");--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_outcome_human_is_confirmed" CHECK ("run"."outcome_source" = 'auto' or "run"."outcome_confirmed");--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_quality" CHECK ("run"."quality" between 1 and 5);--> statement-breakpoint
ALTER TABLE "subtask_segment" ADD CONSTRAINT "subtask_segment_human_is_confirmed" CHECK ("subtask_segment"."source" = 'auto' or "subtask_segment"."confirmed");--> statement-breakpoint
-- B16. Each rescue stored as one correction is split at the first subtask boundary inside it: recovery before, correction after.
-- One statement on purpose. A migrator that commits after every statement (drizzle's neon-http one) leaves nothing for a
-- later statement to find, so no temporary table and no half-moved rows.
-- Positions are unique per run and checked row by row, so the rows of a run with a split are taken out and written back
-- under their own ids, numbered by start frame, instead of being renumbered in place.
-- Running it again changes nothing: a correction that was split follows its recovery and is not picked.
WITH "split" AS (
  SELECT s."id", s."run_id", s."at" FROM (
    SELECT d."id", d."run_id", (
      SELECT min(x."start_frame") FROM "subtask_segment" x
      WHERE x."run_id" = d."run_id" AND x."start_frame" > d."start_frame" AND x."start_frame" < d."end_frame"
    ) AS "at"
    FROM "drive_segment" d
    WHERE d."kind" = 'correction'
      AND NOT EXISTS (SELECT 1 FROM "drive_segment" b WHERE b."run_id" = d."run_id" AND b."end_frame" = d."start_frame" AND b."kind" <> 'policy')
  ) s
  WHERE s."at" IS NOT NULL
), "old" AS (
  DELETE FROM "drive_segment" WHERE "run_id" IN (SELECT "run_id" FROM "split") RETURNING *
), "new" AS (
  SELECT o."id", o."run_id", o."run_frames", o."kind", coalesce(s."at", o."start_frame") AS "start_frame", o."end_frame"
    FROM "old" o LEFT JOIN "split" s ON s."id" = o."id"
  UNION ALL
  SELECT gen_random_uuid(), o."run_id", o."run_frames", 'recovery', o."start_frame", s."at"
    FROM "old" o JOIN "split" s ON s."id" = o."id"
)
INSERT INTO "drive_segment" ("id", "run_id", "run_frames", "position", "kind", "start_frame", "end_frame")
  SELECT "id", "run_id", "run_frames", (row_number() OVER (PARTITION BY "run_id" ORDER BY "start_frame") - 1)::int, "kind", "start_frame", "end_frame"
  FROM "new";--> statement-breakpoint
-- Checks the deferred constraints now when the migrator runs the file in a transaction, so a later statement of that
-- transaction can alter these tables. It does nothing when each statement is its own transaction.
SET CONSTRAINTS ALL IMMEDIATE;

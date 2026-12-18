-- Written by hand. Previews of every open pull request share one database, and the code before migration 0008 writes a
-- label with source 'human' without the "confirmed" column, which the two "human is confirmed" checks then refuse.
-- A label a person wrote is confirmed by definition, so the database sets it; code that already sends true is unaffected.
CREATE OR REPLACE FUNCTION "human_label_is_confirmed"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."source" = 'human' THEN
    NEW."confirmed" := true;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "failure_human_label_is_confirmed" ON "failure";--> statement-breakpoint
CREATE TRIGGER "failure_human_label_is_confirmed" BEFORE INSERT OR UPDATE ON "failure" FOR EACH ROW EXECUTE FUNCTION "human_label_is_confirmed"();--> statement-breakpoint
DROP TRIGGER IF EXISTS "subtask_segment_human_label_is_confirmed" ON "subtask_segment";--> statement-breakpoint
CREATE TRIGGER "subtask_segment_human_label_is_confirmed" BEFORE INSERT OR UPDATE ON "subtask_segment" FOR EACH ROW EXECUTE FUNCTION "human_label_is_confirmed"();

-- The first pass used to mark a failure on every run a human took over, also on a success with help and on an aborted run.
-- A run that did not fail has no first-pass failure. A marker a reviewer placed (source 'human') is theirs and stays.
DELETE FROM "failure" USING "run" WHERE "run"."id" = "failure"."run_id" AND "run"."outcome" <> 'failed' AND "failure"."source" = 'auto';

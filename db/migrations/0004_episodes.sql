CREATE TYPE "public"."episode_outcome" AS ENUM('success', 'failure', 'aborted');--> statement-breakpoint
CREATE TYPE "public"."episode_source" AS ENUM('logger', 'import');--> statement-breakpoint
CREATE TYPE "public"."episode_status" AS ENUM('open', 'complete');--> statement-breakpoint
CREATE SEQUENCE "public"."episode_arrival_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "episode" (
	"id" uuid PRIMARY KEY NOT NULL,
	"station_id" uuid NOT NULL,
	"task" text NOT NULL,
	"fps" double precision NOT NULL,
	"robot_type" text,
	"cameras" jsonb NOT NULL,
	"features" jsonb NOT NULL,
	"source" "episode_source" NOT NULL,
	"source_ref" text,
	"model" text,
	"planner" text,
	"started_at" timestamp with time zone NOT NULL,
	"started_wall" timestamp NOT NULL,
	"request_hash" text NOT NULL,
	"status" "episode_status" DEFAULT 'open' NOT NULL,
	"manifest" jsonb,
	"outcome" "episode_outcome",
	"check" jsonb,
	"checked_at" timestamp with time zone,
	"run_id" uuid,
	"ended_at" timestamp with time zone,
	"arrival" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "episode_run_id_unique" UNIQUE("run_id"),
	CONSTRAINT "episode_arrival_unique" UNIQUE("arrival"),
	CONSTRAINT "episode_task" CHECK ("episode"."task" <> ''),
	CONSTRAINT "episode_fps" CHECK ("episode"."fps" > 0),
	CONSTRAINT "episode_request_hash" CHECK ("episode"."request_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "episode_checked" CHECK (("episode"."check" is null) = ("episode"."checked_at" is null)),
	CONSTRAINT "episode_complete" CHECK (("episode"."status" = 'complete') = ("episode"."ended_at" is not null and "episode"."arrival" is not null) and ("episode"."status" <> 'complete' or ("episode"."check" is not null and "episode"."outcome" is not null)))
);
--> statement-breakpoint
CREATE TABLE "episode_file" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"episode_id" uuid NOT NULL,
	"name" text NOT NULL,
	"size" bigint NOT NULL,
	"sha256" text NOT NULL,
	"content_type" text NOT NULL,
	"storage_key" text NOT NULL,
	"stored_at" timestamp with time zone,
	CONSTRAINT "episode_file_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "episode_file_episode_id_name_unique" UNIQUE("episode_id","name"),
	CONSTRAINT "episode_file_size" CHECK ("episode_file"."size" > 0),
	CONSTRAINT "episode_file_sha256" CHECK ("episode_file"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "hardware" ADD COLUMN "camera" text;--> statement-breakpoint
ALTER TABLE "episode" ADD CONSTRAINT "episode_station_id_station_id_fk" FOREIGN KEY ("station_id") REFERENCES "public"."station"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "episode" ADD CONSTRAINT "episode_run_id_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."run"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "episode_file" ADD CONSTRAINT "episode_file_episode_id_episode_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episode"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "episode_station_id_checked_at_index" ON "episode" USING btree ("station_id","checked_at");--> statement-breakpoint
-- Hand-written: a station seeded before this migration gets its camera names from the card titles ("Top camera" is "top").
UPDATE "hardware" SET "camera" = lower(split_part("title", ' ', 1)) WHERE NOT "is_arm" AND "camera" IS NULL;

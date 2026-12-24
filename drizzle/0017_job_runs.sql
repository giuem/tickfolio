CREATE TYPE "public"."job_kind" AS ENUM('sync', 'backfill', 'prices', 'rates', 'recompute');--> statement-breakpoint
CREATE TYPE "public"."job_outcome" AS ENUM('success', 'partial', 'failure', 'interrupted');--> statement-breakpoint
CREATE TABLE "job_runs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "job_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"kind" "job_kind" NOT NULL,
	"account_id" bigint,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"outcome" "job_outcome",
	"done" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"error" text,
	CONSTRAINT "job_runs_has_outcome" CHECK (("job_runs"."finished_at" is null) = ("job_runs"."outcome" is null))
);
--> statement-breakpoint
ALTER TABLE "backfills" ADD COLUMN "blocked_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "instruments" ADD COLUMN "price_error" text;--> statement-breakpoint
ALTER TABLE "instruments" ADD COLUMN "price_failed_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "job_runs" ADD CONSTRAINT "job_runs_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_runs_kind" ON "job_runs" USING btree ("kind","id");
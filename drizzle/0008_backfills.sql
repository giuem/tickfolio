CREATE TABLE "backfills" (
	"account_id" bigint PRIMARY KEY NOT NULL,
	"since" date NOT NULL,
	"retry_at" timestamp with time zone,
	"last_error" text,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "backfills" ADD CONSTRAINT "backfills_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
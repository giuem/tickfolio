CREATE TABLE "oauth_requests" (
	"state_hash" text PRIMARY KEY NOT NULL,
	"provider_id" text NOT NULL,
	"account_id" bigint,
	"name" text,
	"schedule" "sync_schedule" DEFAULT 'default' NOT NULL,
	"redirect_uri" text NOT NULL,
	"pending" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "oauth_requests_has_target" CHECK (("oauth_requests"."account_id" is null) = ("oauth_requests"."name" is not null))
);
--> statement-breakpoint
ALTER TABLE "oauth_requests" ADD CONSTRAINT "oauth_requests_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
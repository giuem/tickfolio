ALTER TABLE "accounts" ADD COLUMN "record_cash_flows" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_requests" ADD COLUMN "record_cash_flows" boolean DEFAULT true NOT NULL;
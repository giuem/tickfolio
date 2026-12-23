ALTER TABLE "cash_flows" DROP CONSTRAINT "cash_flows_platform_has_external_id";--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "reported_total" numeric;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "reported_currency" text;--> statement-breakpoint
ALTER TABLE "cash_flows" ADD COLUMN "occurred_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cash_flows" ADD CONSTRAINT "cash_flows_platform_has_external_id" CHECK (("cash_flows"."source" = 'platform') = ("cash_flows"."external_id" is not null and "cash_flows"."occurred_at" is not null));
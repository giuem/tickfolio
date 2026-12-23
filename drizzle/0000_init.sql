CREATE TYPE "public"."account_status" AS ENUM('active', 'reauth_required', 'disabled');--> statement-breakpoint
CREATE TYPE "public"."cash_flow_category" AS ENUM('transfer', 'income');--> statement-breakpoint
CREATE TYPE "public"."cash_flow_source" AS ENUM('platform', 'inferred', 'initial');--> statement-breakpoint
CREATE TYPE "public"."display_currency" AS ENUM('USD', 'CNY', 'HKD');--> statement-breakpoint
CREATE TYPE "public"."instrument_kind" AS ENUM('stock', 'fund', 'crypto', 'cash', 'option');--> statement-breakpoint
CREATE TYPE "public"."snapshot_source" AS ENUM('sync', 'manual', 'backfill');--> statement-breakpoint
CREATE TYPE "public"."sync_schedule" AS ENUM('default', 'hourly', 'daily', 'manual');--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "accounts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"provider_id" text NOT NULL,
	"name" text NOT NULL,
	"credentials" text,
	"schedule" "sync_schedule" DEFAULT 'default' NOT NULL,
	"status" "account_status" DEFAULT 'active' NOT NULL,
	"last_success_at" timestamp with time zone,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cash_flows" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cash_flows_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"account_id" bigint NOT NULL,
	"date" date NOT NULL,
	"amount" numeric NOT NULL,
	"instrument_id" bigint NOT NULL,
	"source" "cash_flow_source" NOT NULL,
	"category" "cash_flow_category" DEFAULT 'transfer' NOT NULL,
	"external_id" text,
	CONSTRAINT "cash_flows_external_id" UNIQUE("account_id","external_id"),
	CONSTRAINT "cash_flows_platform_has_external_id" CHECK (("cash_flows"."source" = 'platform') = ("cash_flows"."external_id" is not null)),
	CONSTRAINT "cash_flows_only_inferred_is_income" CHECK ("cash_flows"."category" = 'transfer' or "cash_flows"."source" = 'inferred')
);
--> statement-breakpoint
CREATE TABLE "daily_values" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "daily_values_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"account_id" bigint NOT NULL,
	"instrument_id" bigint,
	"date" date NOT NULL,
	"currency" "display_currency" NOT NULL,
	"value" numeric NOT NULL,
	"net_flow" numeric NOT NULL,
	"gain" numeric NOT NULL,
	CONSTRAINT "daily_values_identity" UNIQUE NULLS NOT DISTINCT("account_id","instrument_id","date","currency")
);
--> statement-breakpoint
CREATE TABLE "fx_rates" (
	"date" date NOT NULL,
	"currency" text NOT NULL,
	"per_usd" numeric NOT NULL,
	"source" text NOT NULL,
	CONSTRAINT "fx_rates_date_currency_pk" PRIMARY KEY("date","currency"),
	CONSTRAINT "fx_rates_positive" CHECK ("fx_rates"."per_usd" > 0)
);
--> statement-breakpoint
CREATE TABLE "instruments" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "instruments_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"kind" "instrument_kind" NOT NULL,
	"symbol" text NOT NULL,
	"name" text NOT NULL,
	"market" text DEFAULT '' NOT NULL,
	"contract_address" text,
	"currency" text NOT NULL,
	CONSTRAINT "instruments_identity" UNIQUE NULLS NOT DISTINCT("kind","market","symbol","contract_address")
);
--> statement-breakpoint
CREATE TABLE "positions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "positions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"snapshot_id" bigint NOT NULL,
	"instrument_id" bigint NOT NULL,
	"quantity" numeric,
	"amount" numeric,
	"amount_currency" text,
	"group_key" text,
	"group_name" text,
	CONSTRAINT "positions_identity" UNIQUE NULLS NOT DISTINCT("snapshot_id","instrument_id","group_key"),
	CONSTRAINT "positions_has_value" CHECK ("positions"."quantity" is not null or "positions"."amount" is not null),
	CONSTRAINT "positions_amount_has_currency" CHECK (("positions"."amount" is null) = ("positions"."amount_currency" is null))
);
--> statement-breakpoint
CREATE TABLE "prices" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "prices_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"instrument_id" bigint NOT NULL,
	"date" date NOT NULL,
	"price" numeric NOT NULL,
	"currency" text NOT NULL,
	"source" text NOT NULL,
	"is_latest" boolean DEFAULT false NOT NULL,
	"as_of" timestamp with time zone NOT NULL,
	CONSTRAINT "prices_not_negative" CHECK ("prices"."price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "snapshots" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "snapshots_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"account_id" bigint NOT NULL,
	"taken_at" timestamp with time zone NOT NULL,
	"source" "snapshot_source" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cash_flows" ADD CONSTRAINT "cash_flows_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_flows" ADD CONSTRAINT "cash_flows_instrument_id_instruments_id_fk" FOREIGN KEY ("instrument_id") REFERENCES "public"."instruments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_values" ADD CONSTRAINT "daily_values_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_values" ADD CONSTRAINT "daily_values_instrument_id_instruments_id_fk" FOREIGN KEY ("instrument_id") REFERENCES "public"."instruments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "positions" ADD CONSTRAINT "positions_snapshot_id_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "positions" ADD CONSTRAINT "positions_instrument_id_instruments_id_fk" FOREIGN KEY ("instrument_id") REFERENCES "public"."instruments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prices" ADD CONSTRAINT "prices_instrument_id_instruments_id_fk" FOREIGN KEY ("instrument_id") REFERENCES "public"."instruments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "snapshots" ADD CONSTRAINT "snapshots_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cash_flows_derived" ON "cash_flows" USING btree ("account_id","date") WHERE "cash_flows"."source" <> 'platform';--> statement-breakpoint
CREATE INDEX "cash_flows_account_date" ON "cash_flows" USING btree ("account_id","date");--> statement-breakpoint
CREATE INDEX "daily_values_currency_date" ON "daily_values" USING btree ("currency","date");--> statement-breakpoint
CREATE INDEX "positions_instrument" ON "positions" USING btree ("instrument_id");--> statement-breakpoint
CREATE UNIQUE INDEX "prices_close" ON "prices" USING btree ("instrument_id","date") WHERE not "prices"."is_latest";--> statement-breakpoint
CREATE UNIQUE INDEX "prices_latest" ON "prices" USING btree ("instrument_id") WHERE "prices"."is_latest";--> statement-breakpoint
CREATE INDEX "snapshots_account_taken_at" ON "snapshots" USING btree ("account_id","taken_at","id");
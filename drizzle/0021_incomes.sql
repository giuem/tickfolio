CREATE TYPE "public"."income_kind" AS ENUM('dividend', 'tax', 'interest', 'fee');--> statement-breakpoint
CREATE TABLE "incomes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "incomes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"account_id" bigint NOT NULL,
	"date" date NOT NULL,
	"kind" "income_kind" NOT NULL,
	"amount" numeric NOT NULL,
	"currency" text NOT NULL,
	"instrument_id" bigint,
	"external_id" text NOT NULL,
	CONSTRAINT "incomes_external_id" UNIQUE("account_id","external_id")
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "incomes_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "incomes" ADD CONSTRAINT "incomes_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incomes" ADD CONSTRAINT "incomes_instrument_id_instruments_id_fk" FOREIGN KEY ("instrument_id") REFERENCES "public"."instruments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "incomes_date" ON "incomes" USING btree ("date");
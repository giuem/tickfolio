ALTER TYPE "public"."cash_flow_category" ADD VALUE 'existing';--> statement-breakpoint
CREATE TABLE "account_tags" (
	"account_id" bigint NOT NULL,
	"tag_id" bigint NOT NULL,
	CONSTRAINT "account_tags_account_id_tag_id_pk" PRIMARY KEY("account_id","tag_id")
);
--> statement-breakpoint
CREATE TABLE "contributions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "contributions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"date" date NOT NULL,
	"amount" numeric NOT NULL,
	"currency" text NOT NULL,
	"account_id" bigint,
	"tag_id" bigint,
	"covers_past" boolean DEFAULT true NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contributions_has_one_target" CHECK (("contributions"."account_id" is null) <> ("contributions"."tag_id" is null))
);
--> statement-breakpoint
CREATE TABLE "tags" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "tags_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	CONSTRAINT "tags_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "cash_flows" DROP CONSTRAINT "cash_flows_only_inferred_is_income";--> statement-breakpoint
ALTER TABLE "cash_flows" ADD COLUMN "corrected" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_values" ADD COLUMN "existing" numeric DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "account_tags" ADD CONSTRAINT "account_tags_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_tags" ADD CONSTRAINT "account_tags_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contributions" ADD CONSTRAINT "contributions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contributions" ADD CONSTRAINT "contributions_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_tags_tag" ON "account_tags" USING btree ("tag_id");--> statement-breakpoint
CREATE INDEX "contributions_account" ON "contributions" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "contributions_tag" ON "contributions" USING btree ("tag_id");--> statement-breakpoint
-- 以前改记为收益的，都是用户更正过的。
UPDATE "cash_flows" SET "corrected" = true WHERE "category" = 'income';--> statement-breakpoint
-- 接入时的持仓不再算投入，所有账户从头重算。
UPDATE "accounts" SET "computed_through" = '1969-12-31' WHERE "computed_through" IS NOT NULL;

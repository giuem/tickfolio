ALTER TABLE "daily_values" DROP CONSTRAINT "daily_values_identity";--> statement-breakpoint
ALTER TABLE "positions" DROP CONSTRAINT "positions_identity";--> statement-breakpoint
ALTER TABLE "daily_values" ADD COLUMN "group_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX "positions_identity" ON "positions" USING btree ("snapshot_id","instrument_id",coalesce("group_key", ''),coalesce("quantity" < 0, false));--> statement-breakpoint
ALTER TABLE "daily_values" ADD CONSTRAINT "daily_values_identity" UNIQUE NULLS NOT DISTINCT("account_id","instrument_id","group_key","date","currency");--> statement-breakpoint
-- DeFi 仓位里的资产改为分别计算，持有过的账户从头重算。
UPDATE "accounts" SET "computed_through" = '1969-12-31' WHERE "computed_through" IS NOT NULL AND "id" IN (
	SELECT "snapshots"."account_id" FROM "snapshots"
	INNER JOIN "positions" ON "positions"."snapshot_id" = "snapshots"."id"
	WHERE "positions"."group_key" IS NOT NULL
);

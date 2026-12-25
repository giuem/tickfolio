DROP INDEX "daily_values_currency_date";--> statement-breakpoint
CREATE INDEX "daily_values_currency_account_date" ON "daily_values" USING btree ("currency","account_id","date");--> statement-breakpoint
CREATE INDEX "positions_group" ON "positions" USING btree ("group_key","id") WHERE "positions"."group_key" is not null;
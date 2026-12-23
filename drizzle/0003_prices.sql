CREATE TABLE "splits" (
	"instrument_id" bigint NOT NULL,
	"effective_at" timestamp with time zone NOT NULL,
	"ratio" numeric NOT NULL,
	CONSTRAINT "splits_instrument_id_effective_at_pk" PRIMARY KEY("instrument_id","effective_at"),
	CONSTRAINT "splits_positive" CHECK ("splits"."ratio" > 0)
);
--> statement-breakpoint
ALTER TABLE "instruments" ADD COLUMN "next_price_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "instruments" ADD COLUMN "prices_since" date;--> statement-breakpoint
ALTER TABLE "splits" ADD CONSTRAINT "splits_instrument_id_instruments_id_fk" FOREIGN KEY ("instrument_id") REFERENCES "public"."instruments"("id") ON DELETE cascade ON UPDATE no action;
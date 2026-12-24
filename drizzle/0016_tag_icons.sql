ALTER TABLE "tags" ALTER COLUMN "color" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "tags" ALTER COLUMN "color" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "tags" ADD COLUMN "icon" text;
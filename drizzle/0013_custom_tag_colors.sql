ALTER TABLE "tags" DROP CONSTRAINT "tags_color_in_palette";--> statement-breakpoint
ALTER TABLE "tags" ALTER COLUMN "color" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "tags" ALTER COLUMN "color" SET DEFAULT '1';--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_color_is_valid" CHECK ("tags"."color" ~ '^([1-7]|#[0-9a-f]{6})$');
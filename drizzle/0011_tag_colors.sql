ALTER TABLE "tags" ADD COLUMN "color" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "tags" ADD COLUMN "description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_color_in_palette" CHECK ("tags"."color" between 1 and 7);--> statement-breakpoint
-- 已有的标签依次用不同的颜色。
UPDATE "tags" SET "color" = ("id" - 1) % 7 + 1;

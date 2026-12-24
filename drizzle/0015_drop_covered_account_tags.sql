-- 账户已经有下级标签时，不再单独记录上级。
DELETE FROM "account_tags" AS "covered"
USING "tags" AS "ancestor"
WHERE "ancestor"."id" = "covered"."tag_id"
  AND EXISTS (
    SELECT 1
    FROM "account_tags" AS "kept"
    JOIN "tags" AS "descendant" ON "descendant"."id" = "kept"."tag_id"
    WHERE "kept"."account_id" = "covered"."account_id"
      AND starts_with("descendant"."name", "ancestor"."name" || '/')
  );

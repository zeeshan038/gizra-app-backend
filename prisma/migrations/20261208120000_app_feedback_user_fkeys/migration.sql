-- Link app feedback / review prompts to customers (additive FKs).

DELETE FROM "app_feedback" af
WHERE NOT EXISTS (SELECT 1 FROM "users" u WHERE u."id" = af."user_id");

DELETE FROM "app_review_prompts" arp
WHERE NOT EXISTS (SELECT 1 FROM "users" u WHERE u."id" = arp."user_id");

ALTER TABLE "app_feedback"
  ADD CONSTRAINT "app_feedback_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "app_review_prompts"
  ADD CONSTRAINT "app_review_prompts_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
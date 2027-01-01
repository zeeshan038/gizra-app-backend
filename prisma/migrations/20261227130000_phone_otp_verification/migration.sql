-- Number proven by profile OTP. Left empty for existing users: the old flag was set without OTP.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "phone_verified_number" VARCHAR(64);

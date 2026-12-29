CREATE TYPE "public"."key_approval_mode" AS ENUM('pending_approval', 'blocked');--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "approval_mode" "key_approval_mode" DEFAULT 'pending_approval' NOT NULL;--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "daily_write_limit" integer;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_daily_write_limit_range" CHECK ("api_keys"."daily_write_limit" is null or "api_keys"."daily_write_limit" between 1 and 1000000);
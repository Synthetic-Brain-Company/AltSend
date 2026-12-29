ALTER TYPE "public"."domain_status" ADD VALUE 'removed';--> statement-breakpoint
ALTER TABLE "domains" ADD COLUMN "dkim_tokens" text[];--> statement-breakpoint
ALTER TABLE "domains" ADD COLUMN "checked_at" timestamp with time zone;
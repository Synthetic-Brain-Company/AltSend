CREATE TYPE "public"."suppression_scope" AS ENUM('all', 'marketing');--> statement-breakpoint
ALTER TABLE "suppressions" ADD COLUMN "scope" "suppression_scope" DEFAULT 'all' NOT NULL;
ALTER TYPE "public"."email_event_type" ADD VALUE 'opened';--> statement-breakpoint
ALTER TYPE "public"."email_event_type" ADD VALUE 'clicked';--> statement-breakpoint
ALTER TABLE "email_events" ADD COLUMN "likely_machine" boolean DEFAULT false NOT NULL;
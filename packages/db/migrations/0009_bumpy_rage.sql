ALTER TABLE "messages" ADD COLUMN "sending_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "ses_message_id" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "failure_code" text;
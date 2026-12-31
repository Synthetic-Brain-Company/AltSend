ALTER TABLE "messages" ADD COLUMN "reply_to" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "tags" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_reply_to_lowercase" CHECK ("messages"."reply_to" = lower("messages"."reply_to"));--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_tags_count" CHECK (cardinality("messages"."tags") <= 5);
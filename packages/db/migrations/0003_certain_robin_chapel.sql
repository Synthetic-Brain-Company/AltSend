CREATE TYPE "public"."email_event_type" AS ENUM('delivered', 'hard_bounce', 'soft_bounce', 'complaint');--> statement-breakpoint
CREATE TABLE "email_events" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"message_id" text NOT NULL,
	"type" "email_event_type" NOT NULL,
	"source_event_id" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_events_account_id_source_event_id_key" UNIQUE("account_id","source_event_id")
);
--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_account_id_id_key" UNIQUE("account_id","id");--> statement-breakpoint
ALTER TABLE "email_events" ADD CONSTRAINT "email_events_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_events" ADD CONSTRAINT "email_events_message_fk" FOREIGN KEY ("account_id","message_id") REFERENCES "public"."messages"("account_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_events_account_id_message_id_idx" ON "email_events" USING btree ("account_id","message_id");

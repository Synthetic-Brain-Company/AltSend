CREATE TYPE "public"."pause_reason" AS ENUM('bounce_rate', 'complaint_rate', 'ses_block');--> statement-breakpoint
CREATE TABLE "stream_pauses" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"stream" "stream" NOT NULL,
	"reason" "pause_reason" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lifted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "stream_pauses" ADD CONSTRAINT "stream_pauses_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "stream_pauses_one_active_idx" ON "stream_pauses" USING btree ("account_id","stream") WHERE "stream_pauses"."lifted_at" is null;
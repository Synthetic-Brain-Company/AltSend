CREATE TYPE "public"."approval_kind" AS ENUM('broadcast_send', 'release_hold', 'contact_import', 'delete_data', 'merge_data', 'domain_change');--> statement-breakpoint
CREATE TYPE "public"."approval_status" AS ENUM('pending', 'approved', 'rejected');--> statement-breakpoint
CREATE TABLE "approval_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"kind" "approval_kind" NOT NULL,
	"status" "approval_status" DEFAULT 'pending' NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text NOT NULL,
	"summary" text NOT NULL,
	"requested_by_type" "actor_type" NOT NULL,
	"requested_by_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by_id" text,
	"decision_note" text,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_requests_one_open_idx" ON "approval_requests" USING btree ("account_id","kind","subject_type","subject_id") WHERE "approval_requests"."status" = 'pending' or ("approval_requests"."status" = 'approved' and "approval_requests"."used_at" is null);--> statement-breakpoint
CREATE INDEX "approval_requests_account_id_created_at_idx" ON "approval_requests" USING btree ("account_id","created_at","id");
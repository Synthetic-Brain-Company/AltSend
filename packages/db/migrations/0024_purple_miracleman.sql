ALTER TABLE "sender_identities" ADD CONSTRAINT "sender_identities_account_id_id_key" UNIQUE("account_id","id");--> statement-breakpoint
CREATE TYPE "public"."broadcast_status" AS ENUM('draft', 'discarded');--> statement-breakpoint
CREATE TABLE "broadcasts" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"name" text NOT NULL,
	"sender_id" text NOT NULL,
	"subject" text NOT NULL,
	"body_text" text NOT NULL,
	"body_html" text,
	"status" "broadcast_status" DEFAULT 'draft' NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "broadcasts_account_id_idempotency_key_key" UNIQUE("account_id","idempotency_key"),
	CONSTRAINT "broadcasts_revision_positive" CHECK ("broadcasts"."revision" >= 1)
);
--> statement-breakpoint
ALTER TABLE "broadcasts" ADD CONSTRAINT "broadcasts_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broadcasts" ADD CONSTRAINT "broadcasts_sender_fk" FOREIGN KEY ("account_id","sender_id") REFERENCES "public"."sender_identities"("account_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "broadcasts_account_id_created_at_idx" ON "broadcasts" USING btree ("account_id","created_at","id");

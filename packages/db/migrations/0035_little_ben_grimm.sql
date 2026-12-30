CREATE TABLE "segments" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"name" text NOT NULL,
	"rule" jsonb NOT NULL,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "segments_account_id_id_key" UNIQUE("account_id","id"),
	CONSTRAINT "segments_account_id_idempotency_key_key" UNIQUE("account_id","idempotency_key"),
	CONSTRAINT "segments_rule_object" CHECK (jsonb_typeof("segments"."rule") = 'object')
);
--> statement-breakpoint
ALTER TABLE "broadcasts" ADD COLUMN "segment_id" text;--> statement-breakpoint
ALTER TABLE "broadcasts" ADD COLUMN "audience_rule" jsonb;--> statement-breakpoint
ALTER TABLE "segments" ADD CONSTRAINT "segments_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "segments_account_id_created_at_idx" ON "segments" USING btree ("account_id","created_at","id");--> statement-breakpoint
ALTER TABLE "broadcasts" ADD CONSTRAINT "broadcasts_segment_fk" FOREIGN KEY ("account_id","segment_id") REFERENCES "public"."segments"("account_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broadcasts" ADD CONSTRAINT "broadcasts_segment_rule_together" CHECK (("broadcasts"."segment_id" is null) = ("broadcasts"."audience_rule" is null));
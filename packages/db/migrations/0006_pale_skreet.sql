CREATE TABLE "sender_identities" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"domain_id" text NOT NULL,
	"from_email" text NOT NULL,
	"from_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sender_identities_account_id_from_email_key" UNIQUE("account_id","from_email"),
	CONSTRAINT "sender_identities_from_email_lowercase" CHECK ("sender_identities"."from_email" = lower("sender_identities"."from_email"))
);
--> statement-breakpoint
ALTER TABLE "sender_identities" ADD CONSTRAINT "sender_identities_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sender_identities" ADD CONSTRAINT "sender_identities_domain_fk" FOREIGN KEY ("account_id","domain_id") REFERENCES "public"."domains"("account_id","id") ON DELETE no action ON UPDATE no action;
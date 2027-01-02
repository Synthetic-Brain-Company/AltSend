CREATE TABLE "member_invites" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"email" text NOT NULL,
	"role" "member_role" NOT NULL,
	"token_hash" text NOT NULL,
	"invited_by" text,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"accepted_by" text,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "member_invites_token_hash_key" UNIQUE("token_hash"),
	CONSTRAINT "member_invites_email_lowercase" CHECK ("member_invites"."email" = lower("member_invites"."email")),
	CONSTRAINT "member_invites_role_not_owner" CHECK ("member_invites"."role" <> 'owner')
);
--> statement-breakpoint
ALTER TABLE "member_invites" ADD CONSTRAINT "member_invites_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_invites" ADD CONSTRAINT "member_invites_invited_by_user_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_invites" ADD CONSTRAINT "member_invites_accepted_by_user_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "member_invites_open_email_key" ON "member_invites" USING btree ("account_id","email") WHERE "member_invites"."accepted_at" is null and "member_invites"."revoked_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "member_invites_idempotency_key" ON "member_invites" USING btree ("account_id","idempotency_key") WHERE "member_invites"."idempotency_key" is not null;--> statement-breakpoint
CREATE INDEX "member_invites_account_id_created_at_idx" ON "member_invites" USING btree ("account_id","created_at","id");
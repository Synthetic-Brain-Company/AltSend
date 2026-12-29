ALTER TABLE "broadcasts" ADD CONSTRAINT "broadcasts_account_id_id_key" UNIQUE("account_id","id");--> statement-breakpoint
ALTER TYPE "public"."broadcast_status" ADD VALUE 'sending';--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "broadcast_id" text;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_broadcast_fk" FOREIGN KEY ("account_id","broadcast_id") REFERENCES "public"."broadcasts"("account_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "messages_broadcast_id_contact_id_idx" ON "messages" USING btree ("broadcast_id","contact_id") WHERE "messages"."broadcast_id" is not null;

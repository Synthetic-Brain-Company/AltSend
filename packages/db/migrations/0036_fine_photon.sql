ALTER TABLE "broadcasts" ADD COLUMN "scheduled_for" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "broadcasts" ADD COLUMN "schedule_approval_id" text;--> statement-breakpoint
ALTER TABLE "broadcasts" ADD CONSTRAINT "broadcasts_schedule_approval_id_approval_requests_id_fk" FOREIGN KEY ("schedule_approval_id") REFERENCES "public"."approval_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "broadcasts_due_idx" ON "broadcasts" USING btree ("scheduled_for") WHERE "broadcasts"."schedule_approval_id" is not null;--> statement-breakpoint
ALTER TABLE "broadcasts" ADD CONSTRAINT "broadcasts_schedule_needs_time" CHECK ("broadcasts"."schedule_approval_id" is null or "broadcasts"."scheduled_for" is not null);
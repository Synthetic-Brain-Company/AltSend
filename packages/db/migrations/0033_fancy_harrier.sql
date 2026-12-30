ALTER TABLE "contacts" ADD COLUMN "first_name" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "last_name" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "attributes" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_attributes_object" CHECK (jsonb_typeof("contacts"."attributes") = 'object');--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_name_length" CHECK (char_length("contacts"."first_name") <= 100 and char_length("contacts"."last_name") <= 100);
CREATE TABLE "free_mailbox_domains" (
	"id" text PRIMARY KEY NOT NULL,
	"domain" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "free_mailbox_domains_domain_key" UNIQUE("domain"),
	CONSTRAINT "free_mailbox_domains_domain_lowercase" CHECK ("free_mailbox_domains"."domain" = lower("free_mailbox_domains"."domain"))
);
--> statement-breakpoint
-- The starting list (D-025 item 14, D-027). It is not complete: edit the rows to change it.
-- The ID is made here because SQL cannot call generateId. It has the same shape: fmd_ and 24 characters.
INSERT INTO "free_mailbox_domains" ("id", "domain")
SELECT 'fmd_' || substr(md5(random()::text || clock_timestamp()::text || d), 1, 24), d
FROM unnest(ARRAY[
	'gmail.com', 'googlemail.com',
	'outlook.com', 'outlook.in', 'hotmail.com', 'hotmail.co.uk', 'live.com', 'msn.com',
	'yahoo.com', 'yahoo.co.uk', 'yahoo.co.in', 'yahoo.in', 'ymail.com', 'rocketmail.com',
	'icloud.com', 'me.com', 'mac.com', 'aol.com',
	'proton.me', 'protonmail.com', 'pm.me', 'tutanota.com', 'tuta.com',
	'gmx.com', 'gmx.net', 'mail.com', 'zoho.com', 'rediffmail.com',
	'yandex.com', 'yandex.ru', 'mail.ru', 'qq.com', '163.com', '126.com'
]) AS d
ON CONFLICT ("domain") DO NOTHING;

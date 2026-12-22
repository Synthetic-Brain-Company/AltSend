import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "./client.js";
import {
  accounts,
  activityLogEntries,
  consents,
  contacts,
  domains,
  emailEvents,
  freeMailboxDomains,
  messages,
  senderIdentities,
  streamPauses,
  suppressions,
} from "./schema.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

// Postgres error codes: 23505 unique, 23514 check, 23503 foreign key.
async function expectPgError(promise: Promise<unknown>, code: string, constraint: string) {
  const error: unknown = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (error === null) throw new Error(`Expected Postgres error ${code}, but the query worked.`);
  const cause = (error as { cause?: unknown }).cause ?? error;
  expect(cause).toMatchObject({ code, constraint_name: constraint });
}

describe("schema rules", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let a = "";
  let b = "";

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example A" }, { name: "Example B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
  });

  afterAll(async () => {
    // Remove only the rows these tests made, children first.
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
      await db.delete(consents).where(eq(consents.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(senderIdentities).where(eq(senderIdentities.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  describe("domains", () => {
    it("makes a dom_ ID and starts as pending", async () => {
      const [row] = await db
        .insert(domains)
        .values({ accountId: a, name: "pending.example.com" })
        .returning();
      expect(row?.id).toMatch(/^dom_[0-9A-Za-z]{24}$/);
      expect(row?.status).toBe("pending");
    });

    it("refuses a name with capital letters", async () => {
      await expectPgError(
        db.insert(domains).values({ accountId: a, name: "Mixed.example.com" }),
        "23514",
        "domains_name_lowercase",
      );
    });

    it("refuses the same name twice in one account, but allows it in another", async () => {
      await db.insert(domains).values({ accountId: a, name: "twice.example.com" });
      await expectPgError(
        db.insert(domains).values({ accountId: a, name: "twice.example.com" }),
        "23505",
        "domains_account_id_name_key",
      );
      await db.insert(domains).values({ accountId: b, name: "twice.example.com" });
    });

    it("refuses an account that does not exist", async () => {
      await expectPgError(
        db.insert(domains).values({ accountId: "acc_doesnotexist", name: "none.example.com" }),
        "23503",
        "domains_account_id_accounts_id_fk",
      );
    });
  });

  describe("contacts", () => {
    it("makes a ctc_ ID and starts as never_subscribed", async () => {
      const [row] = await db
        .insert(contacts)
        .values({ accountId: a, email: "new@example.com" })
        .returning();
      expect(row?.id).toMatch(/^ctc_[0-9A-Za-z]{24}$/);
      expect(row?.subscriptionStatus).toBe("never_subscribed");
    });

    it("refuses an address with capital letters", async () => {
      await expectPgError(
        db.insert(contacts).values({ accountId: a, email: "Mixed@example.com" }),
        "23514",
        "contacts_email_lowercase",
      );
    });

    it("refuses the same address twice in one account, but allows it in another", async () => {
      await db.insert(contacts).values({ accountId: a, email: "twice@example.com" });
      await expectPgError(
        db.insert(contacts).values({ accountId: a, email: "twice@example.com" }),
        "23505",
        "contacts_account_id_email_key",
      );
      await db.insert(contacts).values({ accountId: b, email: "twice@example.com" });
    });
  });

  describe("sender identities", () => {
    const makeDomain = async (accountId: string, name: string) => {
      const [row] = await db.insert(domains).values({ accountId, name }).returning();
      if (!row) throw new Error("Setup failed.");
      return row.id;
    };

    it("makes a snd_ ID and keeps one identity per from email in an account", async () => {
      const domainId = await makeDomain(a, "sender-unique.example.com");
      const values = {
        accountId: a,
        domainId,
        fromEmail: "hello@sender-unique.example.com",
        fromName: "Example Team",
      };
      const [row] = await db.insert(senderIdentities).values(values).returning();
      expect(row?.id).toMatch(/^snd_[0-9A-Za-z]{24}$/);
      await expectPgError(
        db.insert(senderIdentities).values({ ...values, fromName: "Another name" }),
        "23505",
        "sender_identities_account_id_from_email_key",
      );
    });

    it("allows the same from email in two accounts", async () => {
      const mine = await makeDomain(a, "sender-shared.example.com");
      const theirs = await makeDomain(b, "sender-shared.example.com");
      const fromEmail = "hello@sender-shared.example.com";
      await db
        .insert(senderIdentities)
        .values({ accountId: a, domainId: mine, fromEmail, fromName: "A" });
      await db
        .insert(senderIdentities)
        .values({ accountId: b, domainId: theirs, fromEmail, fromName: "B" });
    });

    it("refuses a domain that belongs to another account", async () => {
      const theirs = await makeDomain(b, "sender-theirs.example.com");
      await expectPgError(
        db.insert(senderIdentities).values({
          accountId: a,
          domainId: theirs,
          fromEmail: "hello@sender-theirs.example.com",
          fromName: "Example",
        }),
        "23503",
        "sender_identities_domain_fk",
      );
    });

    it("refuses a from email with capital letters", async () => {
      const domainId = await makeDomain(a, "sender-case.example.com");
      await expectPgError(
        db.insert(senderIdentities).values({
          accountId: a,
          domainId,
          fromEmail: "Hello@sender-case.example.com",
          fromName: "Example",
        }),
        "23514",
        "sender_identities_from_email_lowercase",
      );
    });
  });

  describe("suppressions", () => {
    it("makes a sup_ ID and keeps one entry per address in an account", async () => {
      const [row] = await db
        .insert(suppressions)
        .values({ accountId: a, email: "blocked@example.com", reason: "bounce" })
        .returning();
      expect(row?.id).toMatch(/^sup_[0-9A-Za-z]{24}$/);
      await expectPgError(
        db
          .insert(suppressions)
          .values({ accountId: a, email: "blocked@example.com", reason: "manual" }),
        "23505",
        "suppressions_account_id_email_key",
      );
    });

    it("blocks all mail unless a scope is given", async () => {
      const [row] = await db
        .insert(suppressions)
        .values({ accountId: a, email: "scope-default@example.com", reason: "manual" })
        .returning();
      expect(row?.scope).toBe("all");
      const [marketing] = await db
        .insert(suppressions)
        .values({
          accountId: a,
          email: "scope-marketing@example.com",
          reason: "unsubscribe",
          scope: "marketing",
        })
        .returning();
      expect(marketing?.scope).toBe("marketing");
    });

    it("refuses a scope that is not all or marketing", async () => {
      const error: unknown = await db
        .execute(
          sql`insert into suppressions (id, account_id, email, reason, scope) values ('sup_bad', ${a}, 'scope-bad@example.com', 'manual', 'transactional')`,
        )
        .then(
          () => null,
          (e: unknown) => e,
        );
      if (error === null) throw new Error("Expected a Postgres error, but the query worked.");
      const cause = (error as { cause?: unknown }).cause ?? error;
      // 22P02 is "invalid input value for enum".
      expect(cause).toMatchObject({ code: "22P02" });
    });

    it("refuses an address with capital letters", async () => {
      await expectPgError(
        db
          .insert(suppressions)
          .values({ accountId: a, email: "Blocked@example.com", reason: "bounce" }),
        "23514",
        "suppressions_email_lowercase",
      );
    });
  });

  describe("messages", () => {
    async function makeDomainAndContact(accountId: string, tag: string) {
      const [domain] = await db
        .insert(domains)
        .values({ accountId, name: `${tag}.example.org`, status: "verified" })
        .returning();
      const [contact] = await db
        .insert(contacts)
        .values({ accountId, email: `${tag}@example.org` })
        .returning();
      if (!domain || !contact) throw new Error("Setup failed.");
      return { domainId: domain.id, contactId: contact.id };
    }

    const base = {
      stream: "transactional" as const,
      fromAddress: "hello@example.org",
      subject: "Example subject",
    };

    it("makes a msg_ ID and starts as queued", async () => {
      const ids = await makeDomainAndContact(a, "queued");
      const [row] = await db
        .insert(messages)
        .values({ accountId: a, ...ids, ...base })
        .returning();
      expect(row?.id).toMatch(/^msg_[0-9A-Za-z]{24}$/);
      expect(row?.status).toBe("queued");
    });

    it("refuses a domain that belongs to another account", async () => {
      const mine = await makeDomainAndContact(a, "mine");
      const theirs = await makeDomainAndContact(b, "theirs");
      await expectPgError(
        db.insert(messages).values({ accountId: a, ...mine, domainId: theirs.domainId, ...base }),
        "23503",
        "messages_domain_fk",
      );
    });

    it("refuses a contact that belongs to another account", async () => {
      const mine = await makeDomainAndContact(a, "mine2");
      const theirs = await makeDomainAndContact(b, "theirs2");
      await expectPgError(
        db.insert(messages).values({ accountId: a, ...mine, contactId: theirs.contactId, ...base }),
        "23503",
        "messages_contact_fk",
      );
    });

    it("treats the same idempotency key as one send per account", async () => {
      const ids = await makeDomainAndContact(a, "idem");
      const other = await makeDomainAndContact(b, "idem");
      await db.insert(messages).values({ accountId: a, ...ids, ...base, idempotencyKey: "key-1" });
      await expectPgError(
        db.insert(messages).values({ accountId: a, ...ids, ...base, idempotencyKey: "key-1" }),
        "23505",
        "messages_account_id_idempotency_key_key",
      );
      await db
        .insert(messages)
        .values({ accountId: b, ...other, ...base, idempotencyKey: "key-1" });
    });

    it("allows many messages with no idempotency key", async () => {
      const ids = await makeDomainAndContact(a, "nokey");
      await db.insert(messages).values({ accountId: a, ...ids, ...base });
      await db.insert(messages).values({ accountId: a, ...ids, ...base });
    });
  });

  describe("consents", () => {
    async function makeContact(accountId: string, tag: string) {
      const [contact] = await db
        .insert(contacts)
        .values({ accountId, email: `${tag}@example.org` })
        .returning();
      if (!contact) throw new Error("Setup failed.");
      return contact.id;
    }

    it("makes a cns_ ID and keeps the source", async () => {
      const contactId = await makeContact(a, "consent");
      const [row] = await db
        .insert(consents)
        .values({ accountId: a, contactId, source: "form" })
        .returning();
      expect(row?.id).toMatch(/^cns_[0-9A-Za-z]{24}$/);
      expect(row?.source).toBe("form");
      expect(row?.note).toBeNull();
    });

    it("refuses a contact that belongs to another account", async () => {
      const theirs = await makeContact(b, "consent-theirs");
      await expectPgError(
        db.insert(consents).values({ accountId: a, contactId: theirs, source: "api" }),
        "23503",
        "consents_contact_fk",
      );
    });

    it("refuses a source that is not on the list", async () => {
      const contactId = await makeContact(a, "consent-source");
      await expect(
        db.insert(consents).values({
          accountId: a,
          contactId,
          // Not a real source: the database must refuse it.
          source: "carrier-pigeon" as unknown as "api",
        }),
      ).rejects.toThrow();
    });
  });

  describe("email events", () => {
    async function makeMessage(accountId: string, tag: string) {
      const [domain] = await db
        .insert(domains)
        .values({ accountId, name: `${tag}.example.org`, status: "verified" })
        .returning();
      const [contact] = await db
        .insert(contacts)
        .values({ accountId, email: `${tag}@example.org` })
        .returning();
      if (!domain || !contact) throw new Error("Setup failed.");
      const [message] = await db
        .insert(messages)
        .values({
          accountId,
          domainId: domain.id,
          contactId: contact.id,
          stream: "transactional",
          fromAddress: "hello@example.org",
          subject: "Example subject",
        })
        .returning();
      if (!message) throw new Error("Setup failed.");
      return message.id;
    }
    const when = new Date("2026-12-22T06:00:00Z");

    it("makes an evt_ ID and keeps the type and time", async () => {
      const messageId = await makeMessage(a, "event-basic");
      const [row] = await db
        .insert(emailEvents)
        .values({
          accountId: a,
          messageId,
          type: "hard_bounce",
          sourceEventId: "event-basic-1",
          occurredAt: when,
        })
        .returning();
      expect(row?.id).toMatch(/^evt_[0-9A-Za-z]{24}$/);
      expect(row?.type).toBe("hard_bounce");
      expect(row?.occurredAt.toISOString()).toBe(when.toISOString());
    });

    it("refuses a message that belongs to another account", async () => {
      const theirs = await makeMessage(b, "event-theirs");
      await expectPgError(
        db.insert(emailEvents).values({
          accountId: a,
          messageId: theirs,
          type: "delivered",
          sourceEventId: "event-cross-1",
          occurredAt: when,
        }),
        "23503",
        "email_events_message_fk",
      );
    });

    it("refuses the same source key twice in one account, but allows it in another", async () => {
      const mine = await makeMessage(a, "event-key-a");
      const theirs = await makeMessage(b, "event-key-b");
      const base = { type: "delivered" as const, sourceEventId: "event-key-1", occurredAt: when };
      await db.insert(emailEvents).values({ accountId: a, messageId: mine, ...base });
      await expectPgError(
        db.insert(emailEvents).values({ accountId: a, messageId: mine, ...base }),
        "23505",
        "email_events_account_id_source_event_id_key",
      );
      await db.insert(emailEvents).values({ accountId: b, messageId: theirs, ...base });
    });
  });

  describe("stream pauses", () => {
    it("makes a pau_ ID and starts active", async () => {
      const [row] = await db
        .insert(streamPauses)
        .values({ accountId: a, stream: "marketing", reason: "bounce_rate" })
        .returning();
      expect(row?.id).toMatch(/^pau_[0-9A-Za-z]{24}$/);
      expect(row?.liftedAt).toBeNull();
    });

    it("refuses a second active pause for the same stream in one account", async () => {
      await db
        .insert(streamPauses)
        .values({ accountId: a, stream: "transactional", reason: "ses_block" });
      await expectPgError(
        db
          .insert(streamPauses)
          .values({ accountId: a, stream: "transactional", reason: "bounce_rate" }),
        "23505",
        "stream_pauses_one_active_idx",
      );
    });

    it("allows another stream, another account, and a new pause after a lift", async () => {
      await db
        .insert(streamPauses)
        .values({ accountId: b, stream: "transactional", reason: "ses_block" });
      await db
        .insert(streamPauses)
        .values({ accountId: b, stream: "marketing", reason: "ses_block" });
      await db
        .update(streamPauses)
        .set({ liftedAt: new Date() })
        .where(eq(streamPauses.accountId, b));
      await db
        .insert(streamPauses)
        .values({ accountId: b, stream: "transactional", reason: "complaint_rate" });
    });

    it("refuses a reason that is not on the list", async () => {
      await expect(
        db.insert(streamPauses).values({
          accountId: a,
          stream: "marketing",
          // Not a real reason: the database must refuse it.
          reason: "bad_vibes" as unknown as "ses_block",
        }),
      ).rejects.toThrow();
    });
  });

  describe("activity log entries", () => {
    it("makes an act_ ID and keeps the actor and target", async () => {
      const [row] = await db
        .insert(activityLogEntries)
        .values({
          accountId: a,
          actorType: "agent",
          actorId: "key_example",
          action: "broadcast.draft_created",
          targetType: "broadcast",
          targetId: "bct_example",
        })
        .returning();
      expect(row?.id).toMatch(/^act_[0-9A-Za-z]{24}$/);
      expect(row?.actorType).toBe("agent");
    });
  });

  describe("free mailbox domains", () => {
    // Each test removes the row it made, so the list is the same afterwards.
    const remove = (domain: string) =>
      db.delete(freeMailboxDomains).where(eq(freeMailboxDomains.domain, domain));

    it("makes an fmd_ ID and keeps one row for each domain", async () => {
      const domain = "schema-check-unique.example.net";
      try {
        const [row] = await db.insert(freeMailboxDomains).values({ domain }).returning();
        expect(row?.id).toMatch(/^fmd_[0-9A-Za-z]{24}$/);
        await expectPgError(
          db.insert(freeMailboxDomains).values({ domain }),
          "23505",
          "free_mailbox_domains_domain_key",
        );
      } finally {
        await remove(domain);
      }
    });

    it("refuses a domain with capital letters, so a different spelling cannot get around it", async () => {
      await expectPgError(
        db.insert(freeMailboxDomains).values({ domain: "Schema-Check-Case.Example.NET" }),
        "23514",
        "free_mailbox_domains_domain_lowercase",
      );
    });
  });
});

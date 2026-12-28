import {
  accounts,
  activityLogEntries,
  and,
  contacts,
  createDb,
  domains,
  eq,
  messages,
  streamPauses,
  suppressions,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { sendTransactional } from "./send-transactional.js";
import { suppressAddress } from "./suppress-address.js";
import { makeMemoryBodyStore } from "./test-support.js";
import { findUnsubscribeTarget, unsubscribeByMessage } from "./unsubscribe-by-message.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("unsubscribeByMessage", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  // Each test gets its own account with one verified domain.
  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Unsubscribe ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({ accountId: account.id, name: "verified.example.com", status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    return { accountId: account.id, domainId: domain.id };
  }
  type Setup = Awaited<ReturnType<typeof makeAccount>>;

  // Saves a contact and one marketing email to it, the way a broadcast would.
  async function makeEmail(
    setup: Setup,
    options: {
      address?: string;
      fromName?: string | null;
      fromAddress?: string;
      stream?: "transactional" | "marketing";
    } = {},
  ) {
    const address = options.address ?? `reader${++counter}@example.org`;
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: setup.accountId, email: address, subscriptionStatus: "subscribed" })
      .onConflictDoNothing()
      .returning();
    const contactRow =
      contact ??
      (
        await db
          .select()
          .from(contacts)
          .where(and(eq(contacts.accountId, setup.accountId), eq(contacts.email, address)))
      )[0];
    if (!contactRow) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        accountId: setup.accountId,
        domainId: setup.domainId,
        contactId: contactRow.id,
        stream: options.stream ?? "marketing",
        fromAddress: options.fromAddress ?? "news@verified.example.com",
        fromName: options.fromName === undefined ? "Example News" : options.fromName,
        subject: "Our news",
        status: "sent",
      })
      .returning({ id: messages.id });
    if (!message) throw new Error("Setup failed.");
    return { messageId: message.id, contactId: contactRow.id, address };
  }

  const suppressionsOf = (accountId: string) =>
    db.select().from(suppressions).where(eq(suppressions.accountId, accountId));
  const contactOf = async (id: string) =>
    (await db.select().from(contacts).where(eq(contacts.id, id)))[0];
  const logOf = (accountId: string) =>
    db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  describe("findUnsubscribeTarget", () => {
    it("finds the account, the address and the from name of an email", async () => {
      const setup = await makeAccount();
      const email = await makeEmail(setup, { fromName: "Example Shop" });
      expect(await findUnsubscribeTarget(db, email.messageId)).toEqual({
        accountId: setup.accountId,
        email: email.address,
        sender: "Example Shop",
      });
    });

    it("uses the from address when the email has no from name", async () => {
      const setup = await makeAccount();
      const email = await makeEmail(setup, {
        fromName: null,
        fromAddress: "hello@verified.example.com",
      });
      expect((await findUnsubscribeTarget(db, email.messageId))?.sender).toBe(
        "hello@verified.example.com",
      );
    });

    it("uses the from address when the from name is only spaces", async () => {
      const setup = await makeAccount();
      const email = await makeEmail(setup, {
        fromName: "   ",
        fromAddress: "hello@verified.example.com",
      });
      expect((await findUnsubscribeTarget(db, email.messageId))?.sender).toBe(
        "hello@verified.example.com",
      );
    });

    it("gives null for an email that does not exist", async () => {
      expect(await findUnsubscribeTarget(db, "msg_doesnotexist000000000000")).toBeNull();
    });

    it("finds the address of the contact of this email, not another contact", async () => {
      const setup = await makeAccount();
      const first = await makeEmail(setup);
      const second = await makeEmail(setup);
      expect((await findUnsubscribeTarget(db, first.messageId))?.email).toBe(first.address);
      expect((await findUnsubscribeTarget(db, second.messageId))?.email).toBe(second.address);
    });
  });

  describe("unsubscribing", () => {
    it("stops marketing to the address, marks the contact, and tells the page who sent it", async () => {
      const setup = await makeAccount();
      const email = await makeEmail(setup, { fromName: "Example Shop" });

      const result = await unsubscribeByMessage(db, email.messageId);

      expect(result).toEqual({ ok: true, sender: "Example Shop" });
      const rows = await suppressionsOf(setup.accountId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        email: email.address,
        reason: "unsubscribe",
        scope: "marketing",
      });
      expect((await contactOf(email.contactId))?.subscriptionStatus).toBe("unsubscribed");
    });

    it("logs it by ID with the system as actor, and never writes the address in the log", async () => {
      const setup = await makeAccount();
      const email = await makeEmail(setup);
      await unsubscribeByMessage(db, email.messageId);
      const entries = await logOf(setup.accountId);
      expect(entries.map((entry) => entry.action).sort()).toEqual([
        "address.suppressed",
        "contact.unsubscribed",
      ]);
      for (const entry of entries) {
        expect(entry.actorType).toBe("system");
        expect(JSON.stringify(entry)).not.toContain(email.address);
      }
    });

    it("is safe to repeat: one suppression, one set of log entries, the same answer", async () => {
      const setup = await makeAccount();
      const email = await makeEmail(setup);
      const first = await unsubscribeByMessage(db, email.messageId);
      const second = await unsubscribeByMessage(db, email.messageId);
      expect(second).toEqual(first);
      expect(await suppressionsOf(setup.accountId)).toHaveLength(1);
      expect(await logOf(setup.accountId)).toHaveLength(2);
    });

    it("works when the same link is used five times at once", async () => {
      const setup = await makeAccount();
      const email = await makeEmail(setup);
      const results = await Promise.all(
        Array.from({ length: 5 }, () => unsubscribeByMessage(db, email.messageId)),
      );
      expect(results.every((result) => result.ok)).toBe(true);
      expect(await suppressionsOf(setup.accountId)).toHaveLength(1);
    });

    it("blocks marketing only: a password reset still goes to the address (CLAUDE.md, hard rule 3)", async () => {
      const setup = await makeAccount();
      const email = await makeEmail(setup);
      await unsubscribeByMessage(db, email.messageId);

      const sent = await sendTransactional(
        db,
        {
          accountId: setup.accountId,
          actor: { type: "system" },
          from: "hello@verified.example.com",
          to: email.address,
          subject: "Reset your password",
          text: "Use this link to reset it.",
        },
        { bodies: makeMemoryBodyStore() },
      );

      expect(sent.ok).toBe(true);
    });

    it("works the same for a link in a transactional email, because the scope is marketing only", async () => {
      const setup = await makeAccount();
      const email = await makeEmail(setup, { stream: "transactional" });
      expect((await unsubscribeByMessage(db, email.messageId)).ok).toBe(true);
      expect((await suppressionsOf(setup.accountId))[0]?.scope).toBe("marketing");
    });

    it("does not touch the same address in another account", async () => {
      const first = await makeAccount();
      const second = await makeAccount();
      const shared = `shared${++counter}@example.org`;
      const inFirst = await makeEmail(first, { address: shared });
      const inSecond = await makeEmail(second, { address: shared });

      await unsubscribeByMessage(db, inFirst.messageId);

      expect(await suppressionsOf(second.accountId)).toEqual([]);
      expect((await contactOf(inSecond.contactId))?.subscriptionStatus).toBe("subscribed");
      expect((await contactOf(inFirst.contactId))?.subscriptionStatus).toBe("unsubscribed");
    });

    it("does not touch another contact of the same account", async () => {
      const setup = await makeAccount();
      const target = await makeEmail(setup);
      const other = await makeEmail(setup);
      await unsubscribeByMessage(db, target.messageId);
      expect((await contactOf(other.contactId))?.subscriptionStatus).toBe("subscribed");
      expect((await suppressionsOf(setup.accountId)).map((row) => row.email)).toEqual([
        target.address,
      ]);
    });

    it("keeps a bounce wide: an address that bounced stays blocked for all mail", async () => {
      const setup = await makeAccount();
      const email = await makeEmail(setup);
      await suppressAddress(db, {
        accountId: setup.accountId,
        actor: { type: "system" },
        email: email.address,
        reason: "bounce",
      });

      const result = await unsubscribeByMessage(db, email.messageId);

      expect(result.ok).toBe(true);
      expect(await suppressionsOf(setup.accountId)).toMatchObject([
        { reason: "bounce", scope: "all" },
      ]);
    });

    it("does not pause or change any stream", async () => {
      const setup = await makeAccount();
      const email = await makeEmail(setup);
      await unsubscribeByMessage(db, email.messageId);
      expect(
        await db.select().from(streamPauses).where(eq(streamPauses.accountId, setup.accountId)),
      ).toEqual([]);
    });
  });

  describe("an address that cannot be suppressed", () => {
    it("passes the error on and changes nothing, so the page does not say it worked", async () => {
      const setup = await makeAccount();
      // An address that suppressAddress refuses. It is saved here by hand, as bad data would be.
      const email = await makeEmail(setup, { address: "not an address" });
      const result = await unsubscribeByMessage(db, email.messageId);
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_email" } });
      expect(await suppressionsOf(setup.accountId)).toEqual([]);
      expect((await contactOf(email.contactId))?.subscriptionStatus).toBe("subscribed");
    });
  });

  describe("an email that does not exist", () => {
    it("answers message_not_found and changes nothing", async () => {
      const setup = await makeAccount();
      await makeEmail(setup);
      const before = await logOf(setup.accountId);
      const result = await unsubscribeByMessage(db, "msg_doesnotexist000000000000");
      expect(result).toEqual({
        ok: false,
        error: {
          code: "message_not_found",
          message: "No such email. Check the link and try again.",
          field: "messageId",
        },
      });
      expect(await suppressionsOf(setup.accountId)).toEqual([]);
      expect(await logOf(setup.accountId)).toHaveLength(before.length);
    });
  });
});

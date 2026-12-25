import {
  accounts,
  activityLogEntries,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  messages,
  streamPauses,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { findActiveStreams } from "./find-active-streams.js";
import { pauseStream } from "./pause-stream.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const since = new Date("2026-12-24T12:00:00Z");
const MINUTE = 60_000;
const before = new Date(since.getTime() - 10 * MINUTE);
const after = new Date(since.getTime() + 10 * MINUTE);

describe("findActiveStreams", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Active ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({ accountId: account.id, name: "verified.example.com", status: "verified" })
      .returning();
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: account.id, email: `reader${counter}@example.org` })
      .returning();
    if (!domain || !contact) throw new Error("Setup failed.");
    return { accountId: account.id, domainId: domain.id, contactId: contact.id };
  }
  type Setup = Awaited<ReturnType<typeof makeAccount>>;

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  async function addMessage(
    setup: Setup,
    options: { stream?: "transactional" | "marketing"; sentAt?: Date | null } = {},
  ) {
    const [row] = await db
      .insert(messages)
      .values({
        accountId: setup.accountId,
        domainId: setup.domainId,
        contactId: setup.contactId,
        stream: options.stream ?? "transactional",
        fromAddress: "hello@verified.example.com",
        subject: "Example subject",
        status: "sent",
        sentAt: options.sentAt === undefined ? null : options.sentAt,
      })
      .returning({ id: messages.id });
    if (!row) throw new Error("Setup failed.");
    return row.id;
  }

  let eventCounter = 0;
  // `savedAt` is when we saved the event. `occurredAt` is when SES says it happened.
  async function addEvent(
    setup: Setup,
    messageId: string,
    options: {
      type?: "hard_bounce" | "complaint" | "soft_bounce" | "delivered";
      savedAt: Date;
      occurredAt?: Date;
    },
  ) {
    await db.insert(emailEvents).values({
      accountId: setup.accountId,
      messageId,
      type: options.type ?? "hard_bounce",
      sourceEventId: `active-event-${++eventCounter}`,
      occurredAt: options.occurredAt ?? options.savedAt,
      createdAt: options.savedAt,
    });
  }

  // The streams found for the accounts of this file. Other test files share the database.
  const find = async (setups: Setup[]) => {
    const ids = setups.map((setup) => setup.accountId);
    const found = await findActiveStreams(db, { since });
    return found.filter((row) => ids.includes(row.accountId));
  };

  describe("mail that SES took", () => {
    it("finds a stream with an email taken after the cutoff", async () => {
      const setup = await makeAccount();
      await addMessage(setup, { sentAt: after });
      expect(await find([setup])).toEqual([
        { accountId: setup.accountId, stream: "transactional" },
      ]);
    });

    it("includes an email taken exactly at the cutoff", async () => {
      const setup = await makeAccount();
      await addMessage(setup, { sentAt: since });
      expect(await find([setup])).toHaveLength(1);
    });

    it("leaves out an email taken one millisecond before the cutoff", async () => {
      const setup = await makeAccount();
      await addMessage(setup, { sentAt: new Date(since.getTime() - 1) });
      expect(await find([setup])).toEqual([]);
    });

    it("leaves out an email that SES never took", async () => {
      const setup = await makeAccount();
      await addMessage(setup, { sentAt: null });
      expect(await find([setup])).toEqual([]);
    });

    it("keeps the two streams of one account apart", async () => {
      const setup = await makeAccount();
      await addMessage(setup, { stream: "marketing", sentAt: after });
      expect(await find([setup])).toEqual([{ accountId: setup.accountId, stream: "marketing" }]);
    });
  });

  describe("bounces and complaints", () => {
    it.each(["hard_bounce", "complaint"] as const)(
      "finds a stream with a %s saved after the cutoff, for an email sent long before",
      async (type) => {
        const setup = await makeAccount();
        const messageId = await addMessage(setup, { sentAt: before });
        await addEvent(setup, messageId, { type, savedAt: after });
        expect(await find([setup])).toEqual([
          { accountId: setup.accountId, stream: "transactional" },
        ]);
      },
    );

    it("uses the time we saved the event, not the time SES says it happened", async () => {
      const setup = await makeAccount();
      const messageId = await addMessage(setup, { sentAt: before });
      // A late complaint: it happened days ago, and we saved it a moment ago.
      await addEvent(setup, messageId, {
        type: "complaint",
        savedAt: after,
        occurredAt: new Date(since.getTime() - 3 * 86_400_000),
      });
      expect(await find([setup])).toHaveLength(1);
    });

    it("leaves out an event saved before the cutoff, even if SES says it happened after", async () => {
      const setup = await makeAccount();
      const messageId = await addMessage(setup, { sentAt: before });
      await addEvent(setup, messageId, { savedAt: before, occurredAt: after });
      expect(await find([setup])).toEqual([]);
    });

    it.each(["soft_bounce", "delivered"] as const)(
      "leaves out a stream whose only news is a %s",
      async (type) => {
        const setup = await makeAccount();
        const messageId = await addMessage(setup, { sentAt: before });
        await addEvent(setup, messageId, { type, savedAt: after });
        expect(await find([setup])).toEqual([]);
      },
    );

    it("puts an event on the stream of its message", async () => {
      const setup = await makeAccount();
      await addMessage(setup, { stream: "transactional", sentAt: before });
      const marketing = await addMessage(setup, { stream: "marketing", sentAt: before });
      await addEvent(setup, marketing, { type: "complaint", savedAt: after });
      expect(await find([setup])).toEqual([{ accountId: setup.accountId, stream: "marketing" }]);
    });
  });

  describe("the list", () => {
    it("lists a stream once when it has both new mail and a new bounce", async () => {
      const setup = await makeAccount();
      const messageId = await addMessage(setup, { sentAt: after });
      await addEvent(setup, messageId, { savedAt: after });
      await addMessage(setup, { sentAt: after });
      expect(await find([setup])).toEqual([
        { accountId: setup.accountId, stream: "transactional" },
      ]);
    });

    it("lists a stream found only through an event, and one found only through mail", async () => {
      const setup = await makeAccount();
      await addMessage(setup, { stream: "transactional", sentAt: after });
      const marketing = await addMessage(setup, { stream: "marketing", sentAt: before });
      await addEvent(setup, marketing, { type: "complaint", savedAt: after });
      const found = await find([setup]);
      expect(found).toHaveLength(2);
      expect(found).toContainEqual({ accountId: setup.accountId, stream: "transactional" });
      expect(found).toContainEqual({ accountId: setup.accountId, stream: "marketing" });
    });

    it("keeps accounts apart: news in one account does not list another", async () => {
      const busy = await makeAccount();
      const quiet = await makeAccount();
      await addMessage(busy, { sentAt: after });
      await addMessage(quiet, { sentAt: before });
      expect(await find([busy, quiet])).toEqual([
        { accountId: busy.accountId, stream: "transactional" },
      ]);
    });

    it("also finds a stream that is already paused", async () => {
      const setup = await makeAccount();
      await addMessage(setup, { sentAt: after });
      await pauseStream(db, {
        accountId: setup.accountId,
        actor: { type: "system" },
        stream: "transactional",
        reason: "bounce_rate",
      });
      expect(await find([setup])).toHaveLength(1);
    });

    it("finds nothing for an account with no news", async () => {
      const setup = await makeAccount();
      expect(await find([setup])).toEqual([]);
    });
  });
});

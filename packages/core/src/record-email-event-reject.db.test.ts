import {
  accounts,
  activityLogEntries,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  messages,
  suppressions,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { REJECT_FAILURE_CODE, recordEmailEvent } from "./record-email-event.js";

// A reject and a delay (D-055). Needs a migrated Postgres. Run `pnpm db:migrate:local`, then
// `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

type Status = "queued" | "sent" | "delivered" | "bounced" | "complained" | "failed";

describe("recordEmailEvent: a reject and a delay", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  let eventCounter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Reject ${++counter}` })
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

  async function addMessage(setup: Setup, status: Status, failureCode: string | null = null) {
    const email = `person${++counter}@example.org`;
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: setup.accountId, email })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        accountId: setup.accountId,
        domainId: setup.domainId,
        contactId: contact.id,
        stream: "transactional",
        fromAddress: "hello@verified.example.com",
        subject: "Example subject",
        status,
        failureCode,
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    return { id: message.id, email };
  }

  const record = (
    setup: Setup,
    messageId: string,
    type: "reject" | "delivery_delay" | "delivered" | "hard_bounce",
    sourceEventId = `reject-test-${++eventCounter}`,
  ) =>
    recordEmailEvent(db, {
      accountId: setup.accountId,
      messageId,
      type,
      sourceEventId,
      occurredAt: new Date("2026-12-22T09:00:00Z"),
    });

  const row = async (id: string) => {
    const [found] = await db.select().from(messages).where(eq(messages.id, id));
    if (!found) throw new Error("The message is gone.");
    return found;
  };

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  describe("a reject", () => {
    it.each(["sent", "queued"] as const)(
      "moves an email that is %s to failed, with the reject failure code",
      async (status) => {
        const setup = await makeAccount();
        const message = await addMessage(setup, status);
        const result = await record(setup, message.id, "reject");
        expect(result).toMatchObject({ ok: true, duplicate: false });
        expect(await row(message.id)).toMatchObject({
          status: "failed",
          failureCode: REJECT_FAILURE_CODE,
        });
      },
    );

    it("uses a failure code that is not the code for an SES answer at send time", () => {
      expect(REJECT_FAILURE_CODE).toBe("ses_reject_event");
    });

    it.each(["delivered", "bounced", "complained"] as const)(
      "does not touch an email that is already %s",
      async (status) => {
        const setup = await makeAccount();
        const message = await addMessage(setup, status);
        await record(setup, message.id, "reject");
        expect(await row(message.id)).toMatchObject({ status, failureCode: null });
      },
    );

    it("keeps the first failure code of an email that has already failed", async () => {
      const setup = await makeAccount();
      const message = await addMessage(setup, "failed", "outcome_unknown");
      await record(setup, message.id, "reject");
      expect(await row(message.id)).toMatchObject({
        status: "failed",
        failureCode: "outcome_unknown",
      });
    });

    it("saves the event and writes one log entry that holds IDs only", async () => {
      const setup = await makeAccount();
      const message = await addMessage(setup, "sent");
      await record(setup, message.id, "reject");
      const events = await db
        .select()
        .from(emailEvents)
        .where(eq(emailEvents.accountId, setup.accountId));
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: "reject", messageId: message.id });
      const log = await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, setup.accountId));
      expect(log).toHaveLength(1);
      expect(log[0]).toMatchObject({
        action: "email.reject",
        actorType: "system",
        actorId: null,
        targetType: "message",
        targetId: message.id,
      });
      expect(JSON.stringify(log)).not.toContain(message.email);
    });

    it("does not suppress the address, because the address did nothing wrong", async () => {
      const setup = await makeAccount();
      const message = await addMessage(setup, "sent");
      await record(setup, message.id, "reject");
      expect(
        await db.select().from(suppressions).where(eq(suppressions.accountId, setup.accountId)),
      ).toEqual([]);
    });

    it("is one event when the same news comes twice, and when five come at once", async () => {
      const setup = await makeAccount();
      const message = await addMessage(setup, "sent");
      const results = await Promise.all(
        Array.from({ length: 5 }, () => record(setup, message.id, "reject", "same-reject-key")),
      );
      expect(results.every((r) => r.ok)).toBe(true);
      expect(results.filter((r) => r.ok && !r.duplicate)).toHaveLength(1);
      expect(
        await db.select().from(emailEvents).where(eq(emailEvents.accountId, setup.accountId)),
      ).toHaveLength(1);
      expect(await row(message.id)).toMatchObject({ status: "failed" });
      expect(
        await db
          .select()
          .from(activityLogEntries)
          .where(eq(activityLogEntries.accountId, setup.accountId)),
      ).toHaveLength(1);
    });

    it("does not change another email of the same account", async () => {
      const setup = await makeAccount();
      const rejected = await addMessage(setup, "sent");
      const other = await addMessage(setup, "sent");
      await record(setup, rejected.id, "reject");
      expect(await row(other.id)).toMatchObject({ status: "sent", failureCode: null });
    });

    it("gives message_not_found for another account's email, and changes nothing there", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      const message = await addMessage(theirs, "sent");
      const result = await record(mine, message.id, "reject");
      expect(result).toMatchObject({ ok: false, error: { code: "message_not_found" } });
      expect(await row(message.id)).toMatchObject({ status: "sent", failureCode: null });
    });
  });

  describe("a delivery delay", () => {
    it.each(["queued", "sent", "delivered", "bounced", "complained", "failed"] as const)(
      "changes nothing on an email that is %s",
      async (status) => {
        const setup = await makeAccount();
        const message = await addMessage(setup, status);
        const result = await record(setup, message.id, "delivery_delay");
        expect(result).toMatchObject({ ok: true, duplicate: false });
        expect(await row(message.id)).toMatchObject({ status, failureCode: null });
      },
    );

    it("saves the event, writes one log entry and does not suppress", async () => {
      const setup = await makeAccount();
      const message = await addMessage(setup, "sent");
      await record(setup, message.id, "delivery_delay");
      expect(
        await db.select().from(emailEvents).where(eq(emailEvents.accountId, setup.accountId)),
      ).toMatchObject([{ type: "delivery_delay", messageId: message.id }]);
      expect(
        await db
          .select()
          .from(activityLogEntries)
          .where(eq(activityLogEntries.accountId, setup.accountId)),
      ).toMatchObject([{ action: "email.delivery_delay", targetId: message.id }]);
      expect(
        await db.select().from(suppressions).where(eq(suppressions.accountId, setup.accountId)),
      ).toEqual([]);
    });

    it("lets a delivery still follow a delay and move the email to delivered", async () => {
      const setup = await makeAccount();
      const message = await addMessage(setup, "sent");
      await record(setup, message.id, "delivery_delay");
      await record(setup, message.id, "delivered");
      expect(await row(message.id)).toMatchObject({ status: "delivered" });
    });

    it("lets a hard bounce still follow a delay, and suppress", async () => {
      const setup = await makeAccount();
      const message = await addMessage(setup, "sent");
      await record(setup, message.id, "delivery_delay");
      await record(setup, message.id, "hard_bounce");
      expect(await row(message.id)).toMatchObject({ status: "bounced" });
      expect(
        await db.select().from(suppressions).where(eq(suppressions.accountId, setup.accountId)),
      ).toHaveLength(1);
    });

    it("is one event when the same news comes twice", async () => {
      const setup = await makeAccount();
      const message = await addMessage(setup, "sent");
      const first = await record(setup, message.id, "delivery_delay", "same-delay-key");
      const second = await record(setup, message.id, "delivery_delay", "same-delay-key");
      expect(first).toMatchObject({ ok: true, duplicate: false });
      expect(second).toMatchObject({ ok: true, duplicate: true });
    });
  });
});

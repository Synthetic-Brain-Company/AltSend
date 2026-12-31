import {
  accounts,
  activityLogEntries,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  freeMailboxDomains,
  messages,
  streamPauses,
  suppressions,
} from "@altsend/db";
import type { SendRawEmailResult } from "@altsend/email";
import { afterAll, describe, expect, it } from "vitest";
import type { MessageBody } from "./body-store.js";
import {
  assertDeliverMessageConfig,
  type DeliverMessageConfig,
  type DeliverMessageDeps,
  deliverMessage,
  type SendSlotAnswer,
} from "./deliver-message.js";
import { recordEmailEvent } from "./record-email-event.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const config: DeliverMessageConfig = { pausedRetryAfterMs: 60_000, sesRetryAfterMs: 5_000 };
const NOW = new Date("2026-12-22T12:00:00.000Z");
const FREE_DOMAIN = "delivery-free.example.net";

type Fakes = {
  deps: DeliverMessageDeps;
  sent: { mime: string; messageId: string }[];
  slots: string[];
  bodyLookups: string[];
};

// The fakes stand in for R2, the send limiter and SES. A test never calls the real ones.
function makeFakes(
  overrides: {
    body?: MessageBody | null;
    slot?: () => SendSlotAnswer;
    send?: (input: { mime: string; messageId: string }) => Promise<SendRawEmailResult>;
  } = {},
): Fakes {
  const fakes: Fakes = { sent: [], slots: [], bodyLookups: [], deps: undefined as never };
  fakes.deps = {
    now: () => NOW,
    loadBody: async ({ messageId }) => {
      fakes.bodyLookups.push(messageId);
      return overrides.body === undefined ? { text: "Hello from the test." } : overrides.body;
    },
    takeSlot: async (stream) => {
      fakes.slots.push(stream);
      return overrides.slot ? overrides.slot() : { allowed: true };
    },
    send: async (input) => {
      fakes.sent.push(input);
      return overrides.send
        ? overrides.send(input)
        : { ok: true, sesMessageId: `ses-example-${fakes.sent.length}` };
    },
  };
  return fakes;
}

// The body of an email is base64 text after the headers. This reads it back.
function bodyOf(mime: string): string {
  const encoded = mime.split("\r\n\r\n")[1] ?? "";
  return Buffer.from(encoded.replace(/\s+/g, ""), "base64").toString("utf8");
}

const sesError = (
  code: "ses_throttled" | "ses_unavailable" | "ses_network" | "ses_bad_response",
  flags: { retryable: boolean; maybeSent: boolean },
): SendRawEmailResult => ({
  ok: false,
  error: { code, message: "An example error.", ...flags },
});
const sesAuthError = (): SendRawEmailResult => ({
  ok: false,
  error: {
    code: "ses_auth",
    message: "An example error.",
    retryable: false,
    maybeSent: false,
    httpStatus: 403,
  },
});
const sesDefiniteError = (code: "ses_invalid_request" | "ses_rejected"): SendRawEmailResult => ({
  ok: false,
  error: { code, message: "An example error.", retryable: false, maybeSent: false },
});

describe("deliverMessage", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  // Each test gets its own account, so nothing leaks from one test to the next.
  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Delivery ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [verified] = await db
      .insert(domains)
      .values({ accountId: account.id, name: "verified.example.com", status: "verified" })
      .returning();
    const [pending] = await db
      .insert(domains)
      .values({ accountId: account.id, name: "pending.example.com", status: "pending" })
      .returning();
    if (!verified || !pending) throw new Error("Setup failed.");
    return { accountId: account.id, verifiedDomainId: verified.id, pendingDomainId: pending.id };
  }
  type Setup = Awaited<ReturnType<typeof makeAccount>>;

  // Puts one queued message in the table, the way `sendTransactional` leaves it.
  async function queue(
    setup: Setup,
    overrides: {
      to?: string;
      domainId?: string;
      fromAddress?: string;
      fromName?: string | null;
      replyTo?: string;
      subject?: string;
      status?: "queued" | "sent" | "delivered" | "bounced" | "complained" | "failed";
      stream?: "transactional" | "marketing";
      sendingStartedAt?: Date;
    } = {},
  ) {
    const to = overrides.to ?? `person${++counter}@example.org`;
    await db
      .insert(contacts)
      .values({ accountId: setup.accountId, email: to })
      .onConflictDoNothing();
    const [contact] = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(eq(contacts.email, to));
    // The same address can be in two accounts, so read the one in this account.
    const rows = await db
      .select({ id: contacts.id, accountId: contacts.accountId })
      .from(contacts)
      .where(eq(contacts.email, to));
    const mine = rows.find((row) => row.accountId === setup.accountId) ?? contact;
    if (!mine) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        accountId: setup.accountId,
        domainId: overrides.domainId ?? setup.verifiedDomainId,
        contactId: mine.id,
        stream: overrides.stream ?? "transactional",
        fromAddress: overrides.fromAddress ?? "hello@verified.example.com",
        fromName: overrides.fromName === undefined ? "Example Team" : overrides.fromName,
        ...(overrides.replyTo === undefined ? {} : { replyTo: overrides.replyTo }),
        subject: overrides.subject ?? "Example subject",
        status: overrides.status ?? "queued",
        ...(overrides.sendingStartedAt === undefined
          ? {}
          : { sendingStartedAt: overrides.sendingStartedAt }),
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    return { id: message.id, to };
  }

  const rowOf = async (id: string) => {
    const [row] = await db.select().from(messages).where(eq(messages.id, id));
    if (!row) throw new Error("The message is gone.");
    return row;
  };
  const activityFor = (messageId: string) =>
    db.select().from(activityLogEntries).where(eq(activityLogEntries.targetId, messageId));

  afterAll(async () => {
    // Remove only the rows these tests made, children first.
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await db.delete(freeMailboxDomains).where(eq(freeMailboxDomains.domain, FREE_DOMAIN));
    await close();
  });

  describe("a good message", () => {
    it("builds the email, sends it once, and records the SES ID", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      const fakes = makeFakes();

      const result = await deliverMessage(db, fakes.deps, config, {
        accountId: setup.accountId,
        messageId: message.id,
      });

      expect(result).toEqual({ outcome: "sent", sesMessageId: "ses-example-1" });
      expect(fakes.sent).toHaveLength(1);
      const email = fakes.sent[0];
      expect(email?.messageId).toBe(message.id);
      expect(email?.mime).toContain("From: Example Team <hello@verified.example.com>");
      expect(email?.mime).toContain(`To: ${message.to}`);
      expect(email?.mime).toContain("Subject: Example subject");
      expect(bodyOf(email?.mime ?? "")).toBe("Hello from the test.");
      expect(email?.mime).toContain(message.id);
      expect(email?.mime).toContain("Date: Tue, 22 Dec 2026 12:00:00 +0000");
      // Only a transactional slot was asked for.
      expect(fakes.slots).toEqual(["transactional"]);

      const row = await rowOf(message.id);
      expect(row).toMatchObject({
        status: "sent",
        sesMessageId: "ses-example-1",
        failureCode: null,
      });
      expect(row.sentAt?.toISOString()).toBe(NOW.toISOString());
      expect(row.sendingStartedAt?.toISOString()).toBe(NOW.toISOString());
    });

    it("adds a Reply-To header when the message has a reply-to, and none when it has not (D-134)", async () => {
      const setup = await makeAccount();
      const withReply = await queue(setup, { replyTo: "help@example.com" });
      const without = await queue(setup);
      const fakes = makeFakes();
      for (const message of [withReply, without]) {
        await deliverMessage(db, fakes.deps, config, {
          accountId: setup.accountId,
          messageId: message.id,
        });
      }
      expect(fakes.sent).toHaveLength(2);
      expect(fakes.sent[0]?.mime).toContain("\r\nReply-To: help@example.com\r\n");
      expect(fakes.sent[1]?.mime).not.toContain("Reply-To:");
    });

    it("writes the plain address when the message has no from name", async () => {
      const setup = await makeAccount();
      const message = await queue(setup, { fromName: null });
      const fakes = makeFakes();
      await deliverMessage(db, fakes.deps, config, {
        accountId: setup.accountId,
        messageId: message.id,
      });
      expect(fakes.sent[0]?.mime).toContain("From: hello@verified.example.com");
    });

    it("sends a body that has only html", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      const fakes = makeFakes({ body: { html: "<p>Hello html</p>" } });
      const result = await deliverMessage(db, fakes.deps, config, {
        accountId: setup.accountId,
        messageId: message.id,
      });
      expect(result.outcome).toBe("sent");
      expect(bodyOf(fakes.sent[0]?.mime ?? "")).toBe("<p>Hello html</p>");
    });

    it("logs the send by message ID, with no address and no body text", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      await deliverMessage(db, makeFakes().deps, config, {
        accountId: setup.accountId,
        messageId: message.id,
      });
      const entries = await activityFor(message.id);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        action: "message.sent",
        actorType: "system",
        targetType: "message",
      });
      const text = JSON.stringify(entries);
      expect(text).not.toContain(message.to);
      expect(text).not.toContain("Hello from the test.");
      expect(text).not.toContain("hello@verified.example.com");
    });
  });

  describe("an email is sent once", () => {
    it("does not send a message again when the queue hands it over a second time", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      const fakes = makeFakes();
      const input = { accountId: setup.accountId, messageId: message.id };
      expect((await deliverMessage(db, fakes.deps, config, input)).outcome).toBe("sent");
      expect(await deliverMessage(db, fakes.deps, config, input)).toEqual({
        outcome: "skipped",
        reason: "not_queued",
      });
      expect(fakes.sent).toHaveLength(1);
    });

    it("sends once when many workers get the same message at the same moment", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      const fakes = makeFakes();
      const input = { accountId: setup.accountId, messageId: message.id };
      const results = await Promise.all(
        Array.from({ length: 8 }, () => deliverMessage(db, fakes.deps, config, input)),
      );
      expect(fakes.sent).toHaveLength(1);
      expect(results.filter((r) => r.outcome === "sent")).toHaveLength(1);
      for (const result of results.filter((r) => r.outcome !== "sent")) {
        expect(result.outcome).toBe("skipped");
      }
      expect(
        (await activityFor(message.id)).filter((e) => e.action === "message.sent"),
      ).toHaveLength(1);
    });

    it("does not send again after a crash that came after the call to SES began", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      const input = { accountId: setup.accountId, messageId: message.id };
      const crashing = makeFakes({
        send: async () => {
          throw new Error("The worker stopped.");
        },
      });
      await expect(deliverMessage(db, crashing.deps, config, input)).rejects.toThrow(
        "The worker stopped.",
      );
      // The claim was saved before the call, so it is still there.
      expect((await rowOf(message.id)).sendingStartedAt).not.toBeNull();

      const later = makeFakes();
      expect(await deliverMessage(db, later.deps, config, input)).toEqual({
        outcome: "skipped",
        reason: "already_started",
      });
      expect(later.sent).toHaveLength(0);
    });

    it("does not send a message that someone else already started", async () => {
      const setup = await makeAccount();
      const message = await queue(setup, { sendingStartedAt: NOW });
      const fakes = makeFakes();
      expect(
        await deliverMessage(db, fakes.deps, config, {
          accountId: setup.accountId,
          messageId: message.id,
        }),
      ).toEqual({ outcome: "skipped", reason: "already_started" });
      expect(fakes.sent).toHaveLength(0);
      expect(fakes.slots).toHaveLength(0);
    });

    it("does not mark a message failed when another worker claimed it while this one was working", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      const fakes = makeFakes();
      // The body is read after the first look at the row. In that gap, another worker
      // claims the message. This worker then finds the body missing and wants to fail it.
      fakes.deps.loadBody = async () => {
        await db.update(messages).set({ sendingStartedAt: NOW }).where(eq(messages.id, message.id));
        return null;
      };
      expect(
        await deliverMessage(db, fakes.deps, config, {
          accountId: setup.accountId,
          messageId: message.id,
        }),
      ).toEqual({ outcome: "skipped", reason: "already_started" });
      expect(await rowOf(message.id)).toMatchObject({ status: "queued", failureCode: null });
      expect(await activityFor(message.id)).toHaveLength(0);
    });

    it.each(["sent", "delivered", "bounced", "complained", "failed"] as const)(
      "does nothing for a message that is already %s",
      async (status) => {
        const setup = await makeAccount();
        const message = await queue(setup, { status });
        const fakes = makeFakes();
        expect(
          await deliverMessage(db, fakes.deps, config, {
            accountId: setup.accountId,
            messageId: message.id,
          }),
        ).toEqual({ outcome: "skipped", reason: "not_queued" });
        expect(fakes.sent).toHaveLength(0);
        expect(fakes.slots).toHaveLength(0);
        expect((await rowOf(message.id)).status).toBe(status);
      },
    );
  });

  describe("tenant isolation and stream", () => {
    it("treats a message that does not exist as not found", async () => {
      const setup = await makeAccount();
      const fakes = makeFakes();
      expect(
        await deliverMessage(db, fakes.deps, config, {
          accountId: setup.accountId,
          messageId: "msg_doesnotexist000000000000",
        }),
      ).toEqual({ outcome: "skipped", reason: "not_found" });
      expect(fakes.sent).toHaveLength(0);
    });

    it("treats another account's message as not found, and leaves it alone", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      const message = await queue(theirs);
      const fakes = makeFakes();
      expect(
        await deliverMessage(db, fakes.deps, config, {
          accountId: mine.accountId,
          messageId: message.id,
        }),
      ).toEqual({ outcome: "skipped", reason: "not_found" });
      expect(fakes.sent).toHaveLength(0);
      expect(fakes.slots).toHaveLength(0);
      expect(fakes.bodyLookups).toHaveLength(0);
      expect(await rowOf(message.id)).toMatchObject({ status: "queued", sendingStartedAt: null });
    });

    it("leaves a marketing message untouched", async () => {
      const setup = await makeAccount();
      const message = await queue(setup, { stream: "marketing" });
      const fakes = makeFakes();
      expect(
        await deliverMessage(db, fakes.deps, config, {
          accountId: setup.accountId,
          messageId: message.id,
        }),
      ).toEqual({ outcome: "skipped", reason: "unsupported_stream" });
      expect(fakes.sent).toHaveLength(0);
      expect(fakes.slots).toHaveLength(0);
      expect(await rowOf(message.id)).toMatchObject({ status: "queued", sendingStartedAt: null });
    });
  });

  describe("the checks that can stop a message", () => {
    it("fails a message to an address that is suppressed for all mail, and sends nothing", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      await db
        .insert(suppressions)
        .values({ accountId: setup.accountId, email: message.to, reason: "bounce", scope: "all" });
      const fakes = makeFakes();
      const result = await deliverMessage(db, fakes.deps, config, {
        accountId: setup.accountId,
        messageId: message.id,
      });
      expect(result).toEqual({ outcome: "failed", code: "recipient_suppressed" });
      expect(fakes.sent).toHaveLength(0);
      expect(fakes.slots).toHaveLength(0);
      expect(await rowOf(message.id)).toMatchObject({
        status: "failed",
        failureCode: "recipient_suppressed",
        sendingStartedAt: null,
      });
      const entries = await activityFor(message.id);
      expect(entries.map((e) => e.action)).toEqual(["message.failed"]);
      expect(JSON.stringify(entries)).not.toContain(message.to);
    });

    it("still sends to an address that only unsubscribed, because that blocks marketing only", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      await db.insert(suppressions).values({
        accountId: setup.accountId,
        email: message.to,
        reason: "unsubscribe",
        scope: "marketing",
      });
      const fakes = makeFakes();
      const result = await deliverMessage(db, fakes.deps, config, {
        accountId: setup.accountId,
        messageId: message.id,
      });
      expect(result.outcome).toBe("sent");
    });

    it("does not let another account's suppression stop this account's message", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      const message = await queue(mine);
      await db
        .insert(suppressions)
        .values({ accountId: theirs.accountId, email: message.to, reason: "bounce", scope: "all" });
      const result = await deliverMessage(db, makeFakes().deps, config, {
        accountId: mine.accountId,
        messageId: message.id,
      });
      expect(result.outcome).toBe("sent");
    });

    it("fails a message from a domain that is not verified", async () => {
      const setup = await makeAccount();
      const message = await queue(setup, {
        domainId: setup.pendingDomainId,
        fromAddress: "hello@pending.example.com",
      });
      const fakes = makeFakes();
      const result = await deliverMessage(db, fakes.deps, config, {
        accountId: setup.accountId,
        messageId: message.id,
      });
      expect(result).toEqual({ outcome: "failed", code: "sender_domain_not_verified" });
      expect(fakes.sent).toHaveLength(0);
      expect(fakes.slots).toHaveLength(0);
    });

    it("fails a message when its sender's domain has joined the free-mailbox list since", async () => {
      const setup = await makeAccount();
      const [free] = await db
        .insert(domains)
        .values({ accountId: setup.accountId, name: FREE_DOMAIN, status: "verified" })
        .returning();
      if (!free) throw new Error("Setup failed.");
      const options = { domainId: free.id, fromAddress: `hello@${FREE_DOMAIN}` };
      const before = await queue(setup, options);
      const after = await queue(setup, options);
      const fakes = makeFakes();

      expect(
        (
          await deliverMessage(db, fakes.deps, config, {
            accountId: setup.accountId,
            messageId: before.id,
          })
        ).outcome,
      ).toBe("sent");

      await db.insert(freeMailboxDomains).values({ domain: FREE_DOMAIN });
      try {
        expect(
          await deliverMessage(db, fakes.deps, config, {
            accountId: setup.accountId,
            messageId: after.id,
          }),
        ).toEqual({ outcome: "failed", code: "sender_domain_not_allowed" });
      } finally {
        await db.delete(freeMailboxDomains).where(eq(freeMailboxDomains.domain, FREE_DOMAIN));
      }
      expect(fakes.sent).toHaveLength(1);
    });
  });

  describe("a paused stream (hard rule 3)", () => {
    it("holds a transactional message while the transactional stream is paused, and takes no slot", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      await db
        .insert(streamPauses)
        .values({ accountId: setup.accountId, stream: "transactional", reason: "bounce_rate" });
      const fakes = makeFakes();
      const result = await deliverMessage(db, fakes.deps, config, {
        accountId: setup.accountId,
        messageId: message.id,
      });
      expect(result).toEqual({ outcome: "retry", reason: "stream_paused", retryAfterMs: 60_000 });
      expect(fakes.sent).toHaveLength(0);
      expect(fakes.slots).toHaveLength(0);
      expect(await rowOf(message.id)).toMatchObject({ status: "queued", sendingStartedAt: null });
    });

    it("never holds a transactional message because the marketing stream is paused", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      await db
        .insert(streamPauses)
        .values({ accountId: setup.accountId, stream: "marketing", reason: "complaint_rate" });
      const result = await deliverMessage(db, makeFakes().deps, config, {
        accountId: setup.accountId,
        messageId: message.id,
      });
      expect(result.outcome).toBe("sent");
    });

    it("sends the held message once the pause is lifted", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      const [pause] = await db
        .insert(streamPauses)
        .values({ accountId: setup.accountId, stream: "transactional", reason: "ses_block" })
        .returning();
      if (!pause) throw new Error("Setup failed.");
      const input = { accountId: setup.accountId, messageId: message.id };
      const fakes = makeFakes();
      expect((await deliverMessage(db, fakes.deps, config, input)).outcome).toBe("retry");

      await db.update(streamPauses).set({ liftedAt: NOW }).where(eq(streamPauses.id, pause.id));
      expect((await deliverMessage(db, fakes.deps, config, input)).outcome).toBe("sent");
      expect(fakes.sent).toHaveLength(1);
    });

    it("does not let another account's pause hold this account's message", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      const message = await queue(mine);
      await db
        .insert(streamPauses)
        .values({ accountId: theirs.accountId, stream: "transactional", reason: "bounce_rate" });
      const result = await deliverMessage(db, makeFakes().deps, config, {
        accountId: mine.accountId,
        messageId: message.id,
      });
      expect(result.outcome).toBe("sent");
    });
  });

  describe("the body and the email", () => {
    it("fails a message that has no body, and sends nothing", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      const fakes = makeFakes({ body: null });
      expect(
        await deliverMessage(db, fakes.deps, config, {
          accountId: setup.accountId,
          messageId: message.id,
        }),
      ).toEqual({ outcome: "failed", code: "body_missing" });
      expect(fakes.sent).toHaveLength(0);
      expect(fakes.slots).toHaveLength(0);
      expect(await rowOf(message.id)).toMatchObject({
        status: "failed",
        failureCode: "body_missing",
      });
    });

    it("fails a message whose body has no text and no html", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      const fakes = makeFakes({ body: {} });
      expect(
        await deliverMessage(db, fakes.deps, config, {
          accountId: setup.accountId,
          messageId: message.id,
        }),
      ).toEqual({ outcome: "failed", code: "mime_empty_body" });
      expect(fakes.sent).toHaveLength(0);
    });

    it("refuses a subject with a line break, so no header can be added", async () => {
      const setup = await makeAccount();
      const message = await queue(setup, {
        subject: "Hello\r\nBcc: other@example.org",
      });
      const fakes = makeFakes();
      expect(
        await deliverMessage(db, fakes.deps, config, {
          accountId: setup.accountId,
          messageId: message.id,
        }),
      ).toEqual({ outcome: "failed", code: "mime_invalid_subject" });
      expect(fakes.sent).toHaveLength(0);
    });
  });

  describe("the send limiter", () => {
    it.each([
      ["rate", 1_500],
      ["marketing_daily_cap", 40_000],
    ] as const)(
      "holds the message when the limiter says wait (%s), and writes nothing",
      async (reason, retryAfterMs) => {
        const setup = await makeAccount();
        const message = await queue(setup);
        const fakes = makeFakes({ slot: () => ({ allowed: false, reason, retryAfterMs }) });
        expect(
          await deliverMessage(db, fakes.deps, config, {
            accountId: setup.accountId,
            messageId: message.id,
          }),
        ).toEqual({ outcome: "retry", reason, retryAfterMs });
        expect(fakes.sent).toHaveLength(0);
        expect(await rowOf(message.id)).toMatchObject({ status: "queued", sendingStartedAt: null });
        expect(await activityFor(message.id)).toHaveLength(0);
      },
    );

    it("sends the message on a later try, once the limiter gives a slot", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      let allowed = false;
      const fakes = makeFakes({
        slot: () =>
          allowed ? { allowed: true } : { allowed: false, reason: "rate", retryAfterMs: 1 },
      });
      const input = { accountId: setup.accountId, messageId: message.id };
      expect((await deliverMessage(db, fakes.deps, config, input)).outcome).toBe("retry");
      allowed = true;
      expect((await deliverMessage(db, fakes.deps, config, input)).outcome).toBe("sent");
      expect(fakes.sent).toHaveLength(1);
    });
  });

  describe("what SES says", () => {
    it("gives the claim back when SES says to slow down, so a later try can send", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      let answer: SendRawEmailResult = sesError("ses_throttled", {
        retryable: true,
        maybeSent: false,
      });
      const fakes = makeFakes({ send: async () => answer });
      const input = { accountId: setup.accountId, messageId: message.id };

      expect(await deliverMessage(db, fakes.deps, config, input)).toEqual({
        outcome: "retry",
        reason: "ses_throttled",
        retryAfterMs: 5_000,
      });
      expect(await rowOf(message.id)).toMatchObject({ status: "queued", sendingStartedAt: null });

      answer = { ok: true, sesMessageId: "ses-example-later" };
      expect(await deliverMessage(db, fakes.deps, config, input)).toEqual({
        outcome: "sent",
        sesMessageId: "ses-example-later",
      });
      expect(fakes.sent).toHaveLength(2);
    });

    it("holds the message when SES refuses our key, and sends it once the key works (D-033)", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      let answer: SendRawEmailResult = sesAuthError();
      const fakes = makeFakes({ send: async () => answer });
      const input = { accountId: setup.accountId, messageId: message.id };

      expect(await deliverMessage(db, fakes.deps, config, input)).toEqual({
        outcome: "retry",
        reason: "ses_auth",
        retryAfterMs: 5_000,
      });
      // Not failed, and the claim is given back. Nothing is logged for a hold.
      expect(await rowOf(message.id)).toMatchObject({
        status: "queued",
        sendingStartedAt: null,
        failureCode: null,
        sesMessageId: null,
      });
      expect(await activityFor(message.id)).toHaveLength(0);

      // The same answer again changes nothing, however often it comes.
      expect((await deliverMessage(db, fakes.deps, config, input)).outcome).toBe("retry");
      expect(await rowOf(message.id)).toMatchObject({ status: "queued", failureCode: null });

      answer = { ok: true, sesMessageId: "ses-example-after-fix" };
      expect(await deliverMessage(db, fakes.deps, config, input)).toEqual({
        outcome: "sent",
        sesMessageId: "ses-example-after-fix",
      });
      expect(await rowOf(message.id)).toMatchObject({
        status: "sent",
        sesMessageId: "ses-example-after-fix",
      });
    });

    it("keeps the claim of a message that a delivery event already moved on, when SES refuses our key", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      // The event arrives while our call to SES is still open, so the status is no longer "queued".
      const fakes = makeFakes({
        send: async ({ messageId }) => {
          await recordEmailEvent(db, {
            accountId: setup.accountId,
            messageId,
            type: "delivered",
            sourceEventId: `auth-${messageId}`,
            occurredAt: NOW,
          });
          return sesAuthError();
        },
      });
      await deliverMessage(db, fakes.deps, config, {
        accountId: setup.accountId,
        messageId: message.id,
      });
      const row = await rowOf(message.id);
      expect(row.status).toBe("delivered");
      expect(row.sendingStartedAt).not.toBeNull();
    });

    it("never fails a message because SES refused our key, for any number of messages", async () => {
      const setup = await makeAccount();
      const fakes = makeFakes({ send: async () => sesAuthError() });
      for (let i = 0; i < 3; i += 1) {
        const message = await queue(setup);
        const result = await deliverMessage(db, fakes.deps, config, {
          accountId: setup.accountId,
          messageId: message.id,
        });
        expect(result.outcome).toBe("retry");
        expect(await rowOf(message.id)).toMatchObject({ status: "queued", failureCode: null });
      }
    });

    it.each(["ses_invalid_request", "ses_rejected"] as const)(
      "fails the message when SES answers %s, and does not try again",
      async (code) => {
        const setup = await makeAccount();
        const message = await queue(setup);
        const fakes = makeFakes({ send: async () => sesDefiniteError(code) });
        const input = { accountId: setup.accountId, messageId: message.id };
        expect(await deliverMessage(db, fakes.deps, config, input)).toEqual({
          outcome: "failed",
          code,
        });
        expect(await rowOf(message.id)).toMatchObject({ status: "failed", failureCode: code });
        expect(await deliverMessage(db, fakes.deps, config, input)).toEqual({
          outcome: "skipped",
          reason: "not_queued",
        });
        expect(fakes.sent).toHaveLength(1);
      },
    );

    it.each([
      ["a dropped connection", sesError("ses_network", { retryable: true, maybeSent: true })],
      ["a server error", sesError("ses_unavailable", { retryable: true, maybeSent: true })],
      [
        "an answer we cannot read",
        sesError("ses_bad_response", { retryable: false, maybeSent: true }),
      ],
    ])(
      "does not send again after %s, because SES may have taken the email",
      async (_name, answer) => {
        const setup = await makeAccount();
        const message = await queue(setup);
        const fakes = makeFakes({ send: async () => answer });
        const input = { accountId: setup.accountId, messageId: message.id };
        expect(await deliverMessage(db, fakes.deps, config, input)).toEqual({
          outcome: "failed",
          code: "outcome_unknown",
        });
        expect(await rowOf(message.id)).toMatchObject({
          status: "failed",
          failureCode: "outcome_unknown",
        });
        expect(await deliverMessage(db, fakes.deps, config, input)).toEqual({
          outcome: "skipped",
          reason: "not_queued",
        });
        expect(fakes.sent).toHaveLength(1);
      },
    );

    it("lets a delivery event correct a message that was marked outcome_unknown", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      const fakes = makeFakes({
        send: async () => sesError("ses_network", { retryable: true, maybeSent: true }),
      });
      await deliverMessage(db, fakes.deps, config, {
        accountId: setup.accountId,
        messageId: message.id,
      });
      expect((await rowOf(message.id)).status).toBe("failed");

      await recordEmailEvent(db, {
        accountId: setup.accountId,
        messageId: message.id,
        type: "delivered",
        sourceEventId: `event-${message.id}`,
        occurredAt: NOW,
      });
      expect((await rowOf(message.id)).status).toBe("delivered");
    });

    it("keeps a status that a delivery event already moved up, but still saves the SES ID", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      // The event arrives while our call to SES is still open, before we record the answer.
      const fakes = makeFakes({
        send: async ({ messageId }) => {
          await recordEmailEvent(db, {
            accountId: setup.accountId,
            messageId,
            type: "delivered",
            sourceEventId: `early-${messageId}`,
            occurredAt: NOW,
          });
          return { ok: true, sesMessageId: "ses-example-early" };
        },
      });
      await deliverMessage(db, fakes.deps, config, {
        accountId: setup.accountId,
        messageId: message.id,
      });
      const row = await rowOf(message.id);
      expect(row.status).toBe("delivered");
      expect(row.sesMessageId).toBe("ses-example-early");
      expect(row.sentAt).not.toBeNull();
    });

    it("logs a failure by message ID, with no address", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      const fakes = makeFakes({ send: async () => sesDefiniteError("ses_rejected") });
      await deliverMessage(db, fakes.deps, config, {
        accountId: setup.accountId,
        messageId: message.id,
      });
      const entries = await activityFor(message.id);
      expect(entries.map((e) => e.action)).toEqual(["message.failed"]);
      expect(JSON.stringify(entries)).not.toContain(message.to);
    });
  });

  describe("results never hold personal data", () => {
    it("holds no address in a failed or held result", async () => {
      const setup = await makeAccount();
      const failedMessage = await queue(setup, { subject: "Secret subject line" });
      await db.insert(suppressions).values({
        accountId: setup.accountId,
        email: failedMessage.to,
        reason: "manual",
        scope: "all",
      });
      const heldMessage = await queue(setup);
      const fakes = makeFakes({
        slot: () => ({ allowed: false, reason: "rate", retryAfterMs: 10 }),
      });
      const results = [
        await deliverMessage(db, fakes.deps, config, {
          accountId: setup.accountId,
          messageId: failedMessage.id,
        }),
        await deliverMessage(db, fakes.deps, config, {
          accountId: setup.accountId,
          messageId: heldMessage.id,
        }),
      ];
      const text = JSON.stringify(results);
      expect(text).not.toContain(failedMessage.to);
      expect(text).not.toContain(heldMessage.to);
      expect(text).not.toContain("Secret subject line");
    });
  });

  describe("the settings", () => {
    it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])("refuses a wait of %s", (value) => {
      expect(() =>
        assertDeliverMessageConfig({ pausedRetryAfterMs: value, sesRetryAfterMs: 1 }),
      ).toThrow("pausedRetryAfterMs must be a whole number above 0.");
      expect(() =>
        assertDeliverMessageConfig({ pausedRetryAfterMs: 1, sesRetryAfterMs: value }),
      ).toThrow("sesRetryAfterMs must be a whole number above 0.");
    });

    it("stops before it reads anything when a setting is bad", async () => {
      const fakes = makeFakes();
      await expect(
        deliverMessage(
          db,
          fakes.deps,
          { pausedRetryAfterMs: 0, sesRetryAfterMs: 1 },
          { accountId: "acc_example", messageId: "msg_example" },
        ),
      ).rejects.toThrow("pausedRetryAfterMs must be a whole number above 0.");
      expect(fakes.bodyLookups).toHaveLength(0);
    });
  });
});

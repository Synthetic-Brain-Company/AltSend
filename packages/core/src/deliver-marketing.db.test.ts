import {
  accounts,
  activityLogEntries,
  broadcasts,
  contacts,
  createDb,
  domains,
  eq,
  freeMailboxDomains,
  messages,
  senderIdentities,
  streamPauses,
  suppressions,
} from "@altsend/db";
import type { SendRawEmailResult } from "@altsend/email";
import { afterAll, describe, expect, it } from "vitest";
import { type DeliverMarketingDeps, deliverMarketingMessage } from "./deliver-marketing.js";
import type { DeliverMessageConfig, SendSlotAnswer } from "./deliver-message.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const config: DeliverMessageConfig = {
  pausedRetryAfterMs: 60_000,
  sesRetryAfterMs: 5_000,
  sesBlockErrorTypes: ["AccountSuspendedException"],
};
const NOW = new Date("2026-12-29T12:00:00.000Z");
const FREE_DOMAIN = "delivery-marketing-free.example.net";
const TEXT = "Hello. Here is the news.";

type Fakes = {
  deps: DeliverMarketingDeps;
  sent: { mime: string; messageId: string }[];
  slots: string[];
  links: string[];
};

// The fakes stand in for the limiter, SES and the secret. A test never calls the real ones.
function makeFakes(
  overrides: {
    slot?: () => SendSlotAnswer;
    send?: (input: { mime: string; messageId: string }) => Promise<SendRawEmailResult>;
    link?: (messageId: string) => Promise<string>;
  } = {},
): Fakes {
  const fakes: Fakes = { sent: [], slots: [], links: [], deps: undefined as never };
  fakes.deps = {
    now: () => NOW,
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
    unsubscribeUrl: async (messageId) => {
      fakes.links.push(messageId);
      return overrides.link
        ? overrides.link(messageId)
        : `https://links.example.com/unsubscribe/${messageId}.signature`;
    },
  };
  return fakes;
}

const bodyOf = (mime: string): string => {
  const encoded = mime.split("\r\n\r\n")[1] ?? "";
  return Buffer.from(encoded.replace(/\s+/g, ""), "base64").toString("utf8");
};

const sesError = (
  code: "ses_throttled" | "ses_unavailable" | "ses_network" | "ses_bad_response",
  flags: { retryable: boolean; maybeSent: boolean },
): SendRawEmailResult => ({
  ok: false,
  error: { code, message: "An example error.", ...flags },
});

describe("deliverMarketingMessage", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  let contactCounter = 0;
  const run = Math.random().toString(36).slice(2, 10);

  async function setup(options: { domainStatus?: "verified" | "pending"; html?: string } = {}) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Marketing Delivery ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `dm${counter}-${run}.example.com`,
        status: options.domainStatus ?? "verified",
      })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId: account.id,
        domainId: domain.id,
        fromEmail: `news@${domain.name}`,
        fromName: "Example News",
      })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    const [broadcast] = await db
      .insert(broadcasts)
      .values({
        accountId: account.id,
        name: "December news",
        senderId: sender.id,
        subject: "What is new in December",
        bodyText: TEXT,
        bodyHtml: options.html ?? null,
        status: "sending",
      })
      .returning();
    if (!broadcast) throw new Error("Setup failed.");
    return { accountId: account.id, domain, sender, broadcast };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  // One saved email of a broadcast, the way a broadcast send leaves it.
  async function email(
    s: Setup,
    options: {
      status?: "subscribed" | "unsubscribed" | "never_subscribed";
      message?: Partial<typeof messages.$inferInsert>;
    } = {},
  ) {
    const [contact] = await db
      .insert(contacts)
      .values({
        accountId: s.accountId,
        email: `m${++contactCounter}-${run}@example.org`,
        subscriptionStatus: options.status ?? "subscribed",
      })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        accountId: s.accountId,
        domainId: s.domain.id,
        contactId: contact.id,
        stream: "marketing",
        fromAddress: s.sender.fromEmail,
        fromName: "Example News",
        subject: s.broadcast.subject,
        broadcastId: s.broadcast.id,
        ...options.message,
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    return { message, contact };
  }

  const deliver = (fakes: Fakes, s: Setup, messageId: string, accountId = s.accountId) =>
    deliverMarketingMessage(db, fakes.deps, config, { accountId, messageId });
  const rowOf = async (id: string) =>
    (await db.select().from(messages).where(eq(messages.id, id)))[0];

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(broadcasts).where(eq(broadcasts.accountId, id));
      await db.delete(senderIdentities).where(eq(senderIdentities.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  describe("a good delivery", () => {
    it("sends the words of the broadcast, with the unsubscribe headers, and records it", async () => {
      const s = await setup();
      const { message, contact } = await email(s);
      const fakes = makeFakes();
      const result = await deliver(fakes, s, message.id);
      expect(result).toEqual({ outcome: "sent", sesMessageId: "ses-example-1" });

      expect(fakes.sent).toHaveLength(1);
      const mime = fakes.sent[0]?.mime ?? "";
      expect(fakes.sent[0]?.messageId).toBe(message.id);
      expect(mime).toContain(`To: ${contact.email}`);
      // The display name of the sender identity, and the time from the clock the job was given.
      expect(mime).toContain("From: Example News <news@");
      expect(mime).toContain("Date: Tue, 29 Dec 2026 12:00:00 +0000");
      expect(mime).toContain("List-Unsubscribe: <https://links.example.com/unsubscribe/");
      expect(mime).toContain("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
      expect(mime).toContain(`unsubscribe/${message.id}.signature`);
      // The words, then the visible footer with the same link as the header (D-120).
      expect(bodyOf(mime)).toBe(
        `${TEXT}\n\n--\nYou get this email because you agreed to hear from the sender.\nUnsubscribe: https://links.example.com/unsubscribe/${message.id}.signature\n`,
      );
      expect(fakes.slots).toEqual(["marketing"]);
      expect(fakes.links).toEqual([message.id]);

      const row = await rowOf(message.id);
      expect(row).toMatchObject({
        status: "sent",
        sesMessageId: "ses-example-1",
        sentAt: NOW,
        failureCode: null,
      });
      expect(row?.sendingStartedAt).toEqual(NOW);
    });

    it("puts the unsubscribe link in the HTML part too, and keeps the saved broadcast as it was", async () => {
      const s = await setup({ html: "<html><body><p>Hello</p></body></html>" });
      const { message } = await email(s);
      const fakes = makeFakes();
      expect(await deliver(fakes, s, message.id)).toMatchObject({ outcome: "sent" });
      const mime = fakes.sent[0]?.mime ?? "";
      const parts = mime.split(/--=_altsend_[A-Za-z0-9_]+(?:--)?\r\n/).slice(1);
      const decode = (part: string) =>
        Buffer.from((part.split("\r\n\r\n")[1] ?? "").replace(/\s+/g, ""), "base64").toString(
          "utf8",
        );
      const html = decode(parts[1] ?? "");
      const link = `https://links.example.com/unsubscribe/${message.id}.signature`;
      expect(html).toContain(`<a href="${link}">Unsubscribe</a>`);
      // The footer is inside the body tag, before it closes.
      expect(html.indexOf("Unsubscribe</a>")).toBeLessThan(html.indexOf("</body>"));
      expect(html.startsWith("<html><body><p>Hello</p>")).toBe(true);
      expect(decode(parts[0] ?? "")).toContain(`Unsubscribe: ${link}`);
      // The footer is never saved in the broadcast.
      const [saved] = await db.select().from(broadcasts).where(eq(broadcasts.id, s.broadcast.id));
      expect(saved?.bodyText).toBe(TEXT);
      expect(saved?.bodyHtml).toBe("<html><body><p>Hello</p></body></html>");
    });

    describe("tracking (D-136)", () => {
      const htmlOf = (mime: string) => {
        const parts = mime.split(/--=_altsend_[A-Za-z0-9_]+(?:--)?\r\n/).slice(1);
        return Buffer.from(
          ((parts[1] ?? "").split("\r\n\r\n")[1] ?? "").replace(/\s+/g, ""),
          "base64",
        ).toString("utf8");
      };
      const SOURCE = '<html><body><a href="https://shop.example.org/a">Shop</a></body></html>';

      it("sends the HTML as it was when no tracking is given", async () => {
        const s = await setup({ html: SOURCE });
        const { message } = await email(s);
        const fakes = makeFakes();
        expect(await deliver(fakes, s, message.id)).toMatchObject({ outcome: "sent" });
        const html = htmlOf(fakes.sent[0]?.mime ?? "");
        expect(html).toContain('href="https://shop.example.org/a"');
        expect(html).not.toContain("/t/o/");
      });

      it("sends the HTML that the tracking function gives, and the unsubscribe link after it", async () => {
        const s = await setup({ html: SOURCE });
        const { message } = await email(s);
        const fakes = makeFakes();
        const calls: string[] = [];
        fakes.deps.trackHtml = async (messageId, html) => {
          calls.push(messageId);
          return html.replace("https://shop.example.org/a", "https://links.example.com/t/c/x");
        };
        expect(await deliver(fakes, s, message.id)).toMatchObject({ outcome: "sent" });
        expect(calls).toEqual([message.id]);
        const html = htmlOf(fakes.sent[0]?.mime ?? "");
        expect(html).toContain('href="https://links.example.com/t/c/x"');
        // The footer link is added after tracking, so it is as it was made.
        expect(html).toContain(
          `<a href="https://links.example.com/unsubscribe/${message.id}.signature">`,
        );
        // The saved broadcast is not changed.
        const [saved] = await db.select().from(broadcasts).where(eq(broadcasts.id, s.broadcast.id));
        expect(saved?.bodyHtml).toBe(SOURCE);
      });

      it("gives the tracking function the HTML after the placeholders are filled", async () => {
        const s = await setup({ html: "<html><body><p>Hello {{firstName}}</p></body></html>" });
        const { message, contact } = await email(s);
        await db.update(contacts).set({ firstName: "Asha" }).where(eq(contacts.id, contact.id));
        const fakes = makeFakes();
        const seen: string[] = [];
        fakes.deps.trackHtml = async (_id, html) => {
          seen.push(html);
          return html;
        };
        expect(await deliver(fakes, s, message.id)).toMatchObject({ outcome: "sent" });
        expect(seen).toEqual(["<html><body><p>Hello Asha</p></body></html>"]);
        expect(htmlOf(fakes.sent[0]?.mime ?? "")).toContain("Hello Asha");
        expect(htmlOf(fakes.sent[0]?.mime ?? "")).not.toContain("{{");
      });

      it("never tracks the text part, and never runs for a broadcast with no HTML", async () => {
        const s = await setup();
        const { message } = await email(s);
        const fakes = makeFakes();
        let called = 0;
        fakes.deps.trackHtml = async (_id, html) => {
          called++;
          return html;
        };
        expect(await deliver(fakes, s, message.id)).toMatchObject({ outcome: "sent" });
        expect(called).toBe(0);
      });

      it("runs for an email that is sent, and sends it once when the job comes twice", async () => {
        const s = await setup({ html: SOURCE });
        const { message } = await email(s);
        const fakes = makeFakes();
        fakes.deps.trackHtml = async (_id, html) => html;
        await deliver(fakes, s, message.id);
        await deliver(fakes, s, message.id);
        expect(fakes.sent).toHaveLength(1);
      });
    });

    it("sends the HTML too when the broadcast has it", async () => {
      const s = await setup({ html: "<p>Hello</p>" });
      const { message } = await email(s);
      const fakes = makeFakes();
      expect(await deliver(fakes, s, message.id)).toMatchObject({ outcome: "sent" });
      expect(fakes.sent[0]?.mime).toContain("multipart/alternative");
    });

    it("logs the send with IDs only: no address and no words", async () => {
      const s = await setup();
      const { message } = await email(s);
      await deliver(makeFakes(), s, message.id);
      const entries = await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, s.accountId));
      // The only email of the broadcast ended, so the broadcast ended too (D-107).
      expect(entries.map((e) => e.action).sort()).toEqual(["broadcast.sent", "message.sent"]);
      expect(entries.find((e) => e.action === "message.sent")).toMatchObject({
        actorType: "system",
        actorId: null,
        action: "message.sent",
        targetType: "message",
        targetId: message.id,
      });
      expect(entries.find((e) => e.action === "broadcast.sent")).toMatchObject({
        actorType: "system",
        actorId: null,
        targetType: "broadcast",
        targetId: s.broadcast.id,
      });
      const text = JSON.stringify(entries);
      expect(text).not.toContain("@example.org");
      expect(text).not.toContain(TEXT);
    });

    it("sends once: a second job for the same email does nothing", async () => {
      const s = await setup();
      const { message } = await email(s);
      const fakes = makeFakes();
      expect(await deliver(fakes, s, message.id)).toMatchObject({ outcome: "sent" });
      expect(await deliver(fakes, s, message.id)).toEqual({
        outcome: "skipped",
        reason: "not_queued",
      });
      expect(fakes.sent).toHaveLength(1);
    });

    it("sends once when two jobs run at the same time", async () => {
      const s = await setup();
      const { message } = await email(s);
      const fakes = makeFakes();
      const results = await Promise.all([
        deliver(fakes, s, message.id),
        deliver(fakes, s, message.id),
        deliver(fakes, s, message.id),
      ]);
      expect(results.filter((r) => r.outcome === "sent")).toHaveLength(1);
      expect(fakes.sent).toHaveLength(1);
      for (const r of results.filter((x) => x.outcome !== "sent")) {
        expect(r).toMatchObject({ outcome: "skipped" });
      }
    });
  });

  describe("a message that is not for this job", () => {
    it("skips an unknown message and a message of another account", async () => {
      const s = await setup();
      const other = await setup();
      const { message } = await email(other);
      const fakes = makeFakes();
      expect(await deliver(fakes, s, "msg_doesnotexist")).toEqual({
        outcome: "skipped",
        reason: "not_found",
      });
      expect(await deliver(fakes, s, message.id)).toEqual({
        outcome: "skipped",
        reason: "not_found",
      });
      expect(fakes.sent).toEqual([]);
      expect((await rowOf(message.id))?.status).toBe("queued");
    });

    it("skips a message that is not queued, and one that was already started", async () => {
      const s = await setup();
      const done = await email(s, { message: { status: "sent" } });
      const started = await email(s, { message: { sendingStartedAt: NOW } });
      const fakes = makeFakes();
      expect(await deliver(fakes, s, done.message.id)).toEqual({
        outcome: "skipped",
        reason: "not_queued",
      });
      expect(await deliver(fakes, s, started.message.id)).toEqual({
        outcome: "skipped",
        reason: "already_started",
      });
      expect(fakes.sent).toEqual([]);
    });

    it("skips a transactional email, even with a broadcast, and an email with no broadcast", async () => {
      const s = await setup();
      const transactional = await email(s, { message: { stream: "transactional" } });
      const none = await email(s, { message: { broadcastId: null } });
      const fakes = makeFakes();
      expect(await deliver(fakes, s, transactional.message.id)).toEqual({
        outcome: "skipped",
        reason: "unsupported_stream",
      });
      expect(await deliver(fakes, s, none.message.id)).toEqual({
        outcome: "skipped",
        reason: "not_found",
      });
      expect(fakes.sent).toEqual([]);
      expect(fakes.slots).toEqual([]);
    });
  });

  describe("who may get marketing mail", () => {
    it.each(["marketing", "all"] as const)(
      "fails an address with a suppression of the scope %s",
      async (scope) => {
        const s = await setup();
        const { message, contact } = await email(s);
        await db.insert(suppressions).values({
          accountId: s.accountId,
          email: contact.email,
          reason: scope === "marketing" ? "unsubscribe" : "bounce",
          scope,
        });
        const fakes = makeFakes();
        expect(await deliver(fakes, s, message.id)).toEqual({
          outcome: "failed",
          code: "recipient_suppressed",
        });
        expect(fakes.sent).toEqual([]);
        expect(fakes.slots).toEqual([]);
        expect(await rowOf(message.id)).toMatchObject({
          status: "failed",
          failureCode: "recipient_suppressed",
          sendingStartedAt: null,
        });
      },
    );

    it("is not stopped by a suppression of the same address in another account", async () => {
      const s = await setup();
      const other = await setup();
      const { message, contact } = await email(s);
      await db.insert(suppressions).values({
        accountId: other.accountId,
        email: contact.email,
        reason: "bounce",
        scope: "all",
      });
      expect(await deliver(makeFakes(), s, message.id)).toMatchObject({ outcome: "sent" });
    });

    it.each(["unsubscribed", "never_subscribed"] as const)(
      "fails a contact who is %s, even with no suppression",
      async (status) => {
        const s = await setup();
        const { message } = await email(s, { status });
        const fakes = makeFakes();
        expect(await deliver(fakes, s, message.id)).toEqual({
          outcome: "failed",
          code: "recipient_not_subscribed",
        });
        expect(fakes.sent).toEqual([]);
        expect((await rowOf(message.id))?.failureCode).toBe("recipient_not_subscribed");
      },
    );

    it("writes the failure to the activity log", async () => {
      const s = await setup();
      const { message } = await email(s, { status: "unsubscribed" });
      await deliver(makeFakes(), s, message.id);
      const entries = await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, s.accountId));
      // The only email of the broadcast ended, so the broadcast ended too (D-107).
      expect(entries.map((e) => e.action).sort()).toEqual(["broadcast.sent", "message.failed"]);
    });
  });

  describe("the sender", () => {
    it("fails when the domain is not verified", async () => {
      const s = await setup({ domainStatus: "pending" });
      const { message } = await email(s);
      const fakes = makeFakes();
      expect(await deliver(fakes, s, message.id)).toEqual({
        outcome: "failed",
        code: "sender_domain_not_verified",
      });
      expect(fakes.sent).toEqual([]);
    });

    it("fails when the sender domain is a free-mailbox domain", async () => {
      const s = await setup();
      const { message } = await email(s, {
        message: { fromAddress: `hello@${FREE_DOMAIN}` },
      });
      await db.insert(freeMailboxDomains).values({ domain: FREE_DOMAIN });
      try {
        const fakes = makeFakes();
        expect(await deliver(fakes, s, message.id)).toEqual({
          outcome: "failed",
          code: "sender_domain_not_allowed",
        });
        expect(fakes.sent).toEqual([]);
      } finally {
        await db.delete(freeMailboxDomains).where(eq(freeMailboxDomains.domain, FREE_DOMAIN));
      }
    });

    it("fails a subject that the mail builder refuses, and sends nothing", async () => {
      const s = await setup();
      const { message } = await email(s, { message: { subject: "Hi\r\nBcc: x@example.org" } });
      const fakes = makeFakes();
      const result = await deliver(fakes, s, message.id);
      expect(result).toEqual({ outcome: "failed", code: "mime_invalid_subject" });
      expect(await rowOf(message.id)).toMatchObject({
        status: "failed",
        failureCode: "mime_invalid_subject",
      });
      expect(fakes.sent).toEqual([]);
    });
  });

  describe("pauses", () => {
    it("holds the email while the marketing stream is paused, and claims nothing", async () => {
      const s = await setup();
      const { message } = await email(s);
      await db
        .insert(streamPauses)
        .values({ accountId: s.accountId, stream: "marketing", reason: "complaint_rate" });
      const fakes = makeFakes();
      expect(await deliver(fakes, s, message.id)).toEqual({
        outcome: "retry",
        reason: "stream_paused",
        retryAfterMs: 60_000,
      });
      expect(fakes.sent).toEqual([]);
      expect(fakes.slots).toEqual([]);
      expect(await rowOf(message.id)).toMatchObject({ status: "queued", sendingStartedAt: null });
    });

    it("is not held by a transactional pause, a lifted pause or the pause of another account", async () => {
      const s = await setup();
      const other = await setup();
      const { message } = await email(s);
      await db
        .insert(streamPauses)
        .values({ accountId: s.accountId, stream: "transactional", reason: "bounce_rate" });
      await db.insert(streamPauses).values({
        accountId: s.accountId,
        stream: "marketing",
        reason: "bounce_rate",
        liftedAt: NOW,
      });
      await db
        .insert(streamPauses)
        .values({ accountId: other.accountId, stream: "marketing", reason: "bounce_rate" });
      expect(await deliver(makeFakes(), s, message.id)).toMatchObject({ outcome: "sent" });
    });
  });

  describe("the limiter", () => {
    it.each(["rate", "marketing_daily_cap"] as const)(
      "holds the email when the limiter says %s, and claims nothing",
      async (reason) => {
        const s = await setup();
        const { message } = await email(s);
        const fakes = makeFakes({ slot: () => ({ allowed: false, reason, retryAfterMs: 1234 }) });
        expect(await deliver(fakes, s, message.id)).toEqual({
          outcome: "retry",
          reason,
          retryAfterMs: 1234,
        });
        expect(fakes.slots).toEqual(["marketing"]);
        expect(fakes.sent).toEqual([]);
        expect(await rowOf(message.id)).toMatchObject({ status: "queued", sendingStartedAt: null });
      },
    );
  });

  describe("what SES says", () => {
    it("holds the email when SES says to slow down, and gives the claim back", async () => {
      const s = await setup();
      const { message } = await email(s);
      const fakes = makeFakes({
        send: async () => sesError("ses_throttled", { retryable: true, maybeSent: false }),
      });
      expect(await deliver(fakes, s, message.id)).toEqual({
        outcome: "retry",
        reason: "ses_throttled",
        retryAfterMs: 5_000,
      });
      expect(await rowOf(message.id)).toMatchObject({ status: "queued", sendingStartedAt: null });
    });

    it("fails with outcome_unknown when SES may have taken the email", async () => {
      const s = await setup();
      const { message } = await email(s);
      const fakes = makeFakes({
        send: async () => sesError("ses_network", { retryable: true, maybeSent: true }),
      });
      expect(await deliver(fakes, s, message.id)).toEqual({
        outcome: "failed",
        code: "outcome_unknown",
      });
      expect(await rowOf(message.id)).toMatchObject({
        status: "failed",
        failureCode: "outcome_unknown",
      });
    });

    it("holds the email when SES refuses our own key, and fails nothing", async () => {
      const s = await setup();
      const { message } = await email(s);
      const fakes = makeFakes({
        send: async () => ({
          ok: false,
          error: {
            code: "ses_auth",
            message: "An example error.",
            retryable: false,
            maybeSent: false,
            httpStatus: 403,
          },
        }),
      });
      expect(await deliver(fakes, s, message.id)).toEqual({
        outcome: "retry",
        reason: "ses_auth",
        retryAfterMs: 5_000,
      });
      expect(await rowOf(message.id)).toMatchObject({ status: "queued", sendingStartedAt: null });
    });

    it.each(["ses_invalid_request", "ses_rejected"] as const)(
      "fails the email when SES says %s",
      async (code) => {
        const s = await setup();
        const { message } = await email(s);
        const fakes = makeFakes({
          send: async () => ({
            ok: false,
            error: { code, message: "An example error.", retryable: false, maybeSent: false },
          }),
        });
        expect(await deliver(fakes, s, message.id)).toEqual({ outcome: "failed", code });
      },
    );

    it("pauses the marketing stream, and only that one, when SES blocks the account", async () => {
      const s = await setup();
      const { message } = await email(s);
      const fakes = makeFakes({
        send: async () => ({
          ok: false,
          error: {
            code: "ses_rejected",
            message: "An example error.",
            retryable: false,
            maybeSent: false,
            errorType: "AccountSuspendedException",
          },
        }),
      });
      expect(await deliver(fakes, s, message.id)).toEqual({
        outcome: "retry",
        reason: "stream_paused",
        retryAfterMs: 60_000,
      });
      expect(await rowOf(message.id)).toMatchObject({ status: "queued", sendingStartedAt: null });
      const pauses = await db
        .select()
        .from(streamPauses)
        .where(eq(streamPauses.accountId, s.accountId));
      expect(pauses).toHaveLength(1);
      expect(pauses[0]).toMatchObject({ stream: "marketing", reason: "ses_block", liftedAt: null });
    });
  });

  describe("the unsubscribe link", () => {
    it("stops before the claim when the link cannot be built, so the job can be tried again", async () => {
      const s = await setup();
      const { message } = await email(s);
      const fakes = makeFakes({
        link: async () => {
          throw new Error("The secret is not set.");
        },
      });
      await expect(deliver(fakes, s, message.id)).rejects.toThrow("The secret is not set.");
      expect(fakes.sent).toEqual([]);
      expect(fakes.slots).toEqual([]);
      expect(await rowOf(message.id)).toMatchObject({ status: "queued", sendingStartedAt: null });
    });

    it("fails an email whose link the mail builder refuses", async () => {
      const s = await setup();
      const { message } = await email(s);
      const fakes = makeFakes({ link: async () => "not a link" });
      const result = await deliver(fakes, s, message.id);
      expect(result).toEqual({ outcome: "failed", code: "mime_invalid_unsubscribe" });
      expect(fakes.sent).toEqual([]);
    });
  });
});

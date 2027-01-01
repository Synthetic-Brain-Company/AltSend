import {
  accounts,
  activityLogEntries,
  broadcasts,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  messages,
  senderIdentities,
  suppressions,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import {
  finishBroadcastOfMessage,
  finishBroadcastsOfMessages,
  getBroadcastResultsAs,
} from "./broadcast-results.js";
import { deliverMarketingMessage } from "./deliver-marketing.js";
import { failStuckClaims } from "./sweep-queued.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const NOW = new Date("2026-12-29T12:00:00.000Z");
const HOUR = 3_600_000;

describe("broadcast results and the end of a broadcast", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let counter = 0;
  let contactCounter = 0;

  async function setup() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Broadcast Results ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `br${counter}-${run}.example.com`,
        status: "verified",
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
    const caller: KeyCaller = {
      kind: "key",
      accountId: account.id,
      keyId: "key_example",
      scopes: ["broadcasts:read"],
    };
    return { accountId: account.id, domain, sender, caller };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  async function broadcast(
    s: Setup,
    status: "draft" | "sending" | "sent" | "discarded" = "sending",
  ) {
    const [row] = await db
      .insert(broadcasts)
      .values({
        accountId: s.accountId,
        name: "December news",
        senderId: s.sender.id,
        subject: "What is new in December",
        bodyText: "Hello. Here is the news.",
        status,
      })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row;
  }

  async function email(
    s: Setup,
    broadcastId: string | null,
    changes: Partial<typeof messages.$inferInsert> = {},
    subscribed: "subscribed" | "unsubscribed" = "subscribed",
  ) {
    const [contact] = await db
      .insert(contacts)
      .values({
        accountId: s.accountId,
        email: `r${++contactCounter}-${run}@example.org`,
        subscriptionStatus: subscribed,
      })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        accountId: s.accountId,
        domainId: s.domain.id,
        contactId: contact.id,
        stream: broadcastId === null ? "transactional" : "marketing",
        fromAddress: s.sender.fromEmail,
        subject: "Example",
        broadcastId,
        ...changes,
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    return { message, contact };
  }

  const statusOf = async (id: string) =>
    (await db.select().from(broadcasts).where(eq(broadcasts.id, id)))[0]?.status;
  const logOf = (accountId: string) =>
    db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));
  const finish = (s: Setup, messageId: string) =>
    finishBroadcastOfMessage(db, { accountId: s.accountId, messageId });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(broadcasts).where(eq(broadcasts.accountId, id));
      await db.delete(senderIdentities).where(eq(senderIdentities.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  describe("finishBroadcastOfMessage", () => {
    it("turns the broadcast to sent when no email of it is still queued, and logs it once", async () => {
      const s = await setup();
      const b = await broadcast(s);
      await email(s, b.id, { status: "sent" });
      const last = await email(s, b.id, { status: "failed", failureCode: "recipient_suppressed" });
      const before = (await db.select().from(broadcasts).where(eq(broadcasts.id, b.id)))[0];

      expect(await finish(s, last.message.id)).toBe(true);

      const after = (await db.select().from(broadcasts).where(eq(broadcasts.id, b.id)))[0];
      expect(after?.status).toBe("sent");
      expect(after?.revision).toBe(before?.revision);
      expect(after?.updatedAt.getTime()).toBeGreaterThanOrEqual(before?.updatedAt.getTime() ?? 0);
      const log = await logOf(s.accountId);
      expect(log).toHaveLength(1);
      expect(log[0]).toMatchObject({
        actorType: "system",
        actorId: null,
        action: "broadcast.sent",
        targetType: "broadcast",
        targetId: b.id,
      });
    });

    it("counts delivered, bounced and complained emails as finished", async () => {
      const s = await setup();
      const b = await broadcast(s);
      await email(s, b.id, { status: "delivered" });
      await email(s, b.id, { status: "bounced" });
      const last = await email(s, b.id, { status: "complained" });
      expect(await finish(s, last.message.id)).toBe(true);
    });

    it("waits while one email is still queued, even one that a job has claimed", async () => {
      const s = await setup();
      const b = await broadcast(s);
      const done = await email(s, b.id, { status: "sent" });
      await email(s, b.id);
      expect(await finish(s, done.message.id)).toBe(false);
      expect(await statusOf(b.id)).toBe("sending");

      const c = await broadcast(s);
      const sentOne = await email(s, c.id, { status: "sent" });
      await email(s, c.id, { sendingStartedAt: NOW });
      expect(await finish(s, sentOne.message.id)).toBe(false);
      expect(await statusOf(c.id)).toBe("sending");
      expect(await logOf(s.accountId)).toEqual([]);
    });

    it.each(["draft", "discarded", "sent"] as const)(
      "never changes a broadcast that is %s",
      async (status) => {
        const s = await setup();
        const b = await broadcast(s, status);
        const one = await email(s, b.id, { status: "sent" });
        expect(await finish(s, one.message.id)).toBe(false);
        expect(await statusOf(b.id)).toBe(status);
        expect(await logOf(s.accountId)).toEqual([]);
      },
    );

    it("finishes only the broadcast of that email, not another one of the same account", async () => {
      const s = await setup();
      const a = await broadcast(s);
      const other = await broadcast(s);
      const one = await email(s, a.id, { status: "sent" });
      await email(s, other.id);
      expect(await finish(s, one.message.id)).toBe(true);
      expect(await statusOf(a.id)).toBe("sent");
      expect(await statusOf(other.id)).toBe("sending");
    });

    it("does nothing for an email of another account, for a transactional email and for an unknown one", async () => {
      const s = await setup();
      const t = await setup();
      const b = await broadcast(t);
      const theirs = await email(t, b.id, { status: "sent" });
      const own = await broadcast(s);
      await email(s, own.id, { status: "sent" });
      const plain = await email(s, null, { status: "sent" });

      expect(await finish(s, theirs.message.id)).toBe(false);
      expect(await statusOf(b.id)).toBe("sending");
      expect(await finish(s, plain.message.id)).toBe(false);
      expect(await finish(s, "msg_doesnotexist")).toBe(false);
      expect(await statusOf(own.id)).toBe("sending");
      expect(await logOf(t.accountId)).toEqual([]);
    });

    it("is safe to repeat: the second call changes nothing and logs nothing", async () => {
      const s = await setup();
      const b = await broadcast(s);
      const one = await email(s, b.id, { status: "sent" });
      expect(await finish(s, one.message.id)).toBe(true);
      expect(await finish(s, one.message.id)).toBe(false);
      expect(await logOf(s.accountId)).toHaveLength(1);
    });

    it("logs once when the last emails finish at the same time", async () => {
      const s = await setup();
      const b = await broadcast(s);
      const one = await email(s, b.id, { status: "sent" });
      const two = await email(s, b.id, { status: "sent" });
      const results = await Promise.all([finish(s, one.message.id), finish(s, two.message.id)]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await logOf(s.accountId)).toHaveLength(1);
    });

    it("finishes the broadcasts of a list of emails", async () => {
      const s = await setup();
      const a = await broadcast(s);
      const b = await broadcast(s);
      const one = await email(s, a.id, { status: "sent" });
      const two = await email(s, b.id, { status: "failed", failureCode: "outcome_unknown" });
      await finishBroadcastsOfMessages(db, [
        { accountId: s.accountId, messageId: one.message.id },
        { accountId: s.accountId, messageId: two.message.id },
      ]);
      expect(await statusOf(a.id)).toBe("sent");
      expect(await statusOf(b.id)).toBe("sent");
    });
  });

  describe("the delivery job finishes the broadcast", () => {
    const deps = {
      now: () => NOW,
      takeSlot: async () => ({ allowed: true as const }),
      send: async () => ({ ok: true as const, sesMessageId: "ses-example" }),
      unsubscribeUrl: async (id: string) => `https://links.example.com/unsubscribe/${id}.sig`,
    };
    const config = { pausedRetryAfterMs: 60_000, sesRetryAfterMs: 5_000 };
    const deliver = (s: Setup, messageId: string) =>
      deliverMarketingMessage(db, deps, config, { accountId: s.accountId, messageId });

    it("turns the broadcast to sent with the last email, and not before", async () => {
      const s = await setup();
      const b = await broadcast(s);
      const one = await email(s, b.id);
      const two = await email(s, b.id);
      expect(await deliver(s, one.message.id)).toMatchObject({ outcome: "sent" });
      expect(await statusOf(b.id)).toBe("sending");
      expect(await deliver(s, two.message.id)).toMatchObject({ outcome: "sent" });
      expect(await statusOf(b.id)).toBe("sent");
      const entries = (await logOf(s.accountId)).map((e) => e.action).sort();
      expect(entries).toEqual(["broadcast.sent", "message.sent", "message.sent"]);
    });

    it("finishes it when the last email fails before the send", async () => {
      const s = await setup();
      const b = await broadcast(s);
      const one = await email(s, b.id);
      const two = await email(s, b.id, {}, "unsubscribed");
      await deliver(s, one.message.id);
      expect(await deliver(s, two.message.id)).toEqual({
        outcome: "failed",
        code: "recipient_not_subscribed",
      });
      expect(await statusOf(b.id)).toBe("sent");
    });

    it("does not finish it while an email is held", async () => {
      const s = await setup();
      const b = await broadcast(s);
      const one = await email(s, b.id);
      const held = await deliverMarketingMessage(
        db,
        {
          ...deps,
          takeSlot: async () => ({
            allowed: false as const,
            reason: "rate" as const,
            retryAfterMs: 1000,
          }),
        },
        config,
        { accountId: s.accountId, messageId: one.message.id },
      );
      expect(held).toMatchObject({ outcome: "retry" });
      expect(await statusOf(b.id)).toBe("sending");
    });

    it("finishes a broadcast that a repeat job finds open", async () => {
      const s = await setup();
      const b = await broadcast(s);
      const one = await email(s, b.id, { status: "sent" });
      expect(await statusOf(b.id)).toBe("sending");
      expect(await deliver(s, one.message.id)).toEqual({
        outcome: "skipped",
        reason: "not_queued",
      });
      expect(await statusOf(b.id)).toBe("sent");
    });

    it("does not finish anything for an email that is not found", async () => {
      const s = await setup();
      const t = await setup();
      const b = await broadcast(t);
      const theirs = await email(t, b.id, { status: "sent" });
      expect(await deliver(s, theirs.message.id)).toEqual({
        outcome: "skipped",
        reason: "not_found",
      });
      expect(await statusOf(b.id)).toBe("sending");
    });
  });

  describe("the sweep finishes the broadcast", () => {
    it("finishes it when the last claim is failed, for the marketing stream only", async () => {
      const s = await setup();
      const b = await broadcast(s);
      await email(s, b.id, { status: "sent" });
      await email(s, b.id, { sendingStartedAt: new Date(NOW.getTime() - 5 * HOUR) });

      // The default sweep is transactional. It does not touch this email or this broadcast.
      await failStuckClaims(db, { olderThan: NOW, limit: 1000 });
      expect(await statusOf(b.id)).toBe("sending");

      const failed = await failStuckClaims(db, {
        olderThan: NOW,
        limit: 1000,
        stream: "marketing",
      });
      expect(failed.filter((entry) => entry.accountId === s.accountId)).toHaveLength(1);
      expect(await statusOf(b.id)).toBe("sent");
    });
  });

  describe("getBroadcastResultsAs", () => {
    const results = (s: Setup, broadcastId: string, caller: KeyCaller = s.caller) =>
      getBroadcastResultsAs(db, caller, { broadcastId });

    it("counts the emails by state, with the reasons for the failed ones", async () => {
      const s = await setup();
      const b = await broadcast(s);
      for (const status of [
        "queued",
        "sent",
        "sent",
        "delivered",
        "delivered",
        "delivered",
        "bounced",
        "complained",
      ] as const) {
        await email(s, b.id, { status });
      }
      await email(s, b.id, { status: "failed", failureCode: "recipient_suppressed" });
      await email(s, b.id, { status: "failed", failureCode: "recipient_suppressed" });
      await email(s, b.id, { status: "failed", failureCode: "sender_domain_not_verified" });

      expect(await results(s, b.id)).toEqual({
        ok: true,
        results: {
          id: b.id,
          status: "sending",
          recipients: 11,
          counts: { queued: 1, sent: 2, delivered: 3, bounced: 1, complained: 1, failed: 3 },
          failures: [
            { code: "recipient_suppressed", count: 2 },
            { code: "sender_domain_not_verified", count: 1 },
          ],
          // No tracking events here. The new field is added on purpose (D-142).
          engagement: { opened: 0, clicked: 0, likelyMachineOpened: 0, likelyMachineClicked: 0 },
        },
      });
    });

    it("lists the failure reasons with the most common first, and ties by code", async () => {
      const s = await setup();
      const b = await broadcast(s);
      for (const code of ["b_code", "a_code", "a_code", "c_code", "b_code", "c_code", "d_code"]) {
        await email(s, b.id, { status: "failed", failureCode: code });
      }
      const answer = await results(s, b.id);
      expect(answer.ok && answer.results.failures).toEqual([
        { code: "a_code", count: 2 },
        { code: "b_code", count: 2 },
        { code: "c_code", count: 2 },
        { code: "d_code", count: 1 },
      ]);
    });

    it("does not list an email that failed with outcome_unknown and then was delivered", async () => {
      const s = await setup();
      const b = await broadcast(s);
      await email(s, b.id, { status: "delivered", failureCode: "outcome_unknown" });
      const answer = await results(s, b.id);
      expect(answer.ok && answer.results.failures).toEqual([]);
      expect(answer.ok && answer.results.counts.delivered).toBe(1);
    });

    it("answers zeros for a broadcast with no emails, and shows its status", async () => {
      const s = await setup();
      const b = await broadcast(s, "draft");
      expect(await results(s, b.id)).toEqual({
        ok: true,
        results: {
          id: b.id,
          status: "draft",
          recipients: 0,
          counts: { queued: 0, sent: 0, delivered: 0, bounced: 0, complained: 0, failed: 0 },
          failures: [],
          // The new field is added on purpose (D-142).
          engagement: { opened: 0, clicked: 0, likelyMachineOpened: 0, likelyMachineClicked: 0 },
        },
      });
    });

    it("counts only the emails of this broadcast", async () => {
      const s = await setup();
      const a = await broadcast(s);
      const other = await broadcast(s);
      await email(s, a.id, { status: "sent" });
      await email(s, other.id, { status: "sent" });
      await email(s, other.id, { status: "sent" });
      await email(s, null, { status: "sent" });
      const answer = await results(s, a.id);
      expect(answer.ok && answer.results.recipients).toBe(1);
    });

    it("needs the broadcasts:read scope", async () => {
      const s = await setup();
      const b = await broadcast(s);
      const answer = await results(s, b.id, {
        ...s.caller,
        scopes: ["broadcasts:write", "emails:read"],
      });
      expect(answer).toEqual({
        ok: false,
        error: {
          code: "missing_scope",
          message: "This API key cannot read broadcasts. Use a key with the broadcasts:read scope.",
        },
      });
    });

    it("answers broadcast_not_found for an unknown ID, a bad ID and another account's broadcast", async () => {
      const s = await setup();
      const t = await setup();
      const theirs = await broadcast(t);
      await email(t, theirs.id, { status: "sent" });
      const expected = {
        ok: false,
        error: {
          code: "broadcast_not_found",
          message: "No broadcast with this ID. Check the ID and try again.",
          field: "id",
        },
      };
      expect(await results(s, theirs.id)).toEqual(expected);
      expect(await results(s, "bct_doesnotexist0000000000000")).toEqual(expected);
      expect(await results(s, "../x")).toEqual(expected);
      expect(await results(s, "")).toEqual(expected);
    });

    it("writes nothing, not even to the activity log", async () => {
      const s = await setup();
      const b = await broadcast(s);
      await email(s, b.id, { status: "sent" });
      const before = await logOf(s.accountId);
      await results(s, b.id);
      await results(s, b.id);
      expect(await logOf(s.accountId)).toEqual(before);
      expect(await statusOf(b.id)).toBe("sending");
    });

    describe("engagement (D-142)", () => {
      let eventCounter = 0;
      const event = (
        s: Setup,
        messageId: string,
        type: "opened" | "clicked" | "delivered",
        likelyMachine = false,
      ) =>
        db.insert(emailEvents).values({
          accountId: s.accountId,
          messageId,
          type,
          sourceEventId: `evt-${run}-${++eventCounter}`,
          occurredAt: NOW,
          likelyMachine,
        });

      it("counts emails and not events, so an email that was opened three times counts once", async () => {
        const s = await setup();
        const b = await broadcast(s);
        const one = await email(s, b.id, { status: "delivered" });
        const two = await email(s, b.id, { status: "delivered" });
        await email(s, b.id, { status: "delivered" });
        for (let i = 0; i < 3; i++) await event(s, one.message.id, "opened");
        await event(s, two.message.id, "opened");
        await event(s, one.message.id, "clicked");
        const answer = await results(s, b.id);
        expect(answer.ok && answer.results.engagement).toEqual({
          opened: 2,
          clicked: 1,
          likelyMachineOpened: 0,
          likelyMachineClicked: 0,
        });
      });

      it("counts what looks like a program apart, and never in opened or clicked", async () => {
        const s = await setup();
        const b = await broadcast(s);
        const one = await email(s, b.id, { status: "delivered" });
        const two = await email(s, b.id, { status: "delivered" });
        await event(s, one.message.id, "opened", true);
        await event(s, one.message.id, "clicked", true);
        await event(s, two.message.id, "opened", true);
        const answer = await results(s, b.id);
        expect(answer.ok && answer.results.engagement).toEqual({
          opened: 0,
          clicked: 0,
          likelyMachineOpened: 2,
          likelyMachineClicked: 1,
        });
      });

      it("counts an email in both when it has an open of a person and an open of a program", async () => {
        const s = await setup();
        const b = await broadcast(s);
        const one = await email(s, b.id, { status: "delivered" });
        await event(s, one.message.id, "opened", false);
        await event(s, one.message.id, "opened", true);
        const answer = await results(s, b.id);
        expect(answer.ok && answer.results.engagement).toMatchObject({
          opened: 1,
          likelyMachineOpened: 1,
        });
      });

      it("does not count delivery news as engagement", async () => {
        const s = await setup();
        const b = await broadcast(s);
        const one = await email(s, b.id, { status: "delivered" });
        await event(s, one.message.id, "delivered");
        const answer = await results(s, b.id);
        expect(answer.ok && answer.results.engagement).toEqual({
          opened: 0,
          clicked: 0,
          likelyMachineOpened: 0,
          likelyMachineClicked: 0,
        });
      });

      it("counts only the emails of this broadcast, and only of this account", async () => {
        const s = await setup();
        const other = await setup();
        const b = await broadcast(s);
        const second = await broadcast(s);
        const mine = await email(s, b.id, { status: "delivered" });
        const sibling = await email(s, second.id, { status: "delivered" });
        const transactional = await email(s, null, { status: "delivered" });
        const foreignBroadcast = await broadcast(other);
        const foreign = await email(other, foreignBroadcast.id, { status: "delivered" });
        await event(s, mine.message.id, "opened");
        await event(s, sibling.message.id, "opened");
        await event(s, transactional.message.id, "opened");
        await event(other, foreign.message.id, "opened");
        const answer = await results(s, b.id);
        expect(answer.ok && answer.results.engagement.opened).toBe(1);
        // An account never sees the engagement of another account's broadcast.
        const crossed = await results(s, foreignBroadcast.id);
        expect(crossed.ok).toBe(false);
      });

      it("is all zeros when nobody opened or clicked anything", async () => {
        const s = await setup();
        const b = await broadcast(s);
        await email(s, b.id, { status: "delivered" });
        const answer = await results(s, b.id);
        expect(answer.ok && answer.results.engagement).toEqual({
          opened: 0,
          clicked: 0,
          likelyMachineOpened: 0,
          likelyMachineClicked: 0,
        });
      });
    });
  });
});

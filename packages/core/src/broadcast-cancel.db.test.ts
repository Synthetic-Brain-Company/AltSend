import {
  accounts,
  activityLogEntries,
  apiKeys,
  approvalRequests,
  broadcasts,
  contacts,
  createDb,
  domains,
  eq,
  inArray,
  messages,
  senderIdentities,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type ApiKeyScope, authenticateApiKey, createApiKey, type KeyCaller } from "./api-keys.js";
import { cancelBroadcastAs } from "./broadcast-cancel.js";
import { finishBroadcastOfMessage, getBroadcastResultsAs } from "./broadcast-results.js";
import { sendBroadcastAs } from "./broadcast-send.js";
import { discardBroadcastAs } from "./broadcasts.js";
import { deliverMarketingMessage } from "./deliver-marketing.js";

// Cancelling a broadcast that is sending (D-115). Needs a migrated Postgres. Run
// `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const WRITE: ApiKeyScope[] = ["broadcasts:write", "broadcasts:read"];
const NOW = new Date("2026-12-29T12:00:00.000Z");
const MISSING = "bct_000000000000000000000000";

describe("cancelling a broadcast (D-115)", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  let contactCounter = 0;
  const run = Math.random().toString(36).slice(2, 8);

  async function makeKey(
    accountId: string,
    scopes: ApiKeyScope[],
    controls: Record<string, unknown> = {},
  ): Promise<KeyCaller> {
    const made = await createApiKey(db, {
      accountId,
      actor: { type: "person", id: "usr_exampleuser" },
      name: "Example key",
      scopes,
      ...controls,
    });
    if (!made.ok) throw new Error("Setup failed.");
    const auth = await authenticateApiKey(db, made.key.secret);
    if (!auth.ok) throw new Error("Setup failed.");
    return auth.caller;
  }

  async function setup(
    options: { scopes?: ApiKeyScope[]; controls?: Record<string, unknown> } = {},
  ) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Cancel ${run} ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `cb${counter}-${run}.example.com`,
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
    const key = await makeKey(account.id, options.scopes ?? WRITE, options.controls);
    return { accountId: account.id, domain, sender, key };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  async function broadcast(
    s: Setup,
    status: "draft" | "discarded" | "sending" | "sent" | "cancelled" = "sending",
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
  ) {
    const [contact] = await db
      .insert(contacts)
      .values({
        accountId: s.accountId,
        email: `c${++contactCounter}-${run}@example.org`,
        subscriptionStatus: "subscribed",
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
    return message;
  }

  const statusOf = async (id: string) =>
    (await db.select().from(broadcasts).where(eq(broadcasts.id, id)))[0]?.status;
  const messageOf = async (id: string) => {
    const [row] = await db.select().from(messages).where(eq(messages.id, id));
    if (!row) throw new Error("The email is gone.");
    return row;
  };
  const logOf = (accountId: string) =>
    db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));
  const cancelled = async (accountId: string) =>
    (await logOf(accountId)).filter((e) => e.action === "broadcast.cancelled");

  function makeFakes() {
    const sent: string[] = [];
    const deps = {
      now: () => NOW,
      takeSlot: async () => ({ allowed: true as const }),
      send: async (input: { mime: string; messageId: string }) => {
        sent.push(input.messageId);
        return { ok: true as const, sesMessageId: `ses-example-${sent.length}` };
      },
      unsubscribeUrl: async (messageId: string) =>
        `https://links.example.com/unsubscribe/${messageId}.signature`,
    };
    return { sent, deps };
  }
  const config = { pausedRetryAfterMs: 60_000, sesRetryAfterMs: 5_000 };

  afterAll(async () => {
    await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(messages).where(inArray(messages.accountId, accountIds));
    await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
    await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(domains).where(inArray(domains.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("stops the emails that are waiting, marks the broadcast, and logs it with the ID only", async () => {
    const s = await setup();
    const b = await broadcast(s);
    const waiting = [await email(s, b.id), await email(s, b.id), await email(s, b.id)];
    const result = await cancelBroadcastAs(db, s.key, { broadcastId: b.id });
    expect(result).toEqual({
      ok: true,
      broadcastId: b.id,
      status: "cancelled",
      changed: true,
      cancelledEmails: 3,
    });
    expect(await statusOf(b.id)).toBe("cancelled");
    for (const message of waiting) {
      expect(await messageOf(message.id)).toMatchObject({
        status: "failed",
        failureCode: "broadcast_cancelled",
        sendingStartedAt: null,
      });
    }
    const entries = await cancelled(s.accountId);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      actorType: "key",
      actorId: s.key.keyId,
      targetType: "broadcast",
      targetId: b.id,
    });
    expect(JSON.stringify(await logOf(s.accountId))).not.toContain("@");
  });

  it("does not touch an email that a worker claimed, one that ended, or one of another broadcast, a transactional email or another account", async () => {
    const s = await setup();
    const b = await broadcast(s);
    const other = await broadcast(s);
    const stranger = await setup();
    const theirs = await broadcast(stranger);
    const claimed = await email(s, b.id, { sendingStartedAt: new Date() });
    const ended = {
      sent: await email(s, b.id, { status: "sent" }),
      delivered: await email(s, b.id, { status: "delivered" }),
      bounced: await email(s, b.id, { status: "bounced" }),
      failed: await email(s, b.id, { status: "failed", failureCode: "recipient_suppressed" }),
    };
    const ofOther = await email(s, other.id);
    const transactional = await email(s, null);
    // A transactional email never has a broadcast. This one is made to name this broadcast, so
    // that the stream check is what keeps it safe.
    const wrongStream = await email(s, null, { broadcastId: b.id });
    const ofStranger = await email(stranger, theirs.id);
    const waiting = await email(s, b.id);

    const result = await cancelBroadcastAs(db, s.key, { broadcastId: b.id });
    expect(result).toMatchObject({ ok: true, cancelledEmails: 1 });
    expect((await messageOf(waiting.id)).status).toBe("failed");
    expect(await messageOf(claimed.id)).toMatchObject({ status: "queued" });
    expect((await messageOf(claimed.id)).sendingStartedAt).toBeInstanceOf(Date);
    for (const [status, message] of Object.entries(ended)) {
      expect((await messageOf(message.id)).status).toBe(status);
    }
    expect((await messageOf(ended.failed.id)).failureCode).toBe("recipient_suppressed");
    expect((await messageOf(ofOther.id)).status).toBe("queued");
    expect((await messageOf(transactional.id)).status).toBe("queued");
    expect((await messageOf(wrongStream.id)).status).toBe("queued");
    expect((await messageOf(ofStranger.id)).status).toBe("queued");
    expect(await statusOf(other.id)).toBe("sending");
    expect(await statusOf(theirs.id)).toBe("sending");
  });

  it("is safe to repeat: the second call changes nothing and writes no second entry", async () => {
    const s = await setup();
    const b = await broadcast(s);
    await email(s, b.id);
    await cancelBroadcastAs(db, s.key, { broadcastId: b.id });
    const again = await cancelBroadcastAs(db, s.key, { broadcastId: b.id });
    expect(again).toEqual({
      ok: true,
      broadcastId: b.id,
      status: "cancelled",
      changed: false,
      cancelledEmails: 0,
    });
    expect(await cancelled(s.accountId)).toHaveLength(1);
  });

  it.each(["draft", "discarded", "sent"] as const)(
    "refuses a broadcast that is %s, and changes nothing",
    async (status) => {
      const s = await setup();
      const b = await broadcast(s, status);
      const queued = await email(s, b.id);
      const result = await cancelBroadcastAs(db, s.key, { broadcastId: b.id });
      expect(!result.ok && result.error).toMatchObject({
        code: "broadcast_not_sending",
        field: "id",
      });
      expect(await statusOf(b.id)).toBe(status);
      expect((await messageOf(queued.id)).status).toBe("queued");
      expect(await cancelled(s.accountId)).toEqual([]);
    },
  );

  it("gives the same answer for a bad ID, a missing one and a broadcast of another account", async () => {
    const s = await setup();
    const stranger = await setup();
    const theirs = await broadcast(stranger);
    const waiting = await email(stranger, theirs.id);
    const answers = [];
    for (const broadcastId of ["nope", MISSING, theirs.id]) {
      const result = await cancelBroadcastAs(db, s.key, { broadcastId });
      expect(!result.ok && result.error).toMatchObject({
        code: "broadcast_not_found",
        field: "id",
      });
      answers.push(JSON.stringify(result));
    }
    expect(new Set(answers).size).toBe(1);
    expect(await statusOf(theirs.id)).toBe("sending");
    expect((await messageOf(waiting.id)).status).toBe("queued");
  });

  it("does not open the database for an ID that cannot be ours", async () => {
    const s = await setup();
    const untouched = new Proxy(db, {
      get(target, prop) {
        if (prop === "transaction") throw new Error("The database must not be opened.");
        const value = Reflect.get(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    for (const broadcastId of ["nope", "bct_short", `bct_${"a".repeat(25)}`]) {
      const result = await cancelBroadcastAs(untouched, s.key, { broadcastId });
      expect(!result.ok && result.error.code).toBe("broadcast_not_found");
    }
  });

  it("needs the broadcasts:write scope", async () => {
    const s = await setup({ scopes: ["broadcasts:read", "broadcasts:send"] });
    const b = await broadcast(s);
    const result = await cancelBroadcastAs(db, s.key, { broadcastId: b.id });
    expect(!result.ok && result.error.code).toBe("missing_scope");
    expect(await statusOf(b.id)).toBe("sending");
  });

  it("works for a key that reached its daily limit, and for a key that cannot ask for approval", async () => {
    const limited = await setup({ controls: { dailyWriteLimit: 1 } });
    await db.insert(activityLogEntries).values({
      accountId: limited.accountId,
      actorType: "key",
      actorId: limited.key.keyId,
      action: "list.created",
    });
    const b1 = await broadcast(limited);
    expect(await cancelBroadcastAs(db, limited.key, { broadcastId: b1.id })).toMatchObject({
      ok: true,
      changed: true,
    });
    const blocked = await setup({ controls: { approvalMode: "blocked" } });
    const b2 = await broadcast(blocked);
    expect(await cancelBroadcastAs(db, blocked.key, { broadcastId: b2.id })).toMatchObject({
      ok: true,
      changed: true,
    });
  });

  it("shows the stopped emails in the results as failed with the code", async () => {
    const s = await setup();
    const b = await broadcast(s);
    await email(s, b.id, { status: "sent" });
    await email(s, b.id);
    await email(s, b.id);
    await cancelBroadcastAs(db, s.key, { broadcastId: b.id });
    const results = await getBroadcastResultsAs(db, s.key, { broadcastId: b.id });
    expect(results.ok && results.results).toMatchObject({
      status: "cancelled",
      recipients: 3,
      counts: { sent: 1, failed: 2, queued: 0 },
      failures: [{ code: "broadcast_cancelled", count: 2 }],
    });
  });

  it("cannot be sent again, discarded or finished after it was cancelled", async () => {
    const s = await setup({ scopes: [...WRITE, "broadcasts:send"] });
    const b = await broadcast(s);
    const last = await email(s, b.id, { status: "sent" });
    await cancelBroadcastAs(db, s.key, { broadcastId: b.id });
    const again = await sendBroadcastAs(db, s.key, { broadcastId: b.id });
    expect(!again.ok && again.error.code).toBe("broadcast_not_draft");
    const dropped = await discardBroadcastAs(db, s.key, { broadcastId: b.id });
    expect(!dropped.ok && dropped.error.code).toBe("broadcast_not_draft");
    // No email is queued, but the broadcast stays cancelled: it does not become `sent`.
    expect(await finishBroadcastOfMessage(db, { accountId: s.accountId, messageId: last.id })).toBe(
      false,
    );
    expect(await statusOf(b.id)).toBe("cancelled");
  });

  describe("the delivery job", () => {
    it("fails an email of a cancelled broadcast that is still queued, and sends nothing", async () => {
      const s = await setup();
      const b = await broadcast(s, "cancelled");
      const waiting = await email(s, b.id);
      const fakes = makeFakes();
      const result = await deliverMarketingMessage(db, fakes.deps, config, {
        accountId: s.accountId,
        messageId: waiting.id,
      });
      expect(result).toEqual({ outcome: "failed", code: "broadcast_cancelled" });
      expect(fakes.sent).toEqual([]);
      expect(await messageOf(waiting.id)).toMatchObject({
        status: "failed",
        failureCode: "broadcast_cancelled",
      });
      expect(await statusOf(b.id)).toBe("cancelled");
    });

    it("still sends an email of a broadcast that is sending", async () => {
      const s = await setup();
      const b = await broadcast(s);
      const waiting = await email(s, b.id);
      const fakes = makeFakes();
      const result = await deliverMarketingMessage(db, fakes.deps, config, {
        accountId: s.accountId,
        messageId: waiting.id,
      });
      expect(result).toMatchObject({ outcome: "sent" });
      expect(fakes.sent).toEqual([waiting.id]);
    });

    it("sends an email once or fails it once when a cancel comes at the same moment, never both", async () => {
      for (let round = 0; round < 6; round++) {
        const s = await setup();
        const b = await broadcast(s);
        const waiting = await email(s, b.id);
        const fakes = makeFakes();
        const [, stopped] = await Promise.all([
          deliverMarketingMessage(db, fakes.deps, config, {
            accountId: s.accountId,
            messageId: waiting.id,
          }),
          cancelBroadcastAs(db, s.key, { broadcastId: b.id }),
        ]);
        expect(stopped.ok).toBe(true);
        const row = await messageOf(waiting.id);
        expect(await statusOf(b.id)).toBe("cancelled");
        if (fakes.sent.length === 1) {
          expect(row.status).toBe("sent");
          expect(row.failureCode).toBeNull();
        } else {
          expect(fakes.sent).toEqual([]);
          expect(row).toMatchObject({ status: "failed", failureCode: "broadcast_cancelled" });
        }
      }
    });
  });

  it("ends in one state only when the last email finishes at the same moment", async () => {
    for (let round = 0; round < 6; round++) {
      const s = await setup();
      const b = await broadcast(s);
      const last = await email(s, b.id, { status: "sent" });
      const [stopped] = await Promise.all([
        cancelBroadcastAs(db, s.key, { broadcastId: b.id }),
        finishBroadcastOfMessage(db, { accountId: s.accountId, messageId: last.id }),
      ]);
      const status = await statusOf(b.id);
      const actions = (await logOf(s.accountId)).map((e) => e.action);
      if (stopped.ok) {
        expect(status).toBe("cancelled");
        expect(actions).toContain("broadcast.cancelled");
        expect(actions).not.toContain("broadcast.sent");
      } else {
        expect(stopped.error.code).toBe("broadcast_not_sending");
        expect(status).toBe("sent");
        expect(actions).not.toContain("broadcast.cancelled");
      }
    }
  });
});

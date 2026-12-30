import {
  accounts,
  activityLogEntries,
  apiKeys,
  createDb,
  domains,
  eq,
  streamPauses,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { getAccountAs, getLimitsAs, getSendingAs } from "./account.js";
import { type ApiKeyScope, authenticateApiKey, createApiKey, type KeyCaller } from "./api-keys.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("the three reads about the account (D-128)", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  const run = Math.random().toString(36).slice(2, 10);
  const NOW = new Date("2026-12-23T12:00:00.000Z");

  async function setup(
    options: {
      scopes?: ApiKeyScope[];
      dailyWriteLimit?: number;
      approvalMode?: string;
      expiresAt?: Date;
    } = {},
  ) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Account ${++counter} ${run}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const made = await createApiKey(db, {
      accountId: account.id,
      actor: { type: "person", id: "usr_exampleuser" },
      name: "Example key",
      scopes: options.scopes ?? ["account:read"],
      ...(options.dailyWriteLimit === undefined
        ? {}
        : { dailyWriteLimit: options.dailyWriteLimit }),
      ...(options.approvalMode === undefined ? {} : { approvalMode: options.approvalMode }),
      ...(options.expiresAt === undefined ? {} : { expiresAt: options.expiresAt }),
    });
    if (!made.ok) throw new Error("Setup failed.");
    const auth = await authenticateApiKey(db, made.key.secret);
    if (!auth.ok) throw new Error("Setup failed.");
    return { account, keyId: made.key.id, key: auth.caller as KeyCaller };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  const logAs = (s: Setup, action: string, at: Date = NOW, actor: "key" | "person" = "key") =>
    db.insert(activityLogEntries).values({
      accountId: s.account.id,
      actorType: actor,
      actorId: s.keyId,
      action,
      targetType: "thing",
      targetId: "x",
      createdAt: at,
    });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  describe("the account", () => {
    it("gives the ID, the name and the creation time of the account of the key", async () => {
      const s = await setup();
      const result = await getAccountAs(db, s.key);
      expect(result).toEqual({
        ok: true,
        account: { id: s.account.id, name: s.account.name, createdAt: s.account.createdAt },
      });
    });

    it("gives only the account of the key, never another one", async () => {
      const a = await setup();
      const b = await setup();
      const seenByA = await getAccountAs(db, a.key);
      const seenByB = await getAccountAs(db, b.key);
      expect(seenByA.ok && seenByA.account.id).toBe(a.account.id);
      expect(seenByB.ok && seenByB.account.id).toBe(b.account.id);
    });

    it("needs account:read", async () => {
      const s = await setup({ scopes: ["usage:read", "emails:read"] });
      const result = await getAccountAs(db, s.key);
      expect(result).toEqual({
        ok: false,
        error: {
          code: "missing_scope",
          message: "This API key cannot read the account. Use a key with the account:read scope.",
        },
      });
    });

    it("writes nothing to the activity log", async () => {
      const s = await setup();
      const count = async () =>
        (
          await db
            .select({ id: activityLogEntries.id })
            .from(activityLogEntries)
            .where(eq(activityLogEntries.accountId, s.account.id))
        ).length;
      // Making the key wrote its own entry. The reads must add none.
      const before = await count();
      await getAccountAs(db, s.key);
      await getLimitsAs(db, s.key, { activeContactsLimit: null });
      await getSendingAs(db, s.key);
      expect(await count()).toBe(before);
    });
  });

  describe("the limits", () => {
    it("gives no limit and nothing used for a key with no limit", async () => {
      const s = await setup();
      const result = await getLimitsAs(db, s.key, { activeContactsLimit: null, now: NOW });
      expect(result).toEqual({
        ok: true,
        limits: {
          activeContacts: { limit: null },
          key: {
            approvalMode: "pending_approval",
            dailyWriteLimit: null,
            usedToday: 0,
            remainingToday: null,
            expiresAt: null,
          },
        },
      });
    });

    it("passes the limit of active contacts through", async () => {
      const s = await setup();
      const result = await getLimitsAs(db, s.key, { activeContactsLimit: 1000, now: NOW });
      expect(result.ok && result.limits.activeContacts).toEqual({ limit: 1000 });
    });

    it("shows the approval mode and the expiry of the key", async () => {
      const expiresAt = new Date("2031-01-01T00:00:00.000Z");
      const s = await setup({ approvalMode: "blocked", expiresAt });
      const result = await getLimitsAs(db, s.key, { activeContactsLimit: null, now: NOW });
      expect(result.ok && result.limits.key.approvalMode).toBe("blocked");
      expect(result.ok && result.limits.key.expiresAt).toEqual(expiresAt);
    });

    it("counts the changes of this key today, and shows what is left", async () => {
      const s = await setup({ dailyWriteLimit: 5 });
      await logAs(s, "contact.created");
      await logAs(s, "contact.updated");
      const result = await getLimitsAs(db, s.key, { activeContactsLimit: null, now: NOW });
      expect(result.ok && result.limits.key).toMatchObject({
        dailyWriteLimit: 5,
        usedToday: 2,
        remainingToday: 3,
      });
    });

    it("never shows a remaining number below 0", async () => {
      const s = await setup({ dailyWriteLimit: 1 });
      await logAs(s, "contact.created");
      await logAs(s, "contact.created");
      await logAs(s, "contact.created");
      const result = await getLimitsAs(db, s.key, { activeContactsLimit: null, now: NOW });
      expect(result.ok && result.limits.key).toMatchObject({ usedToday: 3, remainingToday: 0 });
    });

    it("does not count yesterday, mail, the two safe actions, a person or another key", async () => {
      const s = await setup({ dailyWriteLimit: 10 });
      const other = await setup({ dailyWriteLimit: 10 });
      await logAs(s, "contact.created", new Date("2026-12-22T23:59:59.999Z"));
      await logAs(s, "message.queued");
      await logAs(s, "api_key.revoked");
      await logAs(s, "api_key.paused");
      await logAs(s, "contact.created", NOW, "person");
      await logAs(other, "contact.created");
      await logAs(s, "contact.created", new Date("2026-12-23T00:00:00.000Z"));
      const result = await getLimitsAs(db, s.key, { activeContactsLimit: null, now: NOW });
      expect(result.ok && result.limits.key.usedToday).toBe(1);
    });

    it("uses the same count as the daily limit check", async () => {
      const s = await setup({ dailyWriteLimit: 2 });
      await logAs(s, "contact.created");
      const before = await getLimitsAs(db, s.key, { activeContactsLimit: null, now: NOW });
      expect(before.ok && before.limits.key.remainingToday).toBe(1);
      await logAs(s, "contact.created");
      const after = await getLimitsAs(db, s.key, { activeContactsLimit: null, now: NOW });
      expect(after.ok && after.limits.key.remainingToday).toBe(0);
    });

    it("needs account:read", async () => {
      const s = await setup({ scopes: ["usage:read"] });
      const result = await getLimitsAs(db, s.key, { activeContactsLimit: 5, now: NOW });
      expect(result.ok).toBe(false);
      expect(!result.ok && result.error.code).toBe("missing_scope");
    });
  });

  describe("the sending status", () => {
    const domain = (s: Setup, status: "pending" | "verified" | "failed" | "removed") =>
      db.insert(domains).values({
        accountId: s.account.id,
        name: `d${++counter}-${run}.example.com`,
        status,
      });

    it("gives zero domains and both streams running for a new account", async () => {
      const s = await setup();
      const result = await getSendingAs(db, s.key);
      expect(result).toEqual({
        ok: true,
        sending: {
          domains: { verified: 0, pending: 0, failed: 0 },
          streams: [
            { stream: "transactional", status: "running", pause: null },
            { stream: "marketing", status: "running", pause: null },
          ],
        },
      });
    });

    it("counts the domains by status and leaves out a removed one", async () => {
      const s = await setup();
      await domain(s, "verified");
      await domain(s, "verified");
      await domain(s, "pending");
      await domain(s, "failed");
      await domain(s, "removed");
      const result = await getSendingAs(db, s.key);
      expect(result.ok && result.sending.domains).toEqual({ verified: 2, pending: 1, failed: 1 });
    });

    it("does not count the domains of another account", async () => {
      const a = await setup();
      const b = await setup();
      await domain(a, "verified");
      await domain(b, "verified");
      await domain(b, "pending");
      const result = await getSendingAs(db, a.key);
      expect(result.ok && result.sending.domains).toEqual({ verified: 1, pending: 0, failed: 0 });
    });

    it("shows a paused marketing stream and leaves transactional running", async () => {
      const s = await setup();
      const [pause] = await db
        .insert(streamPauses)
        .values({ accountId: s.account.id, stream: "marketing", reason: "bounce_rate" })
        .returning();
      if (!pause) throw new Error("Setup failed.");
      const result = await getSendingAs(db, s.key);
      expect(result.ok && result.sending.streams).toEqual([
        { stream: "transactional", status: "running", pause: null },
        {
          stream: "marketing",
          status: "paused",
          pause: { id: pause.id, reason: "bounce_rate", pausedAt: pause.createdAt },
        },
      ]);
    });

    it("does not show a pause that a person lifted, or a pause of another account", async () => {
      const a = await setup();
      const b = await setup();
      await db.insert(streamPauses).values({
        accountId: a.account.id,
        stream: "marketing",
        reason: "bounce_rate",
        liftedAt: new Date("2026-12-23T09:00:00Z"),
      });
      await db
        .insert(streamPauses)
        .values({ accountId: b.account.id, stream: "transactional", reason: "complaint_rate" });
      const result = await getSendingAs(db, a.key);
      expect(result.ok && result.sending.streams.map((x) => x.status)).toEqual([
        "running",
        "running",
      ]);
    });

    it("needs account:read", async () => {
      const s = await setup({ scopes: ["emails:read"] });
      const result = await getSendingAs(db, s.key);
      expect(!result.ok && result.error.code).toBe("missing_scope");
    });
  });
});

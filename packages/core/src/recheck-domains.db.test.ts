import { accounts, activityLogEntries, createDb, domains, eq, inArray } from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DomainIdentityClient } from "./domain-setup.js";
import { recheckPendingDomains } from "./recheck-domains.js";

// The background check of pending domains (D-122). Needs a migrated Postgres. Run
// `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const HOUR = 60 * 60 * 1000;
const NOW = new Date("2026-12-30T12:00:00.000Z");
const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR);

type Answer = Awaited<ReturnType<DomainIdentityClient["get"]>>;

describe("recheckPendingDomains", () => {
  const { db, close } = createDb(connectionString);
  const run = Math.random().toString(36).slice(2, 10);
  const accountIds: string[] = [];
  let accountId = "";
  let otherAccountId = "";
  let counter = 0;

  const add = async (
    options: {
      status?: "pending" | "verified" | "failed" | "removed";
      createdAt?: Date;
      checkedAt?: Date | null;
      accountId?: string;
    } = {},
  ) => {
    const [row] = await db
      .insert(domains)
      .values({
        accountId: options.accountId ?? accountId,
        name: `check${++counter}-${run}.example.com`,
        status: options.status ?? "pending",
        createdAt: options.createdAt ?? ago(1),
        checkedAt: options.checkedAt ?? null,
        dkimTokens: ["old1", "old2", "old3"],
      })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row;
  };
  const read = async (id: string) => {
    const [row] = await db.select().from(domains).where(eq(domains.id, id));
    if (!row) throw new Error("The domain is gone.");
    return row;
  };
  const logOf = async (id: string) =>
    db.select().from(activityLogEntries).where(eq(activityLogEntries.targetId, id));

  // A fake SES that answers by domain name and keeps the names that it was asked about.
  const fake = (answers: (name: string) => Answer) => {
    const asked: string[] = [];
    return {
      asked,
      ses: {
        async get(name: string) {
          asked.push(name);
          return answers(name);
        },
      },
    };
  };
  const state = (value: "verified" | "pending" | "failed"): Answer => ({
    ok: true,
    identity: { state: value, dkimTokens: ["new1", "new2", "new3"] },
  });
  // Every call is for one account, so a test never changes the domains of another test.
  const inputFor = (id: string, extra: { batchSize?: number } = {}) => ({
    now: NOW,
    maxAgeMs: 72 * HOUR,
    batchSize: extra.batchSize ?? 50,
    accountId: id,
  });

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Check A" }, { name: "Example Check B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    accountId = accountIds[0] ?? "";
    otherAccountId = accountIds[1] ?? "";
  });

  afterAll(async () => {
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(domains).where(inArray(domains.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("makes a pending domain verified when SES says so, with its tokens and the time of the check", async () => {
    const domain = await add();
    const { ses, asked } = fake(() => state("verified"));
    const summary = await recheckPendingDomains(db, ses, inputFor(accountId));
    expect(asked).toContain(domain.name);
    expect(summary.verified).toBeGreaterThanOrEqual(1);
    const after = await read(domain.id);
    expect(after).toMatchObject({
      status: "verified",
      dkimTokens: ["new1", "new2", "new3"],
      checkedAt: NOW,
    });
  });

  it("makes a pending domain failed when SES gave up", async () => {
    const domain = await add();
    const { ses } = fake(() => state("failed"));
    await recheckPendingDomains(db, ses, inputFor(accountId));
    expect((await read(domain.id)).status).toBe("failed");
  });

  it("makes a pending domain failed when SES does not know it, as a manual check does", async () => {
    const domain = await add();
    const { ses } = fake(() => ({ ok: false, reason: "not_found" }));
    await recheckPendingDomains(db, ses, inputFor(accountId));
    expect((await read(domain.id)).status).toBe("failed");
  });

  it("keeps a domain pending when SES is still checking, and only notes the time", async () => {
    const domain = await add();
    const { ses } = fake(() => state("pending"));
    await recheckPendingDomains(db, ses, inputFor(accountId));
    const after = await read(domain.id);
    expect(after.status).toBe("pending");
    expect(after.checkedAt).toEqual(NOW);
    expect(await logOf(domain.id)).toEqual([]);
  });

  it("writes one log entry by the system for a domain that changed, with the ID and no name", async () => {
    const domain = await add();
    const { ses } = fake(() => state("verified"));
    await recheckPendingDomains(db, ses, inputFor(accountId));
    await recheckPendingDomains(db, ses, inputFor(accountId));
    const entries = await logOf(domain.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      accountId,
      actorType: "system",
      actorId: null,
      action: "domain.verified",
      targetType: "domain",
    });
    expect(JSON.stringify(entries)).not.toContain(domain.name);
  });

  it("logs domain.failed for a failed domain", async () => {
    const domain = await add();
    await recheckPendingDomains(db, fake(() => state("failed")).ses, inputFor(accountId));
    expect((await logOf(domain.id)).map((entry) => entry.action)).toEqual(["domain.failed"]);
  });

  it("never asks about a verified, failed or removed domain, and never changes it", async () => {
    const verified = await add({ status: "verified" });
    const failed = await add({ status: "failed" });
    const removed = await add({ status: "removed" });
    const { ses, asked } = fake(() => state("failed"));
    await recheckPendingDomains(db, ses, inputFor(accountId));
    for (const domain of [verified, failed, removed]) {
      expect(asked).not.toContain(domain.name);
      expect((await read(domain.id)).status).toBe(domain.status);
    }
  });

  it("leaves a domain that is older than the age limit alone, and checks one at the limit", async () => {
    const old = await add({ createdAt: ago(72 + 1) });
    const edge = await add({ createdAt: ago(72) });
    const { ses, asked } = fake(() => state("verified"));
    await recheckPendingDomains(db, ses, inputFor(accountId));
    expect(asked).not.toContain(old.name);
    expect((await read(old.id)).status).toBe("pending");
    expect(asked).toContain(edge.name);
  });

  it("checks at most the batch size, the ones never checked first, then the oldest check", async () => {
    // A fresh account, so no other domain is in the way.
    const [fresh] = await db.insert(accounts).values({ name: "Example Check C" }).returning();
    if (!fresh) throw new Error("Setup failed.");
    accountIds.push(fresh.id);
    const checkedLong = await add({ accountId: fresh.id, checkedAt: ago(10) });
    const checkedLately = await add({ accountId: fresh.id, checkedAt: ago(1) });
    const never = await add({ accountId: fresh.id, checkedAt: null });
    const names = new Set([checkedLong.name, checkedLately.name, never.name]);
    const { ses, asked } = fake(() => state("pending"));
    const summary = await recheckPendingDomains(db, ses, inputFor(fresh.id, { batchSize: 2 }));
    const mine = asked.filter((name) => names.has(name));
    expect(summary.checked).toBe(2);
    expect(asked).toHaveLength(2);
    expect(mine).toEqual([never.name, checkedLong.name]);
  });

  it("stops at the first SES outage, keeps every domain pending and says so", async () => {
    const first = await add();
    const second = await add();
    const { ses, asked } = fake(() => ({ ok: false, reason: "unavailable" }));
    const summary = await recheckPendingDomains(db, ses, inputFor(accountId));
    expect(summary.unavailable).toBe(true);
    expect(summary.checked).toBe(0);
    // One call, not one for each domain.
    expect(asked).toHaveLength(1);
    expect((await read(first.id)).status).toBe("pending");
    expect((await read(second.id)).status).toBe("pending");
  });

  it("stops on `exists` too, because it is not an answer about this domain", async () => {
    const domain = await add();
    const { ses } = fake(() => ({ ok: false, reason: "exists" }));
    const summary = await recheckPendingDomains(db, ses, inputFor(accountId));
    expect(summary.unavailable).toBe(true);
    expect((await read(domain.id)).status).toBe("pending");
  });

  it("does not undo a removal that happens while SES is asked", async () => {
    const domain = await add();
    const ses = {
      async get(name: string): Promise<Answer> {
        if (name === domain.name) {
          await db.update(domains).set({ status: "removed" }).where(eq(domains.id, domain.id));
        }
        return state("verified");
      },
    };
    await recheckPendingDomains(db, ses, inputFor(accountId));
    expect((await read(domain.id)).status).toBe("removed");
    expect(await logOf(domain.id)).toEqual([]);
  });

  it("checks the domains of every account when no account is named, and logs each in its own account", async () => {
    // The oldest never-checked domains go first, so a batch of two is these two, and no other
    // test's domain is touched.
    const mine = await add({ createdAt: ago(60) });
    const theirs = await add({ accountId: otherAccountId, createdAt: ago(60) });
    const { ses, asked } = fake(() => state("verified"));
    await recheckPendingDomains(db, ses, { now: NOW, maxAgeMs: 72 * HOUR, batchSize: 2 });
    expect(asked.sort()).toEqual([mine.name, theirs.name].sort());
    expect((await logOf(mine.id))[0]?.accountId).toBe(accountId);
    expect((await logOf(theirs.id))[0]?.accountId).toBe(otherAccountId);
  });

  it("checks only the account that is named", async () => {
    const mine = await add();
    const theirs = await add({ accountId: otherAccountId });
    const { ses, asked } = fake(() => state("verified"));
    await recheckPendingDomains(db, ses, inputFor(accountId));
    expect(asked).toContain(mine.name);
    expect(asked).not.toContain(theirs.name);
    expect((await read(theirs.id)).status).toBe("pending");
  });

  it("is safe to run again: a domain that changed is not asked about twice", async () => {
    const domain = await add();
    const { ses, asked } = fake(() => state("verified"));
    await recheckPendingDomains(db, ses, inputFor(accountId));
    const first = asked.filter((name) => name === domain.name).length;
    await recheckPendingDomains(db, ses, inputFor(accountId));
    expect(first).toBe(1);
    expect(asked.filter((name) => name === domain.name)).toHaveLength(1);
  });

  it("gives counts that add up", async () => {
    const [fresh] = await db.insert(accounts).values({ name: "Example Check D" }).returning();
    if (!fresh) throw new Error("Setup failed.");
    accountIds.push(fresh.id);
    await add({ accountId: fresh.id });
    await add({ accountId: fresh.id });
    await add({ accountId: fresh.id });
    let n = 0;
    const { ses } = fake(() =>
      state((["verified", "failed", "pending"] as const)[n++ % 3] ?? "pending"),
    );
    const summary = await recheckPendingDomains(db, ses, inputFor(fresh.id));
    expect(summary).toEqual({ checked: 3, verified: 1, failed: 1, unavailable: false });
  });
});

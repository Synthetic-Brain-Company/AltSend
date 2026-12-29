import {
  accounts,
  activityLogEntries,
  apiKeys,
  contacts,
  createDb,
  domains,
  eq,
  inArray,
  messages,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type ApiKeyScope, authenticateApiKey, createApiKey, type KeyCaller } from "./api-keys.js";
import { getUsageAs, monthRange } from "./usage.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("usage for a month", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  const run = Math.random().toString(36).slice(2, 10);

  async function setup(scopes: ApiKeyScope[] = ["usage:read"]) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Usage ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `us${counter}-${run}.example.com`,
        status: "verified",
      })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const made = await createApiKey(db, {
      accountId: account.id,
      actor: { type: "person", id: "usr_exampleuser" },
      name: "Example key",
      scopes,
    });
    if (!made.ok) throw new Error("Setup failed.");
    const auth = await authenticateApiKey(db, made.key.secret);
    if (!auth.ok) throw new Error("Setup failed.");
    return { accountId: account.id, domainId: domain.id, key: auth.caller as KeyCaller };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  async function contact(s: Setup, tag: string) {
    const [row] = await db
      .insert(contacts)
      .values({ accountId: s.accountId, email: `${tag}-${run}-${counter}@example.org` })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row;
  }

  async function email(
    s: Setup,
    contactId: string,
    stream: "transactional" | "marketing",
    sentAt: string | null,
  ) {
    await db.insert(messages).values({
      accountId: s.accountId,
      domainId: s.domainId,
      contactId,
      stream,
      fromAddress: `news@us${counter}-${run}.example.com`,
      subject: "Example",
      ...(sentAt === null ? {} : { sentAt: new Date(sentAt), status: "sent" as const }),
    });
  }

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(messages).where(inArray(messages.accountId, accountIds));
      await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
      await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
      await db.delete(domains).where(inArray(domains.accountId, accountIds));
      await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    await close();
  });

  describe("monthRange", () => {
    it("gives the first moment of the month and of the next one, in UTC", () => {
      expect(monthRange("2026-12")).toEqual({
        since: new Date("2026-12-01T00:00:00.000Z"),
        until: new Date("2027-01-01T00:00:00.000Z"),
      });
      expect(monthRange("2026-01")).toEqual({
        since: new Date("2026-01-01T00:00:00.000Z"),
        until: new Date("2026-02-01T00:00:00.000Z"),
      });
      expect(monthRange("2026-02")?.until).toEqual(new Date("2026-03-01T00:00:00.000Z"));
      expect(monthRange("2028-02")?.until).toEqual(new Date("2028-03-01T00:00:00.000Z"));
    });

    it("accepts the first and the last year, and refuses the years outside", () => {
      expect(monthRange("2020-01")).not.toBeNull();
      expect(monthRange("2200-12")).not.toBeNull();
      expect(monthRange("2019-12")).toBeNull();
      expect(monthRange("2201-01")).toBeNull();
    });

    it.each([
      "",
      "2026-13",
      "2026-00",
      "26-12",
      "2026-1",
      "2026-12-01",
      " 2026-12",
      "2026-12 ",
      "2026/12",
      "abcd-ef",
      "２０２６-12",
    ])("refuses %j", (value) => {
      expect(monthRange(value)).toBeNull();
    });
  });

  it("needs the usage:read scope", async () => {
    const s = await setup(["emails:read", "contacts:read"]);
    const result = await getUsageAs(db, s.key, { month: "2026-12", limit: null });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "missing_scope", message: expect.stringContaining("usage:read") },
    });
  });

  it("refuses a month that is not a month, and says the field", async () => {
    const s = await setup();
    for (const month of ["", "2026-13", "2019-12", "next"]) {
      const result = await getUsageAs(db, s.key, { month, limit: null });
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_month", field: "month" } });
    }
  });

  it("gives zeros and no limit for a month with no mail", async () => {
    const s = await setup();
    const result = await getUsageAs(db, s.key, { month: "2026-12", limit: null });
    expect(result).toEqual({
      ok: true,
      usage: {
        month: "2026-12",
        since: new Date("2026-12-01T00:00:00.000Z"),
        until: new Date("2027-01-01T00:00:00.000Z"),
        activeContacts: { total: 0, byStream: { transactional: 0, marketing: 0 } },
        emails: { total: 0, byStream: { transactional: 0, marketing: 0 } },
        limit: null,
        remaining: null,
        overLimit: false,
      },
    });
  });

  it("counts each address once, by stream and in total, and the emails too", async () => {
    const s = await setup();
    const a = await contact(s, "a");
    const b = await contact(s, "b");
    const c = await contact(s, "c");
    await email(s, a.id, "transactional", "2026-12-03T10:00:00Z");
    await email(s, a.id, "transactional", "2026-12-04T10:00:00Z");
    await email(s, a.id, "marketing", "2026-12-05T10:00:00Z");
    await email(s, b.id, "marketing", "2026-12-06T10:00:00Z");
    await email(s, c.id, "transactional", "2026-12-07T10:00:00Z");
    const result = await getUsageAs(db, s.key, { month: "2026-12", limit: null });
    expect(result).toMatchObject({
      ok: true,
      usage: {
        activeContacts: { total: 3, byStream: { transactional: 2, marketing: 2 } },
        emails: { total: 5, byStream: { transactional: 3, marketing: 2 } },
      },
    });
  });

  it("includes the first moment of the month, and leaves out the first moment of the next one", async () => {
    const s = await setup();
    const a = await contact(s, "a");
    const b = await contact(s, "b");
    const c = await contact(s, "c");
    const d = await contact(s, "d");
    await email(s, a.id, "transactional", "2026-12-01T00:00:00.000Z");
    await email(s, b.id, "transactional", "2026-12-31T23:59:59.999Z");
    await email(s, c.id, "transactional", "2027-01-01T00:00:00.000Z");
    await email(s, d.id, "transactional", "2026-11-30T23:59:59.999Z");
    const result = await getUsageAs(db, s.key, { month: "2026-12", limit: null });
    expect(result).toMatchObject({
      ok: true,
      usage: { activeContacts: { total: 2 }, emails: { total: 2 } },
    });
    const january = await getUsageAs(db, s.key, { month: "2027-01", limit: null });
    expect(january).toMatchObject({ ok: true, usage: { activeContacts: { total: 1 } } });
  });

  it("counts an address in each month it was emailed", async () => {
    const s = await setup();
    const a = await contact(s, "a");
    await email(s, a.id, "marketing", "2026-11-15T10:00:00Z");
    await email(s, a.id, "marketing", "2026-12-15T10:00:00Z");
    for (const month of ["2026-11", "2026-12"]) {
      const result = await getUsageAs(db, s.key, { month, limit: null });
      expect(result).toMatchObject({ ok: true, usage: { activeContacts: { total: 1 } } });
    }
  });

  it("does not count an email that SES did not take: queued, or failed", async () => {
    const s = await setup();
    const a = await contact(s, "a");
    const b = await contact(s, "b");
    await email(s, a.id, "transactional", null);
    await db.insert(messages).values({
      accountId: s.accountId,
      domainId: s.domainId,
      contactId: b.id,
      stream: "transactional",
      fromAddress: "news@example.com",
      subject: "Example",
      status: "failed",
      failureCode: "recipient_suppressed",
    });
    const result = await getUsageAs(db, s.key, { month: "2026-12", limit: null });
    expect(result).toMatchObject({
      ok: true,
      usage: { activeContacts: { total: 0 }, emails: { total: 0 } },
    });
  });

  it("counts only the account of the key", async () => {
    const s = await setup();
    const other = await setup();
    const mine = await contact(s, "a");
    const theirs = await contact(other, "a");
    await email(s, mine.id, "marketing", "2026-12-03T10:00:00Z");
    await email(other, theirs.id, "marketing", "2026-12-03T10:00:00Z");
    await email(other, theirs.id, "transactional", "2026-12-04T10:00:00Z");
    const result = await getUsageAs(db, s.key, { month: "2026-12", limit: null });
    expect(result).toMatchObject({
      ok: true,
      usage: {
        activeContacts: { total: 1 },
        emails: { total: 1, byStream: { marketing: 1, transactional: 0 } },
      },
    });
  });

  it("shows the limit, what remains, and whether the count is over it", async () => {
    const s = await setup();
    for (const tag of ["a", "b", "c"]) {
      const row = await contact(s, tag);
      await email(s, row.id, "marketing", "2026-12-03T10:00:00Z");
    }
    const at = async (limit: number) => {
      const result = await getUsageAs(db, s.key, { month: "2026-12", limit });
      if (!result.ok) throw new Error("Setup failed.");
      return result.usage;
    };
    expect(await at(5)).toMatchObject({ limit: 5, remaining: 2, overLimit: false });
    expect(await at(3)).toMatchObject({ limit: 3, remaining: 0, overLimit: false });
    expect(await at(2)).toMatchObject({ limit: 2, remaining: -1, overLimit: true });
    expect(await at(0)).toMatchObject({ limit: 0, remaining: -3, overLimit: true });
  });

  it("does not write the activity log", async () => {
    const s = await setup();
    const count = async () =>
      (
        await db
          .select()
          .from(activityLogEntries)
          .where(eq(activityLogEntries.accountId, s.accountId))
      ).length;
    const before = await count();
    await getUsageAs(db, s.key, { month: "2026-12", limit: null });
    expect(await count()).toBe(before);
  });
});

import {
  accounts,
  activityLogEntries,
  and,
  createDb,
  domains,
  eq,
  freeMailboxDomains,
  senderIdentities,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSenderIdentity } from "./create-sender-identity.js";
import { withEmptyFreeMailboxList } from "./test-support.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const actor = { type: "system" as const };

describe("createSenderIdentity", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let verified = "";
  let pending = "";
  let free = "";
  let theirs = "";
  let counter = 0;

  const local = () => `sender${++counter}`;
  const make = (overrides: Partial<Parameters<typeof createSenderIdentity>[1]> = {}) =>
    createSenderIdentity(db, {
      accountId: a,
      actor,
      domainId: verified,
      fromEmail: `${local()}@verified.example.com`,
      fromName: "Example Team",
      ...overrides,
    });
  const rowsFor = (accountId: string) =>
    db.select().from(senderIdentities).where(eq(senderIdentities.accountId, accountId));

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Sender A" }, { name: "Example Sender B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    const made = await db
      .insert(domains)
      .values([
        { accountId: a, name: "verified.example.com", status: "verified" },
        { accountId: a, name: "pending.example.com", status: "pending" },
        { accountId: a, name: "gmail.com", status: "pending" },
        { accountId: b, name: "other.example.com", status: "verified" },
      ])
      .returning();
    const idOf = (name: string) => made.find((row) => row.name === name)?.id ?? "";
    verified = idOf("verified.example.com");
    pending = idOf("pending.example.com");
    free = idOf("gmail.com");
    theirs = idOf("other.example.com");
  });

  afterAll(async () => {
    // Remove only the rows these tests made, children first.
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(senderIdentities).where(eq(senderIdentities.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("saves the identity, lower cases the address, trims the name, and logs it without them", async () => {
    const result = await make({
      fromEmail: "Hello@Verified.Example.com",
      fromName: "  Example Team  ",
    });
    if (!result.ok) throw new Error("This should work.");
    expect(result).toMatchObject({
      fromEmail: "hello@verified.example.com",
      fromName: "Example Team",
    });
    expect(result.senderId).toMatch(/^snd_[0-9A-Za-z]{24}$/);
    const [row] = await db
      .select()
      .from(senderIdentities)
      .where(eq(senderIdentities.id, result.senderId));
    expect(row).toMatchObject({
      accountId: a,
      domainId: verified,
      fromEmail: "hello@verified.example.com",
      fromName: "Example Team",
    });
    const entries = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.targetId, result.senderId));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ action: "sender.created", targetType: "sender_identity" });
    const text = JSON.stringify(entries);
    expect(text).not.toContain("hello@");
    expect(text).not.toContain("Example Team");
  });

  it("works on a domain that is not verified yet", async () => {
    const result = await make({ domainId: pending, fromEmail: `${local()}@pending.example.com` });
    expect(result.ok).toBe(true);
  });

  describe("the from email", () => {
    it("refuses an address that is not valid", async () => {
      const result = await make({ fromEmail: "not an address" });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_email", field: "fromEmail" },
      });
    });

    it("refuses an address on another domain, and on a subdomain", async () => {
      for (const fromEmail of ["hello@pending.example.com", "hello@mail.verified.example.com"]) {
        const result = await make({ fromEmail });
        expect(result).toMatchObject({
          ok: false,
          error: { code: "sender_not_on_domain", field: "fromEmail" },
        });
      }
    });

    it("refuses an address that is already set up, and keeps the first name", async () => {
      const fromEmail = `${local()}@verified.example.com`;
      const first = await make({ fromEmail, fromName: "First Name" });
      const second = await make({ fromEmail: fromEmail.toUpperCase(), fromName: "Second Name" });
      expect(second).toMatchObject({
        ok: false,
        error: { code: "sender_exists", field: "fromEmail" },
      });
      if (!first.ok) throw new Error("The first call should work.");
      const [row] = await db
        .select()
        .from(senderIdentities)
        .where(eq(senderIdentities.id, first.senderId));
      expect(row?.fromName).toBe("First Name");
    });

    it("makes one identity when called five times at once", async () => {
      const fromEmail = `${local()}@verified.example.com`;
      const results = await Promise.all(Array.from({ length: 5 }, () => make({ fromEmail })));
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok && r.error.code === "sender_exists")).toHaveLength(4);
      const rows = await db
        .select()
        .from(senderIdentities)
        .where(and(eq(senderIdentities.accountId, a), eq(senderIdentities.fromEmail, fromEmail)));
      expect(rows).toHaveLength(1);
      const okResult = results.find((r) => r.ok);
      if (!okResult?.ok) throw new Error("One call should work.");
      const entries = await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.targetId, okResult.senderId));
      expect(entries).toHaveLength(1);
    });
  });

  describe("the domain", () => {
    it("refuses a domain that does not exist", async () => {
      const result = await make({ domainId: "dom_000000000000000000000000" });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "sender_domain_not_found", field: "domainId" },
      });
    });

    it("treats another account's domain as not found, and saves nothing", async () => {
      const before = await rowsFor(a);
      const result = await make({ domainId: theirs, fromEmail: "hello@other.example.com" });
      expect(result).toMatchObject({ ok: false, error: { code: "sender_domain_not_found" } });
      expect(await rowsFor(a)).toHaveLength(before.length);
      expect(await rowsFor(b)).toHaveLength(0);
    });

    it("refuses a free mailbox domain", async () => {
      const result = await make({ domainId: free, fromEmail: "someone@gmail.com" });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "sender_domain_not_allowed", field: "domainId" },
      });
    });

    it("allows the same from email in another account", async () => {
      const mine = await make({ fromEmail: "shared@verified.example.com" });
      const theirsResult = await createSenderIdentity(db, {
        accountId: b,
        actor,
        domainId: theirs,
        fromEmail: "shared@other.example.com",
        fromName: "Example Team",
      });
      expect(mine.ok).toBe(true);
      expect(theirsResult.ok).toBe(true);
    });
  });

  describe("the from name", () => {
    it.each([
      ["empty", ""],
      ["only spaces", "   "],
      ["too long", "x".repeat(101)],
      ["a line break", "Example\nTeam"],
      ["a header injection", "Example\r\nBcc: someone@example.org"],
      ["a tab", "Example\tTeam"],
      ["an at sign", "help@bank.example"],
      ["an angle bracket", "Support <help>"],
      ["a closing bracket", "Support>"],
      ["a control character", "Example\u0007Team"],
      // U+202A to U+202E, U+2066 to U+2069. One test each, so a gap in the list is caught.
      ...[0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069].map(
        (code): [string, string] => [
          `a text direction character (U+${code.toString(16).toUpperCase()})`,
          `Example${String.fromCodePoint(code)}Team`,
        ],
      ),
      ["a right-to-left override at the end", "Example Team\u202e"],
      ["a right-to-left override that hides the end", "Example\u202e moc.elpmaxe@pleh"],
    ])("refuses %s", async (_label, fromName) => {
      const result = await make({ fromName });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_from_name", field: "fromName" },
      });
    });

    it.each([
      ["a comma and quotes", 'Müller, Anna "Support"'],
      ["an apostrophe", "Joe's Shop"],
      ["accents and other scripts", "Café Zoë 東京"],
      ["exactly 100 characters", "x".repeat(100)],
      ["Arabic letters", "مكتبة النور"],
      ["Hebrew letters", "חנות דוגמה"],
      ["the plain left and right marks", "Example\u200e Team\u200f"],
    ])("accepts %s", async (_label, fromName) => {
      const result = await make({ fromName });
      expect(result).toMatchObject({ ok: true, fromName });
    });

    it("does not put the address or the name in an error", async () => {
      const result = await make({
        fromEmail: "secret-person@verified.example.com",
        fromName: "a@b",
      });
      expect(JSON.stringify(result)).not.toContain("secret-person");
    });
  });

  it("saves nothing when a check fails", async () => {
    const before = (await rowsFor(a)).length;
    await make({ fromName: "" });
    await make({ fromEmail: "hello@pending.example.com" });
    await make({ domainId: free, fromEmail: "x@gmail.com" });
    expect(await rowsFor(a)).toHaveLength(before);
  });

  describe("the free-mailbox list comes from the table (D-028)", () => {
    const LATER_FREE = "later-free.example.net";
    let laterDomain = "";
    const removeFromList = () =>
      db.delete(freeMailboxDomains).where(eq(freeMailboxDomains.domain, LATER_FREE));

    beforeAll(async () => {
      const [row] = await db
        .insert(domains)
        .values({ accountId: a, name: LATER_FREE, status: "verified" })
        .returning({ id: domains.id });
      laterDomain = row?.id ?? "";
    });
    afterAll(async () => {
      await removeFromList();
    });

    it("refuses a domain once it joins the list, and allows it after it leaves", async () => {
      const options = { domainId: laterDomain, fromEmail: `hello@${LATER_FREE}` };
      await db.insert(freeMailboxDomains).values({ domain: LATER_FREE });
      try {
        expect(await make(options)).toMatchObject({
          ok: false,
          error: { code: "sender_domain_not_allowed", field: "domainId" },
        });
      } finally {
        await removeFromList();
      }
      expect((await make(options)).ok).toBe(true);
    });

    it("throws when the list is empty, so a missing list cannot let a free mailbox pass", async () => {
      const outcome = await withEmptyFreeMailboxList(db, (empty) =>
        createSenderIdentity(empty, {
          accountId: a,
          actor,
          domainId: verified,
          fromEmail: "empty-list@verified.example.com",
          fromName: "Example Team",
        }).then(
          () => "did not throw",
          (error: unknown) => error,
        ),
      );
      expect(outcome).toBeInstanceOf(Error);
      expect((outcome as Error).message).toMatch(/free-mailbox list is empty/);
    });
  });
});

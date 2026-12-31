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
  suppressions,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordEngagement } from "./record-engagement.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const MACHINE = { minSecondsAfterSend: 10, networks: ["apple"] };
const SENT = new Date("2026-12-22T06:00:00Z");
const at = (seconds: number) => new Date(SENT.getTime() + seconds * 1000);
const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36";

// Opens and clicks (D-136).
describe("recordEngagement", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let counter = 0;

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Engage A" }, { name: "Example Engage B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    await db.insert(domains).values([
      { accountId: a, name: "verified.example.com", status: "verified" },
      { accountId: b, name: "verified.example.com", status: "verified" },
    ]);
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(broadcasts).where(eq(broadcasts.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  // One email to a new contact. A broadcast is not needed for the event, only the message.
  async function makeMessage(
    options: {
      accountId?: string;
      stream?: "transactional" | "marketing";
      sentAt?: Date | null;
    } = {},
  ) {
    const accountId = options.accountId ?? a;
    const [domain] = await db.select().from(domains).where(eq(domains.accountId, accountId));
    const [contact] = await db
      .insert(contacts)
      .values({
        accountId,
        email: `engage${++counter}@example.org`,
        subscriptionStatus: "subscribed",
      })
      .returning();
    if (!domain || !contact) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        accountId,
        domainId: domain.id,
        contactId: contact.id,
        stream: options.stream ?? "marketing",
        fromAddress: "news@verified.example.com",
        subject: "Example subject",
        status: "delivered",
        sentAt: options.sentAt === undefined ? SENT : options.sentAt,
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    return { id: message.id, contactId: contact.id, email: contact.email };
  }

  const input = (
    messageId: string,
    over: Partial<Parameters<typeof recordEngagement>[1]> = {},
  ): Parameters<typeof recordEngagement>[1] => ({
    messageId,
    type: "opened",
    at: at(3600),
    userAgent: BROWSER,
    network: "Example Home ISP",
    machine: MACHINE,
    ...over,
  });
  const eventsOf = (messageId: string) =>
    db.select().from(emailEvents).where(eq(emailEvents.messageId, messageId));

  it("saves an open by a person, in the account of the message", async () => {
    const m = await makeMessage();
    expect(await recordEngagement(db, input(m.id))).toEqual({
      ok: true,
      recorded: true,
      likelyMachine: false,
    });
    const rows = await eventsOf(m.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      accountId: a,
      type: "opened",
      likelyMachine: false,
      occurredAt: at(3600),
    });
  });

  it("saves a click, and tells the links of one email apart", async () => {
    const m = await makeMessage();
    await recordEngagement(db, input(m.id, { type: "clicked", linkKey: "aaaaaaaaaaaaaaaa" }));
    await recordEngagement(db, input(m.id, { type: "clicked", linkKey: "bbbbbbbbbbbbbbbb" }));
    expect((await eventsOf(m.id)).map((row) => row.type)).toEqual(["clicked", "clicked"]);
  });

  it("marks a program and still saves the event", async () => {
    const m = await makeMessage();
    for (const [userAgent, network, seconds] of [
      ["Mimecast Link Scanner", "Example Home ISP", 3600],
      [BROWSER, "Apple Inc.", 3600],
      [BROWSER, "Example Home ISP", 4],
    ] as const) {
      const result = await recordEngagement(
        db,
        input(m.id, {
          userAgent,
          network,
          at: at(seconds),
          linkKey: `k${seconds}${network}`.slice(0, 16),
        }),
      );
      expect(result).toMatchObject({ ok: true, likelyMachine: true });
    }
    const rows = await eventsOf(m.id);
    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.likelyMachine)).toBe(true);
  });

  it("marks a request when the email has no send time", async () => {
    const m = await makeMessage({ sentAt: null });
    expect(await recordEngagement(db, input(m.id))).toMatchObject({ likelyMachine: true });
  });

  it("saves one event for the same thing in one hour, and a person and a program separately", async () => {
    const m = await makeMessage();
    const first = await recordEngagement(db, input(m.id));
    const again = await recordEngagement(db, input(m.id, { at: at(3700) }));
    expect(first).toMatchObject({ recorded: true });
    expect(again).toMatchObject({ ok: true, recorded: false });
    // A program in the same hour is a different event.
    const program = await recordEngagement(db, input(m.id, { userAgent: "curl/8.0" }));
    expect(program).toMatchObject({ recorded: true, likelyMachine: true });
    // The next hour is a new event for the person.
    const later = await recordEngagement(db, input(m.id, { at: at(3600 * 3) }));
    expect(later).toMatchObject({ recorded: true });
    expect(await eventsOf(m.id)).toHaveLength(3);
  });

  it("saves an open and a click of the same email in the same hour as two events, with no link key", async () => {
    const m = await makeMessage();
    const open = await recordEngagement(db, input(m.id, { type: "opened" }));
    const click = await recordEngagement(db, input(m.id, { type: "clicked" }));
    expect(open).toMatchObject({ recorded: true });
    expect(click).toMatchObject({ recorded: true });
    expect((await eventsOf(m.id)).map((row) => row.type).sort()).toEqual(["clicked", "opened"]);
  });

  it("saves one event at a time when the same open comes together", async () => {
    const m = await makeMessage();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => recordEngagement(db, input(m.id))),
    );
    expect(results.filter((result) => result.ok && result.recorded)).toHaveLength(1);
    expect(await eventsOf(m.id)).toHaveLength(1);
  });

  it("knows nothing about a message that is not there, and a transactional email", async () => {
    const missing = await recordEngagement(db, input("msg_doesnotexist"));
    expect(missing).toMatchObject({ ok: false, error: { code: "message_not_found" } });
    const transactional = await makeMessage({ stream: "transactional" });
    expect(await recordEngagement(db, input(transactional.id))).toMatchObject({
      ok: false,
      error: { code: "message_not_found" },
    });
    expect(await eventsOf(transactional.id)).toEqual([]);
  });

  it("saves the event in the account that owns the message, never another", async () => {
    const mine = await makeMessage({ accountId: a });
    const theirs = await makeMessage({ accountId: b });
    await recordEngagement(db, input(mine.id));
    await recordEngagement(db, input(theirs.id));
    expect((await eventsOf(mine.id))[0]?.accountId).toBe(a);
    expect((await eventsOf(theirs.id))[0]?.accountId).toBe(b);
  });

  it("changes nothing else: no status, no contact, no suppression, no log entry", async () => {
    const m = await makeMessage();
    const before = {
      message: await db.select().from(messages).where(eq(messages.id, m.id)),
      contact: await db.select().from(contacts).where(eq(contacts.id, m.contactId)),
      suppressions: await db.select().from(suppressions).where(eq(suppressions.accountId, a)),
    };
    await recordEngagement(db, input(m.id));
    await recordEngagement(db, input(m.id, { type: "clicked", linkKey: "cccccccccccccccc" }));
    await recordEngagement(db, input(m.id, { userAgent: "curl/8.0" }));
    expect(await db.select().from(messages).where(eq(messages.id, m.id))).toEqual(before.message);
    expect(await db.select().from(contacts).where(eq(contacts.id, m.contactId))).toEqual(
      before.contact,
    );
    expect(await db.select().from(suppressions).where(eq(suppressions.accountId, a))).toEqual(
      before.suppressions,
    );
    expect(
      await db.select().from(activityLogEntries).where(eq(activityLogEntries.targetId, m.id)),
    ).toEqual([]);
  });

  it("never writes an address, a user agent or a network name in the event", async () => {
    const m = await makeMessage();
    await recordEngagement(
      db,
      input(m.id, { userAgent: "Secret-Agent/1.0", network: "Secret Network" }),
    );
    const text = JSON.stringify(await eventsOf(m.id));
    expect(text).not.toContain(m.email);
    expect(text).not.toContain("Secret");
  });
});

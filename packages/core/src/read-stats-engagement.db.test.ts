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
  sql,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { getStatsAs } from "./read-stats.js";

// Opens and clicks in the stats of a time, only with `include: "engagement"` (D-145).
// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const SINCE = new Date("2026-12-10T00:00:00.000Z");
const UNTIL = new Date("2026-12-20T00:00:00.000Z");
const ZERO = { opened: 0, clicked: 0, likelyMachineOpened: 0, likelyMachineClicked: 0 };

describe("getStatsAs with engagement", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Stats Engagement ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({ accountId: account.id, name: "verified.example.com", status: "verified" })
      .returning();
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: account.id, email: `statseng${++counter}@example.org` })
      .returning();
    if (!domain || !contact) throw new Error("Setup failed.");
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId: account.id,
        domainId: domain.id,
        fromEmail: "news@verified.example.com",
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
        subject: "News",
        bodyText: "Hello.",
        status: "sending",
      })
      .returning();
    if (!broadcast) throw new Error("Setup failed.");
    return {
      accountId: account.id,
      domainId: domain.id,
      contactId: contact.id,
      senderId: sender.id,
      broadcastId: broadcast.id,
    };
  }
  type Setup = Awaited<ReturnType<typeof makeAccount>>;

  const caller = (setup: Setup, scopes: KeyCaller["scopes"] = ["emails:read"]): KeyCaller => ({
    kind: "key",
    accountId: setup.accountId,
    keyId: "key_example",
    scopes,
  });

  async function addMessage(
    setup: Setup,
    options: {
      stream?: "transactional" | "marketing";
      createdAt?: string;
      contactId?: string;
      domainId?: string;
      broadcast?: boolean;
    } = {},
  ) {
    const [message] = await db
      .insert(messages)
      .values({
        accountId: setup.accountId,
        domainId: options.domainId ?? setup.domainId,
        contactId: options.contactId ?? setup.contactId,
        stream: options.stream ?? "marketing",
        fromAddress: "news@verified.example.com",
        subject: "Example subject",
        status: "delivered",
        ...(options.broadcast ? { broadcastId: setup.broadcastId } : {}),
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    if (options.createdAt !== undefined) {
      await db.execute(
        sql`update messages set created_at = ${options.createdAt}::timestamptz where id = ${message.id}`,
      );
    }
    return message.id;
  }

  async function addEvent(
    setup: Setup,
    messageId: string,
    type: "opened" | "clicked" | "delivered",
    at: string,
    likelyMachine = false,
  ) {
    await db.insert(emailEvents).values({
      accountId: setup.accountId,
      messageId,
      type,
      sourceEventId: `stats-eng-${++counter}`,
      occurredAt: new Date(at),
      likelyMachine,
    });
  }

  const stats = async (
    setup: Setup,
    extra: Partial<Parameters<typeof getStatsAs>[2]> = {},
    scopes?: KeyCaller["scopes"],
  ) => {
    const result = await getStatsAs(db, caller(setup, scopes), {
      since: SINCE,
      until: UNTIL,
      ...extra,
    });
    if (!result.ok) throw new Error(`Unexpected error: ${result.error.code}`);
    return result.stats;
  };

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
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

  it("leaves the field out, in the whole answer, the days and the streams, unless it is asked for", async () => {
    const setup = await makeAccount();
    const one = await addMessage(setup);
    await addEvent(setup, one, "opened", "2026-12-12T09:00:00Z");
    const plain = await stats(setup, { interval: "day", groupBy: "stream" });
    expect(plain).not.toHaveProperty("engagement");
    for (const day of plain.days ?? []) expect(day).not.toHaveProperty("engagement");
    expect(plain.byStream?.marketing).not.toHaveProperty("engagement");
    expect(plain.byStream?.transactional).not.toHaveProperty("engagement");
  });

  it("counts emails and not events, and keeps programs apart", async () => {
    const setup = await makeAccount();
    const one = await addMessage(setup);
    const two = await addMessage(setup);
    for (let i = 0; i < 3; i++) await addEvent(setup, one, "opened", `2026-12-12T09:0${i}:00Z`);
    await addEvent(setup, one, "clicked", "2026-12-12T10:00:00Z");
    await addEvent(setup, two, "opened", "2026-12-12T11:00:00Z", true);
    await addEvent(setup, two, "clicked", "2026-12-12T11:05:00Z", true);
    const answer = await stats(setup, { include: "engagement" });
    expect(answer.engagement).toEqual({
      opened: 1,
      clicked: 1,
      likelyMachineOpened: 1,
      likelyMachineClicked: 1,
    });
  });

  it("does not count opens and clicks as events of SES, and does not count delivery news as engagement", async () => {
    const setup = await makeAccount();
    const one = await addMessage(setup);
    await addEvent(setup, one, "opened", "2026-12-12T09:00:00Z");
    await addEvent(setup, one, "delivered", "2026-12-12T09:01:00Z");
    const answer = await stats(setup, { include: "engagement" });
    expect(answer.events.total).toBe(1);
    expect(answer.events.byType.delivered).toBe(1);
    expect(answer.engagement).toEqual({ ...ZERO, opened: 1 });
  });

  it("uses the time of the open, and takes the start and not the end", async () => {
    const setup = await makeAccount();
    // The email is older than the time. Only the time of the open counts.
    const old = await addMessage(setup, { createdAt: "2026-11-01T00:00:00Z" });
    const inside = await addMessage(setup);
    const edge = await addMessage(setup);
    await addEvent(setup, old, "opened", "2026-12-15T00:00:00Z");
    await addEvent(setup, inside, "opened", "2026-12-10T00:00:00Z");
    await addEvent(setup, edge, "opened", "2026-12-20T00:00:00Z");
    await addEvent(setup, edge, "clicked", "2026-12-09T23:59:59Z");
    const answer = await stats(setup, { include: "engagement" });
    expect(answer.engagement).toEqual({ ...ZERO, opened: 2 });
  });

  it("gives each UTC day its own numbers, zeros for a day with none, and counts an email on each day it was opened", async () => {
    const setup = await makeAccount();
    const one = await addMessage(setup);
    await addEvent(setup, one, "opened", "2026-12-11T23:30:00Z");
    await addEvent(setup, one, "opened", "2026-12-12T00:30:00Z");
    const answer = await stats(setup, { include: "engagement", interval: "day" });
    const byDay = Object.fromEntries((answer.days ?? []).map((d) => [d.day, d.engagement]));
    expect(Object.keys(byDay)).toHaveLength(10);
    expect(byDay["2026-12-11"]).toEqual({ ...ZERO, opened: 1 });
    expect(byDay["2026-12-12"]).toEqual({ ...ZERO, opened: 1 });
    expect(byDay["2026-12-13"]).toEqual(ZERO);
    // The email counts once in the whole, and on each day.
    expect(answer.engagement).toEqual({ ...ZERO, opened: 1 });
  });

  it("gives both streams their own numbers, by the stream of the email", async () => {
    const setup = await makeAccount();
    const marketing = await addMessage(setup, { stream: "marketing" });
    const transactional = await addMessage(setup, { stream: "transactional" });
    await addEvent(setup, marketing, "opened", "2026-12-12T09:00:00Z");
    await addEvent(setup, marketing, "clicked", "2026-12-12T09:05:00Z", true);
    await addEvent(setup, transactional, "opened", "2026-12-12T10:00:00Z");
    const answer = await stats(setup, { include: "engagement", groupBy: "stream" });
    expect(answer.byStream?.marketing.engagement).toEqual({
      ...ZERO,
      opened: 1,
      likelyMachineClicked: 1,
    });
    expect(answer.byStream?.transactional.engagement).toEqual({ ...ZERO, opened: 1 });
  });

  it("gives both streams zeros when there is nothing", async () => {
    const setup = await makeAccount();
    const answer = await stats(setup, { include: "engagement", groupBy: "stream" });
    expect(answer.engagement).toEqual(ZERO);
    expect(answer.byStream?.marketing.engagement).toEqual(ZERO);
    expect(answer.byStream?.transactional.engagement).toEqual(ZERO);
  });

  it("follows the filters of the stats: domain, stream, contact and broadcast", async () => {
    const setup = await makeAccount();
    const [otherDomain] = await db
      .insert(domains)
      .values({ accountId: setup.accountId, name: "other.example.com", status: "verified" })
      .returning();
    const [otherContact] = await db
      .insert(contacts)
      .values({ accountId: setup.accountId, email: `statsengother${++counter}@example.org` })
      .returning();
    if (!otherDomain || !otherContact) throw new Error("Setup failed.");
    const base = await addMessage(setup, { stream: "marketing", broadcast: true });
    const elsewhere = await addMessage(setup, {
      stream: "transactional",
      domainId: otherDomain.id,
    });
    const someoneElse = await addMessage(setup, {
      stream: "marketing",
      contactId: otherContact.id,
    });
    for (const id of [base, elsewhere, someoneElse]) {
      await addEvent(setup, id, "opened", "2026-12-12T09:00:00Z");
    }
    const count = async (extra: Partial<Parameters<typeof getStatsAs>[2]>) =>
      (await stats(setup, { include: "engagement", ...extra })).engagement?.opened;
    expect(await count({})).toBe(3);
    expect(await count({ domainId: otherDomain.id })).toBe(1);
    expect(await count({ stream: "transactional" })).toBe(1);
    expect(await count({ stream: "marketing" })).toBe(2);
    expect(await count({ contactId: otherContact.id })).toBe(1);
    expect(await count({ broadcastId: setup.broadcastId })).toBe(1);
    expect(await count({ domainId: otherDomain.id, stream: "marketing" })).toBe(0);
  });

  it("never counts the opens of another account", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const theirMessage = await addMessage(theirs);
    await addEvent(theirs, theirMessage, "opened", "2026-12-12T09:00:00Z");
    const answer = await stats(mine, { include: "engagement", interval: "day", groupBy: "stream" });
    expect(answer.engagement).toEqual(ZERO);
    for (const day of answer.days ?? []) expect(day.engagement).toEqual(ZERO);
    expect(answer.byStream?.marketing.engagement).toEqual(ZERO);
    // A filter that names the other account's ID matches nothing.
    const crossed = await stats(mine, { include: "engagement", domainId: theirs.domainId });
    expect(crossed.engagement).toEqual(ZERO);
  });

  it("still needs the emails:read scope, and writes nothing to the activity log", async () => {
    const setup = await makeAccount();
    const refused = await getStatsAs(db, caller(setup, ["contacts:read"]), {
      since: SINCE,
      until: UNTIL,
      include: "engagement",
    });
    expect(refused).toMatchObject({ ok: false, error: { code: "missing_scope" } });
    await stats(setup, { include: "engagement", interval: "day", groupBy: "stream" });
    expect(
      await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, setup.accountId)),
    ).toEqual([]);
  });
});

import {
  accounts,
  activityLogEntries,
  contacts,
  createDb,
  type Db,
  domains,
  emailEvents,
  eq,
  messages,
  sql,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { DEFAULT_PAGE_SIZE, encodeCursor, MAX_PAGE_SIZE } from "./cursor.js";
import { searchEventsAs } from "./search-events.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

type EventType =
  "delivered" | "hard_bounce" | "soft_bounce" | "complaint" | "reject" | "delivery_delay";

describe("searchEventsAs", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Events ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({ accountId: account.id, name: "verified.example.com", status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: account.id, email: `events${++counter}@example.org` })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        accountId: account.id,
        domainId: domain.id,
        contactId: contact.id,
        stream: "transactional",
        fromAddress: "hello@verified.example.com",
        subject: "Example subject",
        status: "sent",
        sesMessageId: "ses-example-secret-id",
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    return {
      accountId: account.id,
      domainId: domain.id,
      contactId: contact.id,
      messageId: message.id,
      address: contact.email,
    };
  }
  type Setup = Awaited<ReturnType<typeof makeAccount>>;

  const caller = (setup: Setup, scopes: KeyCaller["scopes"] = ["emails:read"]): KeyCaller => ({
    kind: "key",
    accountId: setup.accountId,
    keyId: "key_example",
    scopes,
  });

  // Adds one event. `at` is when it happened, to the microsecond, as Postgres text.
  async function addEvent(
    setup: Setup,
    options: { at?: string; type?: EventType; messageId?: string; id?: string } = {},
  ) {
    const [event] = await db
      .insert(emailEvents)
      .values({
        ...(options.id === undefined ? {} : { id: options.id }),
        accountId: setup.accountId,
        messageId: options.messageId ?? setup.messageId,
        type: options.type ?? "delivered",
        sourceEventId: `search-source-${++counter}`,
        occurredAt: new Date("2026-12-01T00:00:00.000Z"),
      })
      .returning();
    if (!event) throw new Error("Setup failed.");
    if (options.at !== undefined) {
      await db.execute(
        sql`update email_events set occurred_at = ${options.at}::timestamptz where id = ${event.id}`,
      );
    }
    return event.id;
  }

  async function readAll(setup: Setup, limit: number, extra: object = {}) {
    const ids: string[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 50; pages++) {
      const result = await searchEventsAs(db, caller(setup), {
        limit,
        ...(cursor === undefined ? {} : { cursor }),
        ...extra,
      });
      if (!result.ok) throw new Error(`The page failed: ${result.error.code}`);
      ids.push(...result.events.map((event) => event.id));
      if (result.nextCursor === null) return ids;
      cursor = result.nextCursor;
    }
    throw new Error("The list did not end.");
  }

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives an empty page and no cursor for an account with no event", async () => {
    const setup = await makeAccount();
    expect(await searchEventsAs(db, caller(setup), {})).toEqual({
      ok: true,
      events: [],
      nextCursor: null,
    });
  });

  it("gives each event with its email ID, type and time, and no address and no SES ID", async () => {
    const setup = await makeAccount();
    const id = await addEvent(setup, { type: "hard_bounce", at: "2026-12-22T09:00:09.000000Z" });
    const result = await searchEventsAs(db, caller(setup), {});
    expect(result).toEqual({
      ok: true,
      events: [
        {
          id,
          messageId: setup.messageId,
          type: "hard_bounce",
          occurredAt: new Date("2026-12-22T09:00:09.000Z"),
          likelyMachine: false,
        },
      ],
      nextCursor: null,
    });
    const text = JSON.stringify(result);
    expect(text).not.toContain(setup.address);
    expect(text).not.toContain("ses-example-secret-id");
  });

  it("gives the newest event first, by when it happened and not by when it was saved", async () => {
    const setup = await makeAccount();
    const saved1 = await addEvent(setup, { at: "2026-12-21T09:00:00.000000Z" });
    const saved2 = await addEvent(setup, { at: "2026-12-23T09:00:00.000000Z" });
    const saved3 = await addEvent(setup, { at: "2026-12-22T09:00:00.000000Z" });
    const result = await searchEventsAs(db, caller(setup), {});
    expect(result.ok && result.events.map((event) => event.id)).toEqual([saved2, saved3, saved1]);
  });

  it("walks every event once, in order, across pages of different sizes", async () => {
    const setup = await makeAccount();
    const made: string[] = [];
    for (let day = 1; day <= 7; day++) {
      made.push(await addEvent(setup, { at: `2026-12-0${day}T09:00:00.000000Z` }));
    }
    for (const limit of [1, 2, 3, 7, 8, 100]) {
      expect(await readAll(setup, limit)).toEqual([...made].reverse());
    }
  });

  it("does not skip or repeat events inside the same millisecond", async () => {
    const setup = await makeAccount();
    const a = await addEvent(setup, { at: "2026-12-22T09:00:00.123100Z" });
    const b = await addEvent(setup, { at: "2026-12-22T09:00:00.123456Z" });
    const c = await addEvent(setup, { at: "2026-12-22T09:00:00.123999Z" });
    const before = await addEvent(setup, { at: "2026-12-22T09:00:00.122999Z" });
    expect(await readAll(setup, 1)).toEqual([c, b, a, before]);
  });

  it("does not skip or repeat events at the very same moment, and breaks the tie by ID", async () => {
    const setup = await makeAccount();
    // The IDs are chosen, and made in a different order than their sort order, so the order that
    // Postgres stores the rows in is not the order that we must give them in.
    const idOf = (suffix: string) => `evt_${"A".repeat(23)}${suffix}`;
    for (const suffix of ["c", "a", "e", "b", "d"]) {
      await addEvent(setup, { id: idOf(suffix), at: "2026-12-22T09:00:00.500000Z" });
    }
    const expected = ["e", "d", "c", "b", "a"].map(idOf);
    expect(await readAll(setup, 2)).toEqual(expected);
    expect(await readAll(setup, 1)).toEqual(expected);

    // The index already gives ties in ID order, so the explicit sort by ID shows only when
    // Postgres does not use the index. This reads again with the index switched off, inside one
    // transaction, so the check does not depend on the plan that Postgres picks.
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local enable_indexscan = off`);
      await tx.execute(sql`set local enable_bitmapscan = off`);
      await tx.execute(sql`set local enable_indexonlyscan = off`);
      const ids: string[] = [];
      let cursor: string | undefined;
      for (let pages = 0; pages < 10; pages++) {
        const result = await searchEventsAs(tx as unknown as Db, caller(setup), {
          limit: 2,
          ...(cursor === undefined ? {} : { cursor }),
        });
        if (!result.ok) throw new Error("The page failed.");
        ids.push(...result.events.map((event) => event.id));
        if (result.nextCursor === null) break;
        cursor = result.nextCursor;
      }
      expect(ids).toEqual(expected);
    });
  });

  it("says there is a next page only when there is one", async () => {
    const setup = await makeAccount();
    await addEvent(setup);
    await addEvent(setup);
    const exact = await searchEventsAs(db, caller(setup), { limit: 2 });
    const short = await searchEventsAs(db, caller(setup), { limit: 1 });
    expect(exact.ok && exact.nextCursor).toBeNull();
    expect(short.ok && typeof short.nextCursor).toBe("string");
  });

  it("gives a page of the default size when the limit is not given", async () => {
    const setup = await makeAccount();
    for (let i = 0; i < DEFAULT_PAGE_SIZE + 2; i++) await addEvent(setup);
    const result = await searchEventsAs(db, caller(setup), {});
    expect(result.ok && result.events).toHaveLength(DEFAULT_PAGE_SIZE);
    expect(result.ok && result.nextCursor).not.toBeNull();
  });

  it("filters by type, and the filter works with the cursor", async () => {
    const setup = await makeAccount();
    const d1 = await addEvent(setup, { type: "delivered", at: "2026-12-20T09:00:00.000000Z" });
    await addEvent(setup, { type: "hard_bounce", at: "2026-12-21T09:00:00.000000Z" });
    const d2 = await addEvent(setup, { type: "delivered", at: "2026-12-22T09:00:00.000000Z" });
    expect(await readAll(setup, 1, { type: "delivered" })).toEqual([d2, d1]);
    expect(await readAll(setup, 5, { type: "complaint" })).toEqual([]);
    for (const type of ["soft_bounce", "reject", "delivery_delay"] as const) {
      const id = await addEvent(setup, { type });
      expect(await readAll(setup, 5, { type })).toEqual([id]);
    }
  });

  it("filters by email ID", async () => {
    const setup = await makeAccount();
    const [other] = await db
      .insert(messages)
      .values({
        accountId: setup.accountId,
        domainId: setup.domainId,
        contactId: setup.contactId,
        stream: "transactional",
        fromAddress: "hello@verified.example.com",
        subject: "Another subject",
      })
      .returning();
    if (!other) throw new Error("Setup failed.");
    const mine = await addEvent(setup, { at: "2026-12-20T09:00:00.000000Z" });
    const theirs = await addEvent(setup, {
      messageId: other.id,
      at: "2026-12-21T09:00:00.000000Z",
    });
    expect(await readAll(setup, 5, { messageId: setup.messageId })).toEqual([mine]);
    expect(await readAll(setup, 5, { messageId: other.id })).toEqual([theirs]);
  });

  it("filters by time: since is included and until is not", async () => {
    const setup = await makeAccount();
    const d20 = await addEvent(setup, { at: "2026-12-20T09:00:00.000000Z" });
    const d21 = await addEvent(setup, { at: "2026-12-21T09:00:00.000000Z" });
    const d22 = await addEvent(setup, { at: "2026-12-22T09:00:00.000000Z" });
    const t = (day: number) => new Date(`2026-12-${day}T09:00:00.000Z`);
    expect(await readAll(setup, 10, { since: t(21) })).toEqual([d22, d21]);
    expect(await readAll(setup, 10, { until: t(22) })).toEqual([d21, d20]);
    expect(await readAll(setup, 10, { since: t(21), until: t(22) })).toEqual([d21]);
    expect(await readAll(setup, 10, { since: t(22), until: t(21) })).toEqual([]);
    expect(await readAll(setup, 1, { since: t(20), until: t(23) })).toEqual([d22, d21, d20]);
  });

  it("never gives an event of another account, and a cursor does not reach into one", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const own = await addEvent(mine, { at: "2026-12-21T09:00:00.000000Z" });
    const other = await addEvent(theirs, { at: "2026-12-22T09:00:00.000000Z" });
    expect(await readAll(mine, 10)).toEqual([own]);
    const result = await searchEventsAs(db, caller(mine), {
      cursor: encodeCursor("2026-12-22T09:00:00.000000Z", other),
    });
    expect(result.ok && result.events.map((event) => event.id)).toEqual([own]);
  });

  it("gives an empty page for the email ID of another account, the same as for one that does not exist", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    await addEvent(theirs);
    const other = await searchEventsAs(db, caller(mine), { messageId: theirs.messageId });
    const missing = await searchEventsAs(db, caller(mine), {
      messageId: "msg_doesnotexist000000000000",
    });
    expect(other).toEqual({ ok: true, events: [], nextCursor: null });
    expect(other).toEqual(missing);
  });

  it("refuses a key without the emails:read scope, and reads nothing", async () => {
    const setup = await makeAccount();
    await addEvent(setup);
    expect(await searchEventsAs(db, caller(setup, ["emails:send"]), {})).toEqual({
      ok: false,
      error: {
        code: "missing_scope",
        message: "This API key cannot read emails. Use a key with the emails:read scope.",
      },
    });
  });

  it("checks the scope before the limit and the cursor", async () => {
    const setup = await makeAccount();
    const result = await searchEventsAs(db, caller(setup, []), { limit: 0, cursor: "x" });
    expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
  });

  it.each([0, -1, MAX_PAGE_SIZE + 1, 2.5, Number.NaN])(
    "refuses the limit %s with invalid_limit",
    async (limit) => {
      const setup = await makeAccount();
      expect(await searchEventsAs(db, caller(setup), { limit })).toMatchObject({
        ok: false,
        error: { code: "invalid_limit", field: "limit" },
      });
    },
  );

  it.each(["", "abc", "!!!"])("refuses the cursor %j with invalid_cursor", async (cursor) => {
    const setup = await makeAccount();
    expect(await searchEventsAs(db, caller(setup), { cursor })).toMatchObject({
      ok: false,
      error: { code: "invalid_cursor", field: "cursor" },
    });
  });

  it("refuses a cursor made for the email list", async () => {
    const setup = await makeAccount();
    const result = await searchEventsAs(db, caller(setup), {
      cursor: encodeCursor("2026-12-22T09:00:00.000000Z", "msg_abcdefghijklmnopqrstuvwx"),
    });
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_cursor" } });
  });

  it("writes nothing to the activity log", async () => {
    const setup = await makeAccount();
    await addEvent(setup);
    await searchEventsAs(db, caller(setup), {});
    expect(
      await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, setup.accountId)),
    ).toEqual([]);
  });
});

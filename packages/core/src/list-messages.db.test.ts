import {
  accounts,
  activityLogEntries,
  apiKeys,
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
import { encodeCursor } from "./cursor.js";
import { DEFAULT_PAGE_SIZE, listMessagesAs, MAX_PAGE_SIZE } from "./list-messages.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("listMessagesAs", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example List ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({ accountId: account.id, name: "verified.example.com", status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    return { accountId: account.id, domainId: domain.id };
  }
  type Setup = Awaited<ReturnType<typeof makeAccount>>;

  const caller = (setup: Setup, scopes: KeyCaller["scopes"] = ["emails:read"]): KeyCaller => ({
    kind: "key",
    accountId: setup.accountId,
    keyId: "key_example",
    scopes,
  });

  // Adds one email. `at` sets the time it was made, to the microsecond, as Postgres text.
  async function addMessage(
    setup: Setup,
    options: {
      at?: string;
      status?: "queued" | "sent" | "delivered" | "bounced" | "complained" | "failed";
      stream?: "transactional" | "marketing";
      subject?: string;
      id?: string;
    } = {},
  ) {
    const to = `person${++counter}@example.org`;
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: setup.accountId, email: to })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        ...(options.id === undefined ? {} : { id: options.id }),
        accountId: setup.accountId,
        domainId: setup.domainId,
        contactId: contact.id,
        stream: options.stream ?? "transactional",
        fromAddress: "hello@verified.example.com",
        fromName: "Example Team",
        subject: options.subject ?? "Example subject",
        status: options.status ?? "queued",
        sesMessageId: "ses-example-secret-id",
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    if (options.at !== undefined) {
      await db.execute(
        sql`update messages set created_at = ${options.at}::timestamptz where id = ${message.id}`,
      );
    }
    return { id: message.id, to };
  }

  // Reads every page until the end, with the page size given, and gives the IDs in order.
  async function readAll(setup: Setup, limit: number, extra: object = {}) {
    const ids: string[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 50; pages++) {
      const result = await listMessagesAs(db, caller(setup), {
        limit,
        ...(cursor === undefined ? {} : { cursor }),
        ...extra,
      });
      if (!result.ok) throw new Error(`The page failed: ${result.error.code}`);
      ids.push(...result.messages.map((message) => message.id));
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
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives an empty page and no cursor for an account with no email", async () => {
    const setup = await makeAccount();
    expect(await listMessagesAs(db, caller(setup), {})).toEqual({
      ok: true,
      messages: [],
      nextCursor: null,
    });
  });

  it("gives each email with its sender, recipient and subject, and no body, events or SES ID", async () => {
    const setup = await makeAccount();
    const message = await addMessage(setup, { status: "sent", subject: "Your receipt" });

    const result = await listMessagesAs(db, caller(setup), {});

    expect(result).toEqual({
      ok: true,
      messages: [
        {
          id: message.id,
          stream: "transactional",
          status: "sent",
          from: "hello@verified.example.com",
          fromName: "Example Team",
          replyTo: null,
          tags: [],
          to: message.to,
          subject: "Your receipt",
          createdAt: expect.any(Date),
          sentAt: null,
          failureCode: null,
          broadcastId: null,
        },
      ],
      nextCursor: null,
    });
    expect(JSON.stringify(result)).not.toContain("ses-example-secret-id");
  });

  it("gives the newest email first", async () => {
    const setup = await makeAccount();
    const old = await addMessage(setup, { at: "2026-12-20T09:00:00.000000Z" });
    const newest = await addMessage(setup, { at: "2026-12-22T09:00:00.000000Z" });
    const middle = await addMessage(setup, { at: "2026-12-21T09:00:00.000000Z" });

    const result = await listMessagesAs(db, caller(setup), {});

    expect(result.ok && result.messages.map((message) => message.id)).toEqual([
      newest.id,
      middle.id,
      old.id,
    ]);
  });

  it("walks every email once, in order, across pages of different sizes", async () => {
    const setup = await makeAccount();
    const made: string[] = [];
    for (let day = 1; day <= 7; day++) {
      made.push((await addMessage(setup, { at: `2026-12-0${day}T09:00:00.000000Z` })).id);
    }
    const newestFirst = [...made].reverse();
    for (const limit of [1, 2, 3, 7, 8, 100]) {
      expect(await readAll(setup, limit)).toEqual(newestFirst);
    }
  });

  it("does not skip or repeat emails made inside the same millisecond", async () => {
    const setup = await makeAccount();
    const a = await addMessage(setup, { at: "2026-12-22T09:00:00.123100Z" });
    const b = await addMessage(setup, { at: "2026-12-22T09:00:00.123456Z" });
    const c = await addMessage(setup, { at: "2026-12-22T09:00:00.123999Z" });
    const before = await addMessage(setup, { at: "2026-12-22T09:00:00.122999Z" });

    expect(await readAll(setup, 1)).toEqual([c.id, b.id, a.id, before.id]);
  });

  it("does not skip or repeat emails made at the very same moment, and breaks the tie by ID", async () => {
    const setup = await makeAccount();
    // The IDs are chosen, and made in a different order than their sort order, so the order that
    // Postgres stores the rows in is not the order that we must give them in.
    const idOf = (suffix: string) => `msg_${"A".repeat(23)}${suffix}`;
    for (const suffix of ["c", "a", "e", "b", "d"]) {
      await addMessage(setup, { id: idOf(suffix), at: "2026-12-22T09:00:00.500000Z" });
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
        const result = await listMessagesAs(tx as unknown as Db, caller(setup), {
          limit: 2,
          ...(cursor === undefined ? {} : { cursor }),
        });
        if (!result.ok) throw new Error("The page failed.");
        ids.push(...result.messages.map((message) => message.id));
        if (result.nextCursor === null) break;
        cursor = result.nextCursor;
      }
      expect(ids).toEqual(expected);
    });
  });

  it("says there is a next page only when there is one", async () => {
    const setup = await makeAccount();
    await addMessage(setup, { at: "2026-12-20T09:00:00.000000Z" });
    await addMessage(setup, { at: "2026-12-21T09:00:00.000000Z" });

    const exact = await listMessagesAs(db, caller(setup), { limit: 2 });
    const short = await listMessagesAs(db, caller(setup), { limit: 1 });

    expect(exact.ok && exact.nextCursor).toBeNull();
    expect(short.ok && typeof short.nextCursor).toBe("string");
  });

  it("gives a page of the default size when the limit is not given", async () => {
    const setup = await makeAccount();
    for (let i = 0; i < DEFAULT_PAGE_SIZE + 2; i++) await addMessage(setup);
    const result = await listMessagesAs(db, caller(setup), {});
    expect(result.ok && result.messages).toHaveLength(DEFAULT_PAGE_SIZE);
    expect(result.ok && result.nextCursor).not.toBeNull();
  });

  it("filters by status and by stream, and the filters work with the cursor", async () => {
    const setup = await makeAccount();
    const delivered1 = await addMessage(setup, {
      status: "delivered",
      at: "2026-12-20T09:00:00.000000Z",
    });
    await addMessage(setup, { status: "bounced", at: "2026-12-21T09:00:00.000000Z" });
    const delivered2 = await addMessage(setup, {
      status: "delivered",
      at: "2026-12-22T09:00:00.000000Z",
    });
    const marketing = await addMessage(setup, {
      status: "delivered",
      stream: "marketing",
      at: "2026-12-23T09:00:00.000000Z",
    });

    expect(await readAll(setup, 1, { status: "delivered" })).toEqual([
      marketing.id,
      delivered2.id,
      delivered1.id,
    ]);
    expect(await readAll(setup, 1, { status: "delivered", stream: "transactional" })).toEqual([
      delivered2.id,
      delivered1.id,
    ]);
    expect(await readAll(setup, 5, { stream: "marketing" })).toEqual([marketing.id]);
    expect(await readAll(setup, 5, { status: "complained" })).toEqual([]);
  });

  it("never gives an email of another account, and a cursor does not reach into one", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const own = await addMessage(mine, { at: "2026-12-21T09:00:00.000000Z" });
    const other = await addMessage(theirs, { at: "2026-12-22T09:00:00.000000Z" });
    const otherOlder = await addMessage(theirs, { at: "2026-12-20T09:00:00.000000Z" });

    expect(await readAll(mine, 10)).toEqual([own.id]);
    // A cursor that points at the other account's email still lists only my emails.
    const result = await listMessagesAs(db, caller(mine), {
      cursor: encodeCursor("2026-12-22T09:00:00.000000Z", other.id),
    });
    expect(result.ok && result.messages.map((message) => message.id)).toEqual([own.id]);
    const older = await listMessagesAs(db, caller(mine), {
      cursor: encodeCursor("2026-12-22T09:00:00.000001Z", otherOlder.id),
    });
    expect(older.ok && older.messages.map((message) => message.id)).toEqual([own.id]);
  });

  it("refuses a key without the emails:read scope, and reads nothing", async () => {
    const setup = await makeAccount();
    await addMessage(setup);
    const result = await listMessagesAs(db, caller(setup, ["emails:send"]), {});
    expect(result).toEqual({
      ok: false,
      error: {
        code: "missing_scope",
        message: "This API key cannot read emails. Use a key with the emails:read scope.",
      },
    });
  });

  it("checks the scope before the limit and the cursor", async () => {
    const setup = await makeAccount();
    const result = await listMessagesAs(db, caller(setup, []), { limit: 0, cursor: "x" });
    expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
  });

  it.each([0, -1, MAX_PAGE_SIZE + 1, 2.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "refuses the limit %s with invalid_limit",
    async (limit) => {
      const setup = await makeAccount();
      const result = await listMessagesAs(db, caller(setup), { limit });
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_limit", field: "limit" } });
    },
  );

  it("accepts the smallest and the largest limit", async () => {
    const setup = await makeAccount();
    expect((await listMessagesAs(db, caller(setup), { limit: 1 })).ok).toBe(true);
    expect((await listMessagesAs(db, caller(setup), { limit: MAX_PAGE_SIZE })).ok).toBe(true);
  });

  it.each(["", "abc", "!!!", "A".repeat(201)])(
    "refuses the cursor %j with invalid_cursor",
    async (cursor) => {
      const setup = await makeAccount();
      const result = await listMessagesAs(db, caller(setup), { cursor });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_cursor", field: "cursor" },
      });
    },
  );

  it("refuses a cursor that points at an ID of another kind", async () => {
    const setup = await makeAccount();
    const result = await listMessagesAs(db, caller(setup), {
      cursor: encodeCursor("2026-12-22T09:00:00.000000Z", "ctc_abcdefghijklmnopqrstuvwx"),
    });
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_cursor" } });
  });

  it("writes nothing to the activity log", async () => {
    const setup = await makeAccount();
    await addMessage(setup);
    await listMessagesAs(db, caller(setup), {});
    expect(
      await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, setup.accountId)),
    ).toEqual([]);
  });
});

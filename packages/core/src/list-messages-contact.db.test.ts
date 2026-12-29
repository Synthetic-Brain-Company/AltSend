import {
  accounts,
  activityLogEntries,
  apiKeys,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  messages,
  sql,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { listMessagesAs } from "./list-messages.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("listMessagesAs for one contact", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example List Contact ${++counter}` })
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
      contactId?: string;
    } = {},
  ) {
    const to = `person${++counter}@example.org`;
    const [contact] =
      options.contactId === undefined
        ? await db.insert(contacts).values({ accountId: setup.accountId, email: to }).returning()
        : [{ id: options.contactId }];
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
    return { id: message.id, to, contactId: contact.id };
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

  const t = (day: number) => new Date(`2026-12-${day}T09:00:00.000Z`);

  it("gives only the emails to the contact that was asked for, newest first", async () => {
    const setup = await makeAccount();
    const first = await addMessage(setup, { at: "2026-12-20T09:00:00.000000Z" });
    const other = await addMessage(setup, { at: "2026-12-21T09:00:00.000000Z" });
    const second = await addMessage(setup, {
      at: "2026-12-22T09:00:00.000000Z",
      contactId: first.contactId,
    });
    expect(await readAll(setup, 10, { contactId: first.contactId })).toEqual([second.id, first.id]);
    expect(await readAll(setup, 10, { contactId: other.contactId })).toEqual([other.id]);
  });

  it("gives the same list in the same order across pages", async () => {
    const setup = await makeAccount();
    const first = await addMessage(setup, { at: "2026-12-10T09:00:00.000000Z" });
    const ids = [first.id];
    for (let day = 11; day <= 15; day++) {
      ids.push(
        (
          await addMessage(setup, {
            at: `2026-12-${day}T09:00:00.000000Z`,
            contactId: first.contactId,
          })
        ).id,
      );
      await addMessage(setup, { at: `2026-12-${day}T10:00:00.000000Z` });
    }
    const expected = [...ids].reverse();
    expect(await readAll(setup, 1, { contactId: first.contactId })).toEqual(expected);
    expect(await readAll(setup, 4, { contactId: first.contactId })).toEqual(expected);
  });

  it("gives an empty page for a contact that has no email", async () => {
    const setup = await makeAccount();
    const [lonely] = await db
      .insert(contacts)
      .values({ accountId: setup.accountId, email: `lonely${++counter}@example.org` })
      .returning();
    await addMessage(setup, { at: "2026-12-20T09:00:00.000000Z" });
    expect(await readAll(setup, 10, { contactId: lonely?.id })).toEqual([]);
  });

  it("gives an empty page for a contact of another account, the same as for one that does not exist", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    await addMessage(mine, { at: "2026-12-20T09:00:00.000000Z" });
    const theirMessage = await addMessage(theirs, { at: "2026-12-20T09:00:00.000000Z" });
    const foreign = await listMessagesAs(db, caller(mine), { contactId: theirMessage.contactId });
    const missing = await listMessagesAs(db, caller(mine), { contactId: `ctc_${"A".repeat(24)}` });
    expect(foreign).toEqual({ ok: true, messages: [], nextCursor: null });
    expect(missing).toEqual(foreign);
  });

  it("works with the other filters and with a time range", async () => {
    const setup = await makeAccount();
    const first = await addMessage(setup, {
      at: "2026-12-20T09:00:00.000000Z",
      status: "failed",
    });
    const wanted = await addMessage(setup, {
      at: "2026-12-21T09:00:00.000000Z",
      status: "sent",
      stream: "marketing",
      contactId: first.contactId,
    });
    await addMessage(setup, {
      at: "2026-12-25T09:00:00.000000Z",
      status: "sent",
      stream: "marketing",
      contactId: first.contactId,
    });
    expect(
      await readAll(setup, 10, {
        contactId: first.contactId,
        status: "sent",
        stream: "marketing",
        since: t(20),
        until: t(23),
      }),
    ).toEqual([wanted.id]);
  });

  it("shows the address of the contact in each email, and no other", async () => {
    const setup = await makeAccount();
    const first = await addMessage(setup, { at: "2026-12-20T09:00:00.000000Z" });
    await addMessage(setup, { at: "2026-12-21T09:00:00.000000Z" });
    const result = await listMessagesAs(db, caller(setup), { contactId: first.contactId });
    expect(result.ok && result.messages.map((message) => message.to)).toEqual([first.to]);
  });

  it("has an index for the emails of one contact, with the account first", async () => {
    const rows = await db.execute<{ indexdef: string }>(
      sql`select indexdef from pg_indexes where indexname = 'messages_account_id_contact_id_created_at_idx'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.indexdef).toContain("(account_id, contact_id, created_at, id)");
  });

  it("gives all emails when no contact is sent", async () => {
    const setup = await makeAccount();
    const one = await addMessage(setup, { at: "2026-12-20T09:00:00.000000Z" });
    const two = await addMessage(setup, { at: "2026-12-21T09:00:00.000000Z" });
    expect(await readAll(setup, 10)).toEqual([two.id, one.id]);
  });
});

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

describe("listMessagesAs for one domain", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example List Domain ${++counter}` })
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
      domainId?: string;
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
        domainId: options.domainId ?? setup.domainId,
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

  // Another verified domain of the same account.
  async function addDomain(setup: Setup) {
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: setup.accountId,
        name: `other${++counter}.example.com`,
        status: "verified",
      })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    return domain.id;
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

  it("gives only the emails sent from the domain that was asked for, newest first", async () => {
    const setup = await makeAccount();
    const other = await addDomain(setup);
    const first = await addMessage(setup, { at: "2026-12-20T09:00:00.000000Z" });
    await addMessage(setup, { at: "2026-12-21T09:00:00.000000Z", domainId: other });
    const second = await addMessage(setup, { at: "2026-12-22T09:00:00.000000Z" });
    expect(await readAll(setup, 10, { domainId: setup.domainId })).toEqual([second.id, first.id]);
    expect(await readAll(setup, 10, { domainId: other })).toHaveLength(1);
  });

  it("gives the same list in the same order across pages", async () => {
    const setup = await makeAccount();
    const other = await addDomain(setup);
    const ids: string[] = [];
    for (let day = 10; day <= 15; day++) {
      ids.push((await addMessage(setup, { at: `2026-12-${day}T09:00:00.000000Z` })).id);
      await addMessage(setup, { at: `2026-12-${day}T10:00:00.000000Z`, domainId: other });
    }
    const expected = [...ids].reverse();
    expect(await readAll(setup, 1, { domainId: setup.domainId })).toEqual(expected);
    expect(await readAll(setup, 4, { domainId: setup.domainId })).toEqual(expected);
  });

  it("gives an empty page for a domain with no email", async () => {
    const setup = await makeAccount();
    const other = await addDomain(setup);
    await addMessage(setup, { at: "2026-12-20T09:00:00.000000Z" });
    expect(await readAll(setup, 10, { domainId: other })).toEqual([]);
  });

  it("gives an empty page for a domain of another account, the same as for one that does not exist", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    await addMessage(mine, { at: "2026-12-20T09:00:00.000000Z" });
    await addMessage(theirs, { at: "2026-12-20T09:00:00.000000Z" });
    const foreign = await listMessagesAs(db, caller(mine), { domainId: theirs.domainId });
    const missing = await listMessagesAs(db, caller(mine), { domainId: `dom_${"A".repeat(24)}` });
    expect(foreign).toEqual({ ok: true, messages: [], nextCursor: null });
    expect(missing).toEqual(foreign);
  });

  it("works with the other filters and with a time range", async () => {
    const setup = await makeAccount();
    const other = await addDomain(setup);
    await addMessage(setup, { at: "2026-12-20T09:00:00.000000Z", status: "failed" });
    const wanted = await addMessage(setup, {
      at: "2026-12-21T09:00:00.000000Z",
      status: "sent",
      stream: "marketing",
    });
    await addMessage(setup, {
      at: "2026-12-21T10:00:00.000000Z",
      status: "sent",
      stream: "marketing",
      domainId: other,
    });
    await addMessage(setup, {
      at: "2026-12-25T09:00:00.000000Z",
      status: "sent",
      stream: "marketing",
    });
    expect(
      await readAll(setup, 10, {
        domainId: setup.domainId,
        status: "sent",
        stream: "marketing",
        since: t(20),
        until: t(23),
      }),
    ).toEqual([wanted.id]);
  });

  it("works with the contact filter", async () => {
    const setup = await makeAccount();
    const other = await addDomain(setup);
    const one = await addMessage(setup, { at: "2026-12-20T09:00:00.000000Z" });
    await addMessage(setup, { at: "2026-12-21T09:00:00.000000Z", domainId: other });
    const [row] = await db
      .select({ contactId: messages.contactId })
      .from(messages)
      .where(eq(messages.id, one.id));
    expect(
      await readAll(setup, 10, { domainId: setup.domainId, contactId: row?.contactId }),
    ).toEqual([one.id]);
    expect(await readAll(setup, 10, { domainId: other, contactId: row?.contactId })).toEqual([]);
  });

  it("has an index for the emails of one domain, with the account first", async () => {
    const rows = await db.execute<{ indexdef: string }>(
      sql`select indexdef from pg_indexes where indexname = 'messages_account_id_domain_id_created_at_idx'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.indexdef).toContain("(account_id, domain_id, created_at, id)");
  });

  it("gives all emails when no domain is sent", async () => {
    const setup = await makeAccount();
    const other = await addDomain(setup);
    const one = await addMessage(setup, { at: "2026-12-20T09:00:00.000000Z" });
    const two = await addMessage(setup, { at: "2026-12-21T09:00:00.000000Z", domainId: other });
    expect(await readAll(setup, 10)).toEqual([two.id, one.id]);
  });
});

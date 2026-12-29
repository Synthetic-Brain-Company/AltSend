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

describe("listMessagesAs by failure code", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example List Failure ${++counter}` })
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
      failureCode?: string;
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
        ...(options.failureCode === undefined ? {} : { failureCode: options.failureCode }),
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

  it("gives only the emails with that failure code, newest first", async () => {
    const setup = await makeAccount();
    const a = await addMessage(setup, {
      at: "2026-12-20T09:00:00.000000Z",
      status: "failed",
      failureCode: "ses_rejected",
    });
    await addMessage(setup, {
      at: "2026-12-21T09:00:00.000000Z",
      status: "failed",
      failureCode: "body_missing",
    });
    const c = await addMessage(setup, {
      at: "2026-12-22T09:00:00.000000Z",
      status: "failed",
      failureCode: "ses_rejected",
    });
    await addMessage(setup, { at: "2026-12-23T09:00:00.000000Z", status: "sent" });
    expect(await readAll(setup, 10, { failureCode: "ses_rejected" })).toEqual([c.id, a.id]);
    expect(await readAll(setup, 10, { failureCode: "body_missing" })).toHaveLength(1);
  });

  it("matches the whole code, not a part of it", async () => {
    const setup = await makeAccount();
    await addMessage(setup, { status: "failed", failureCode: "ses_rejected" });
    expect(await readAll(setup, 10, { failureCode: "ses_reject" })).toEqual([]);
    expect(await readAll(setup, 10, { failureCode: "ses_rejected_x" })).toEqual([]);
    expect(await readAll(setup, 10, { failureCode: "SES_REJECTED" })).toEqual([]);
  });

  it("gives the same list in the same order across pages", async () => {
    const setup = await makeAccount();
    const ids: string[] = [];
    for (let day = 10; day <= 15; day++) {
      const wanted = await addMessage(setup, {
        at: `2026-12-${day}T09:00:00.000000Z`,
        status: "failed",
        failureCode: "ses_rejected",
      });
      ids.push(wanted.id);
      await addMessage(setup, {
        at: `2026-12-${day}T10:00:00.000000Z`,
        status: "failed",
        failureCode: "body_missing",
      });
    }
    const expected = [...ids].reverse();
    expect(await readAll(setup, 1, { failureCode: "ses_rejected" })).toEqual(expected);
    expect(await readAll(setup, 4, { failureCode: "ses_rejected" })).toEqual(expected);
  });

  it("works with the status, stream, domain and time range", async () => {
    const setup = await makeAccount();
    const other = await addDomain(setup);
    const wanted = await addMessage(setup, {
      at: "2026-12-21T09:00:00.000000Z",
      status: "failed",
      stream: "marketing",
      failureCode: "ses_rejected",
    });
    await addMessage(setup, {
      at: "2026-12-21T10:00:00.000000Z",
      status: "failed",
      stream: "transactional",
      failureCode: "ses_rejected",
    });
    await addMessage(setup, {
      at: "2026-12-21T11:00:00.000000Z",
      status: "failed",
      stream: "marketing",
      domainId: other,
      failureCode: "ses_rejected",
    });
    await addMessage(setup, {
      at: "2026-12-25T11:00:00.000000Z",
      status: "failed",
      stream: "marketing",
      failureCode: "ses_rejected",
    });
    expect(
      await readAll(setup, 10, {
        failureCode: "ses_rejected",
        status: "failed",
        stream: "marketing",
        domainId: setup.domainId,
        since: t(20),
        until: t(23),
      }),
    ).toEqual([wanted.id]);
  });

  it("gives an empty page for a code that no email has", async () => {
    const setup = await makeAccount();
    await addMessage(setup, { status: "failed", failureCode: "ses_rejected" });
    expect(await readAll(setup, 10, { failureCode: "outcome_unknown" })).toEqual([]);
  });

  it("never gives an email of another account", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const own = await addMessage(mine, { status: "failed", failureCode: "ses_rejected" });
    await addMessage(theirs, { status: "failed", failureCode: "ses_rejected" });
    expect(await readAll(mine, 10, { failureCode: "ses_rejected" })).toEqual([own.id]);
  });

  it("gives all emails when no failure code is sent", async () => {
    const setup = await makeAccount();
    const one = await addMessage(setup, { at: "2026-01-01T09:00:00.000000Z", status: "sent" });
    const two = await addMessage(setup, {
      at: "2026-12-31T09:00:00.000000Z",
      status: "failed",
      failureCode: "ses_rejected",
    });
    expect(await readAll(setup, 10)).toEqual([two.id, one.id]);
  });

  it("still checks the scope when a failure code is sent", async () => {
    const setup = await makeAccount();
    const result = await listMessagesAs(db, caller(setup, ["emails:send"]), {
      failureCode: "ses_rejected",
    });
    expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
  });
});

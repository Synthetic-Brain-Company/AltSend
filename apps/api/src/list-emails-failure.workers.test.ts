import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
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
  suppressions,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The failure code filter of GET /v1/emails in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-096). Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The list route must not queue.");
      },
    },
    MAX_REQUEST_BYTES: "100000",
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function get(path: string, secret?: string) {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise);
    },
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request(`https://api.example.test${path}`, {
      headers: secret === undefined ? {} : { authorization: `Bearer ${secret}` },
    }),
    makeEnv(),
    ctx,
  );
  const text = await response.text();
  await Promise.all(pending);
  return { status: response.status, headers: response.headers, text };
}

describe("GET /v1/emails for one domain in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let counter = 0;
  let readerA = { id: "", secret: "" };
  let contactA = "";
  let contactB = "";
  // Account A has two domains. The first has two emails (the 20th and the 22nd), the second one (the 21st).
  let ids: string[] = [];
  let otherId = "";
  // The tag keeps these addresses apart from the ones other test files make in the same database.
  const tag = Math.random().toString(36).slice(2, 10);

  const makeKey = async (accountId: string, scopes: string[]) => {
    const result = await createApiKey(db, {
      accountId,
      actor: { type: "system" },
      name: "Example key",
      scopes,
    });
    if (!result.ok) throw new Error("Setup failed.");
    return { id: result.key.id, secret: result.key.secret };
  };

  async function addMessage(
    accountId: string,
    domainId: string,
    contactId: string,
    at: string,
    failureCode: string | null,
  ) {
    const [message] = await db
      .insert(messages)
      .values({
        accountId,
        domainId,
        contactId,
        stream: "transactional",
        fromAddress: "hello@verified.example.com",
        fromName: "Example Team",
        subject: `failure-${tag}`,
        status: failureCode === null ? "sent" : "failed",
        ...(failureCode === null ? {} : { failureCode }),
        sesMessageId: "ses-example-secret-id",
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    await db.execute(
      sql`update messages set created_at = ${at}::timestamptz where id = ${message.id}`,
    );
    return message.id;
  }

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example List Failure Door A" }, { name: "Example List Failure Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    const domainRows = await db
      .insert(domains)
      .values([
        { accountId: a, name: `one-${tag}.example.com`, status: "verified" },
        { accountId: b, name: `other-${tag}.example.com`, status: "verified" },
      ])
      .returning();
    const d1 = domainRows[0]?.id ?? "";
    const d2 = domainRows[1]?.id ?? "";
    readerA = await makeKey(a, ["emails:read"]);
    const contacts2 = await db
      .insert(contacts)
      .values([
        { accountId: a, email: `failure-${tag}-${++counter}@example.org` },
        { accountId: b, email: `failure-${tag}-${++counter}@example.org` },
      ])
      .returning();
    contactA = contacts2[0]?.id ?? "";
    contactB = contacts2[1]?.id ?? "";
    // Four emails of account A, one a day: rejected, body missing, rejected, sent. Newest first.
    const e20 = await addMessage(a, d1, contactA, "2026-12-20T09:00:00.000000Z", "ses_rejected");
    const e21 = await addMessage(a, d1, contactA, "2026-12-21T09:00:00.000000Z", "body_missing");
    const e22 = await addMessage(a, d1, contactA, "2026-12-22T09:00:00.000000Z", "ses_rejected");
    const e23 = await addMessage(a, d1, contactA, "2026-12-23T09:00:00.000000Z", null);
    ids = [e23, e22, e21, e20];
    otherId = await addMessage(b, d2, contactB, "2026-12-21T09:30:00.000000Z", "ses_rejected");
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  const read = async (query: string) =>
    JSON.parse((await get(`/v1/emails?${query}`, readerA.secret)).text) as {
      data: { id: string; failureCode: string | null }[];
      nextCursor: string | null;
    };

  it("gives only the emails with the failure code that was asked for, newest first", async () => {
    expect((await read("failureCode=ses_rejected")).data.map((row) => row.id)).toEqual([
      ids[1],
      ids[3],
    ]);
    expect((await read("failureCode=body_missing")).data.map((row) => row.id)).toEqual([ids[2]]);
    expect((await read("failureCode=outcome_unknown")).data).toEqual([]);
  });

  it("shows the failure code in each email of the answer", async () => {
    const page = await read("failureCode=ses_rejected");
    expect(page.data.map((row) => row.failureCode)).toEqual(["ses_rejected", "ses_rejected"]);
  });

  it("gives all the emails of the account when no failure code is sent", async () => {
    const page = await read("limit=100");
    const mine = page.data.filter((row) => ids.includes(row.id));
    expect(mine.map((row) => row.id)).toEqual(ids);
  });

  it("pages through the emails of one failure code with the cursor", async () => {
    const first = await read("limit=1&failureCode=ses_rejected");
    expect(first.data.map((row) => row.id)).toEqual([ids[1]]);
    expect(first.nextCursor).not.toBeNull();
    const second = await read(`limit=1&failureCode=ses_rejected&cursor=${first.nextCursor}`);
    expect(second.data.map((row) => row.id)).toEqual([ids[3]]);
    expect(second.nextCursor).toBeNull();
  });

  it("works with the status, a time range and the contact", async () => {
    const page = await read("failureCode=ses_rejected&status=failed&until=2026-12-21T00:00:00Z");
    expect(page.data.map((row) => row.id)).toEqual([ids[3]]);
    const none = await read("failureCode=ses_rejected&status=sent");
    expect(none.data).toEqual([]);
    const both = await read(`failureCode=body_missing&contactId=${contactA}`);
    expect(both.data.map((row) => row.id)).toEqual([ids[2]]);
  });

  it("never gives an email of another account", async () => {
    const page = await read("failureCode=ses_rejected");
    expect(page.data.map((row) => row.id)).not.toContain(otherId);
    expect(contactB).not.toBe("");
  });

  it.each([
    "?failureCode=Ses_Rejected",
    "?failureCode=1ses",
    "?failureCode=ses-rejected",
    "?failureCode=",
    "?failureCode=a&failureCode=b",
  ])("answers 400 invalid_request for %s", async (query) => {
    const answer = await get(`/v1/emails${query}`, readerA.secret);
    expect(answer.status).toBe(400);
    expect(answer.text).toContain("invalid_request");
  });
});

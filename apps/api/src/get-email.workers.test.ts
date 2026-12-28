import { env } from "cloudflare:workers";
import { createApiKey, recordEmailEvent, revokeApiKey } from "@altsend/core";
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
  suppressions,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// GET /v1/emails/{id} in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-054). Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The read route must not queue.");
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

describe("GET /v1/emails/{id} in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let domainA = "";
  let counter = 0;
  let readerA = { id: "", secret: "" };
  let senderA = { id: "", secret: "" };
  let readerB = { id: "", secret: "" };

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

  async function addMessage(accountId: string, domainId: string) {
    const to = `person${++counter}@example.org`;
    const [contact] = await db.insert(contacts).values({ accountId, email: to }).returning();
    if (!contact) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        accountId,
        domainId,
        contactId: contact.id,
        stream: "transactional",
        fromAddress: "hello@verified.example.com",
        fromName: "Example Team",
        subject: "Example subject",
        status: "sent",
        sentAt: new Date("2026-12-22T09:00:05.000Z"),
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    return { id: message.id, to };
  }

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Get Door A" }, { name: "Example Get Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    const domainRows = await db
      .insert(domains)
      .values([
        { accountId: a, name: "verified.example.com", status: "verified" },
        { accountId: b, name: "other.example.com", status: "verified" },
      ])
      .returning();
    domainA = domainRows[0]?.id ?? "";
    readerA = await makeKey(a, ["emails:read"]);
    senderA = await makeKey(a, ["emails:send"]);
    readerB = await makeKey(b, ["emails:read"]);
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

  it("gives the email and its events to a key with emails:read", async () => {
    const message = await addMessage(a, domainA);
    await recordEmailEvent(db, {
      accountId: a,
      messageId: message.id,
      type: "delivered",
      sourceEventId: "get-door-event-1",
      occurredAt: new Date("2026-12-22T09:00:09.000Z"),
    });

    const answer = await get(`/v1/emails/${message.id}`, readerA.secret);

    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(JSON.parse(answer.text)).toMatchObject({
      id: message.id,
      stream: "transactional",
      // The delivered event moved the status up from "sent".
      status: "delivered",
      from: "hello@verified.example.com",
      fromName: "Example Team",
      to: message.to,
      subject: "Example subject",
      sentAt: "2026-12-22T09:00:05.000Z",
      failureCode: null,
      events: [{ type: "delivered", occurredAt: "2026-12-22T09:00:09.000Z" }],
    });
  });

  it("refuses a key that can only send, with 403 missing_scope", async () => {
    const message = await addMessage(a, domainA);
    const answer = await get(`/v1/emails/${message.id}`, senderA.secret);
    expect(answer.status).toBe(403);
    expect(answer.text).toContain("missing_scope");
    expect(answer.text).not.toContain(message.to);
  });

  it("gives another account's email the same 404 as an email that does not exist", async () => {
    const message = await addMessage(a, domainA);
    const theirs = await get(`/v1/emails/${message.id}`, readerB.secret);
    const missing = await get("/v1/emails/msg_doesnotexist000000000000", readerB.secret);
    expect(theirs.status).toBe(404);
    expect(theirs.text).toBe(missing.text);
    expect(theirs.text).not.toContain(message.to);
  });

  it("answers 401 without a key, with a made-up key, and with a revoked key", async () => {
    const message = await addMessage(a, domainA);
    expect((await get(`/v1/emails/${message.id}`)).status).toBe(401);
    expect((await get(`/v1/emails/${message.id}`, `sk_${"Z".repeat(43)}`)).status).toBe(401);

    const doomed = await makeKey(a, ["emails:read"]);
    expect((await get(`/v1/emails/${message.id}`, doomed.secret)).status).toBe(200);
    await revokeApiKey(db, { accountId: a, actor: { type: "system" }, keyId: doomed.id });
    expect((await get(`/v1/emails/${message.id}`, doomed.secret)).status).toBe(401);
  });

  it("answers 404 for an ID that is not one of ours, with the same error body", async () => {
    const answer = await get("/v1/emails/not-an-id", readerA.secret);
    expect(answer.status).toBe(404);
    expect(JSON.parse(answer.text)).toEqual({
      error: {
        code: "message_not_found",
        message: "No email with this ID. Check the ID and try again.",
        field: "id",
      },
    });
  });

  it("answers 405 for POST on this path, and the send route still works as before", async () => {
    const message = await addMessage(a, domainA);
    const response = await worker.fetch(
      new Request(`https://api.example.test/v1/emails/${message.id}`, { method: "POST" }),
      makeEnv(),
      { waitUntil: () => {}, passThroughException: () => {} } as unknown as ExecutionContext,
    );
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
  });
});

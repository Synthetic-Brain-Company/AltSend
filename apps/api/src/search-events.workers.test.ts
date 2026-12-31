import { env } from "cloudflare:workers";
import { createApiKey, revokeApiKey } from "@altsend/core";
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

// GET /v1/events in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres through
// a Hyperdrive binding (D-060). Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The event search must not queue.");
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

describe("GET /v1/events in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let messageA = "";
  let messageB = "";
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

  async function makeMessage(accountId: string, domainId: string) {
    const [contact] = await db
      .insert(contacts)
      .values({ accountId, email: `events-door-${++counter}@example.org` })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        accountId,
        domainId,
        contactId: contact.id,
        stream: "transactional",
        fromAddress: "hello@verified.example.com",
        subject: "Example",
        status: "sent",
        sesMessageId: "ses-example-secret-id",
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    return { id: message.id, address: contact.email };
  }

  async function addEvent(
    accountId: string,
    messageId: string,
    at: string,
    type: "delivered" | "hard_bounce" | "reject" = "delivered",
  ) {
    const [event] = await db
      .insert(emailEvents)
      .values({
        accountId,
        messageId,
        type,
        sourceEventId: `door-source-${++counter}`,
        occurredAt: new Date(at),
      })
      .returning();
    if (!event) throw new Error("Setup failed.");
    return event.id;
  }

  const json = (text: string) => JSON.parse(text) as Record<string, unknown>;
  let addressA = "";
  let addressB = "";

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Events Door A" }, { name: "Example Events Door B" }])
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
    const messageRowA = await makeMessage(a, domainRows[0]?.id ?? "");
    const messageRowB = await makeMessage(b, domainRows[1]?.id ?? "");
    messageA = messageRowA.id;
    messageB = messageRowB.id;
    addressA = messageRowA.address;
    addressB = messageRowB.address;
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

  it("gives an empty page to an account with no event", async () => {
    const answer = await get("/v1/events", readerB.secret);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(json(answer.text)).toEqual({ data: [], nextCursor: null });
  });

  it("walks the events page by page with the cursor from the page before, newest first", async () => {
    const oldest = await addEvent(a, messageA, "2026-12-20T09:00:00.000Z", "delivered");
    const middle = await addEvent(a, messageA, "2026-12-21T09:00:00.000Z", "hard_bounce");
    const newest = await addEvent(a, messageA, "2026-12-22T09:00:00.000Z", "reject");

    const first = await get("/v1/events?limit=2", readerA.secret);
    expect(first.status).toBe(200);
    const firstBody = json(first.text) as { data: { id: string }[]; nextCursor: string };
    expect(firstBody.data.map((row) => row.id)).toEqual([newest, middle]);
    expect(firstBody.data[1]).toEqual({
      id: middle,
      messageId: messageA,
      type: "hard_bounce",
      occurredAt: "2026-12-21T09:00:00.000Z",
      likelyMachine: false,
    });

    const second = await get(
      `/v1/events?limit=2&cursor=${encodeURIComponent(firstBody.nextCursor)}`,
      readerA.secret,
    );
    const secondBody = json(second.text) as { data: { id: string }[]; nextCursor: null };
    expect(secondBody.data.map((row) => row.id)).toEqual([oldest]);
    expect(secondBody.nextCursor).toBeNull();
    expect(first.text).not.toContain(addressA);
    expect(first.text).not.toContain("ses-example-secret-id");
  });

  it("filters by type, by email and by time", async () => {
    const byType = json((await get("/v1/events?type=hard_bounce", readerA.secret)).text) as {
      data: { type: string }[];
    };
    expect(byType.data.map((row) => row.type)).toEqual(["hard_bounce"]);

    const byMessage = await get(`/v1/events?messageId=${messageA}`, readerA.secret);
    expect((json(byMessage.text) as { data: unknown[] }).data).toHaveLength(3);

    const byTime = json(
      (
        await get(
          "/v1/events?since=2026-12-21T09:00:00Z&until=2026-12-22T09:00:00Z",
          readerA.secret,
        )
      ).text,
    ) as { data: { occurredAt: string }[] };
    expect(byTime.data.map((row) => row.occurredAt)).toEqual(["2026-12-21T09:00:00.000Z"]);
  });

  it("never gives an event of another account", async () => {
    const theirs = await addEvent(b, messageB, "2026-12-23T09:00:00.000Z");
    const mine = await get("/v1/events?limit=100", readerA.secret);
    expect(mine.text).not.toContain(theirs);
    expect(mine.text).not.toContain(messageB);
    expect(mine.text).not.toContain(addressB);
    const asB = await get("/v1/events", readerB.secret);
    expect((json(asB.text) as { data: { id: string }[] }).data.map((row) => row.id)).toEqual([
      theirs,
    ]);
  });

  it("gives an empty page for the email of another account, as for one that does not exist", async () => {
    const other = await get(`/v1/events?messageId=${messageB}`, readerA.secret);
    const missing = await get("/v1/events?messageId=msg_doesnotexist000000000000", readerA.secret);
    expect(other.status).toBe(200);
    expect(other.text).toBe(missing.text);
    expect(json(other.text)).toEqual({ data: [], nextCursor: null });
  });

  it("answers 403 missing_scope to a key that may only send", async () => {
    const answer = await get("/v1/events", senderA.secret);
    expect(answer.status).toBe(403);
    expect(answer.text).toContain("missing_scope");
  });

  it("answers 401 with no key, with a key we do not know and with a revoked key", async () => {
    expect((await get("/v1/events")).status).toBe(401);
    expect((await get("/v1/events", `sk_${"Z".repeat(43)}`)).status).toBe(401);
    const doomed = await makeKey(a, ["emails:read"]);
    expect((await get("/v1/events", doomed.secret)).status).toBe(200);
    await revokeApiKey(db, { accountId: a, actor: { type: "system" }, keyId: doomed.id });
    expect((await get("/v1/events", doomed.secret)).status).toBe(401);
  });

  it.each([
    ["?limit=0", 400, "invalid_limit"],
    ["?limit=101", 400, "invalid_limit"],
    ["?limit=abc", 400, "invalid_request"],
    ["?cursor=notacursor", 400, "invalid_cursor"],
    ["?type=viewed", 400, "invalid_request"],
    ["?messageId=nope", 400, "invalid_request"],
    ["?since=yesterday", 400, "invalid_request"],
    ["?until=2026-02-30T00:00:00Z", 400, "invalid_request"],
    ["?page=2", 400, "invalid_request"],
  ])("answers %s with %s %s", async (query, status, code) => {
    const answer = await get(`/v1/events${query}`, readerA.secret);
    expect(answer.status).toBe(status);
    expect(answer.text).toContain(code);
  });

  it("answers 405 for another method", async () => {
    const pending: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
      passThroughException: () => {},
    } as unknown as ExecutionContext;
    const response = await worker.fetch(
      new Request("https://api.example.test/v1/events", {
        method: "POST",
        headers: { authorization: `Bearer ${readerA.secret}` },
      }),
      makeEnv(),
      ctx,
    );
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
  });
});

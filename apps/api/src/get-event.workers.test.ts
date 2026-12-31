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
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// GET /v1/events/{id} in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-074). Needs a migrated Postgres: set
// DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The event read must not queue.");
      },
    },
    MAX_REQUEST_BYTES: "100000",
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function request(path: string, secret?: string, method = "GET") {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise);
    },
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request(`https://api.example.test${path}`, {
      method,
      headers: secret === undefined ? {} : { authorization: `Bearer ${secret}` },
    }),
    makeEnv(),
    ctx,
  );
  const text = await response.text();
  await Promise.all(pending);
  return { status: response.status, headers: response.headers, text };
}

const get = (path: string, secret?: string) => request(path, secret);

describe("GET /v1/events/{id} in the Worker", () => {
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
  let sendOnlyA = { id: "", secret: "" };
  let eventA = { id: "", messageId: "", address: "" };
  let eventB = { id: "", messageId: "", address: "" };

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

  // Makes a domain, a contact, an email and one event for the account.
  async function makeEvent(accountId: string) {
    const [domain] = await db
      .insert(domains)
      .values({ accountId, name: "verified.example.com", status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [contact] = await db
      .insert(contacts)
      .values({ accountId, email: `event-door-${++counter}@example.org` })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        accountId,
        domainId: domain.id,
        contactId: contact.id,
        stream: "transactional",
        fromAddress: "hello@verified.example.com",
        subject: "Example",
        status: "sent",
        sesMessageId: "ses-example-secret-id",
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    const [event] = await db
      .insert(emailEvents)
      .values({
        accountId,
        messageId: message.id,
        type: "hard_bounce",
        sourceEventId: `door-read-${++counter}`,
        occurredAt: new Date("2026-12-01T10:20:30.000Z"),
      })
      .returning();
    if (!event) throw new Error("Setup failed.");
    return { id: event.id, messageId: message.id, address: contact.email };
  }

  const json = (text: string) => JSON.parse(text) as Record<string, unknown>;

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Event Door A" }, { name: "Example Event Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    readerA = await makeKey(a, ["emails:read"]);
    sendOnlyA = await makeKey(a, ["emails:send"]);
    eventA = await makeEvent(a);
    eventB = await makeEvent(b);
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives one event with its email, type and time", async () => {
    const answer = await get(`/v1/events/${eventA.id}`, readerA.secret);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(json(answer.text)).toEqual({
      id: eventA.id,
      messageId: eventA.messageId,
      type: "hard_bounce",
      occurredAt: "2026-12-01T10:20:30.000Z",
      likelyMachine: false,
    });
  });

  it("gives no address and no SES ID", async () => {
    const answer = await get(`/v1/events/${eventA.id}`, readerA.secret);
    expect(answer.text).not.toContain(eventA.address);
    expect(answer.text).not.toContain("ses-example-secret-id");
    expect(answer.text).not.toContain("door-read");
  });

  it("gives the same event as the search does", async () => {
    const list = json(
      (await get(`/v1/events?messageId=${eventA.messageId}`, readerA.secret)).text,
    ) as {
      data: { id: string }[];
    };
    const one = json((await get(`/v1/events/${eventA.id}`, readerA.secret)).text);
    expect(one).toEqual(list.data.find((row) => row.id === eventA.id));
  });

  it("answers the same 404 for an event of another account as for one that does not exist", async () => {
    const foreign = await get(`/v1/events/${eventB.id}`, readerA.secret);
    const missing = await get(`/v1/events/evt_${"A".repeat(24)}`, readerA.secret);
    expect(foreign.status).toBe(404);
    expect(foreign.text).toBe(missing.text);
    expect(foreign.text).toContain("event_not_found");
    expect(foreign.text).not.toContain(eventB.messageId);
  });

  it("answers 404 for an ID that cannot be one of ours", async () => {
    for (const id of ["nonsense", "msg_abcdefghijklmnopqrstuvwx", "hard_bounce"]) {
      const answer = await get(`/v1/events/${id}`, readerA.secret);
      expect(answer.status).toBe(404);
      expect(answer.text).toContain("event_not_found");
    }
  });

  it("answers 403 missing_scope to a key that may not read emails", async () => {
    const answer = await get(`/v1/events/${eventA.id}`, sendOnlyA.secret);
    expect(answer.status).toBe(403);
    expect(answer.text).toContain("missing_scope");
  });

  it("answers 401 with no key and with a key we do not know", async () => {
    const path = `/v1/events/${eventA.id}`;
    expect((await get(path)).status).toBe(401);
    expect((await get(path, `sk_${"Z".repeat(43)}`)).status).toBe(401);
  });

  it("gives the no-such-route answer for another method", async () => {
    const answer = await request(`/v1/events/${eventA.id}`, readerA.secret, "DELETE");
    expect(answer.status).toBe(404);
    expect(answer.text).toContain("not_found");
  });
});

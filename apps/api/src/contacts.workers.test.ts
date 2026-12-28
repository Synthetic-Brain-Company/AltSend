import { env } from "cloudflare:workers";
import { createApiKey, revokeApiKey, suppressAddress } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  consents,
  contacts,
  createDb,
  eq,
  suppressions,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// POST /v1/contacts in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-056). Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The contacts route must not queue.");
      },
    },
    MAX_REQUEST_BYTES: "100000",
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function post(body: unknown, secret?: string, path = "/v1/contacts") {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise);
    },
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request(`https://api.example.test${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(secret === undefined ? {} : { authorization: `Bearer ${secret}` }),
      },
      body: JSON.stringify(body),
    }),
    makeEnv(),
    ctx,
  );
  const text = await response.text();
  await Promise.all(pending);
  return { status: response.status, text, json: () => JSON.parse(text) as Record<string, unknown> };
}

describe("POST /v1/contacts in the Worker", () => {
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
  let writerA = { id: "", secret: "" };
  let subscriberA = { id: "", secret: "" };
  let sendOnlyA = { id: "", secret: "" };
  let writerB = { id: "", secret: "" };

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
  // The tag keeps these addresses apart from the ones other test files make in the same
  // database, so a check by address alone cannot see a contact from another account.
  const tag = Math.random().toString(36).slice(2, 10);
  const address = () => `contact-${tag}-${++counter}@example.org`;

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Contacts Door A" }, { name: "Example Contacts Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    writerA = await makeKey(a, ["contacts:write"]);
    subscriberA = await makeKey(a, ["contacts:write", "contacts:subscribe"]);
    sendOnlyA = await makeKey(a, ["emails:send"]);
    writerB = await makeKey(b, ["contacts:write"]);
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(consents).where(eq(consents.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("adds a contact: 201 the first time, 200 the next, with the same ID", async () => {
    const email = address();
    const first = await post({ email }, writerA.secret);
    const second = await post({ email: email.toUpperCase() }, writerA.secret);
    expect(first.status).toBe(201);
    expect(first.json()).toMatchObject({
      email,
      subscriptionStatus: "never_subscribed",
      created: true,
    });
    expect(second.status).toBe(200);
    expect(second.json()).toMatchObject({ created: false, id: first.json().id });
  });

  it("subscribes with a note, by a key that has contacts:subscribe", async () => {
    const email = address();
    const answer = await post(
      { email, subscribe: true, consentNote: "Ticked the box on the sign-up page" },
      subscriberA.secret,
    );
    expect(answer.status).toBe(201);
    expect(answer.json()).toMatchObject({ subscriptionStatus: "subscribed" });
    const rows = await db.select().from(consents).where(eq(consents.accountId, a));
    expect(rows.some((row) => row.source === "api")).toBe(true);
  });

  it("refuses subscribe from a key without contacts:subscribe, and makes no contact", async () => {
    const email = address();
    const answer = await post(
      { email, subscribe: true, consentNote: "Ticked the box" },
      writerA.secret,
    );
    expect(answer.status).toBe(403);
    expect(answer.text).toContain("missing_scope");
    expect(await db.select().from(contacts).where(eq(contacts.email, email))).toEqual([]);
  });

  it("refuses subscribe with no note, with 400 invalid_note", async () => {
    const answer = await post({ email: address(), subscribe: true }, subscriberA.secret);
    expect(answer.status).toBe(400);
    expect(answer.json().error).toMatchObject({ code: "invalid_note", field: "consentNote" });
  });

  it("refuses a suppressed address with 422, and keeps it unsubscribed", async () => {
    const email = address();
    await suppressAddress(db, {
      accountId: a,
      actor: { type: "system" },
      email,
      reason: "unsubscribe",
    });
    const answer = await post(
      { email, subscribe: true, consentNote: "Ticked the box" },
      subscriberA.secret,
    );
    expect(answer.status).toBe(422);
    expect(answer.json().error).toMatchObject({ code: "recipient_suppressed" });
  });

  it("refuses a key that can only send, with 403 missing_scope", async () => {
    const answer = await post({ email: address() }, sendOnlyA.secret);
    expect(answer.status).toBe(403);
    expect(answer.text).toContain("missing_scope");
  });

  it("keeps two accounts apart: the same address is a new contact in the other account", async () => {
    const email = address();
    const one = await post({ email }, writerA.secret);
    const two = await post({ email }, writerB.secret);
    expect(one.status).toBe(201);
    expect(two.status).toBe(201);
    expect(one.json().id).not.toBe(two.json().id);
    const inB = await db.select().from(contacts).where(eq(contacts.accountId, b));
    expect(inB.map((row) => row.email)).toContain(email);
  });

  it("answers 401 without a key, with a made-up key, and with a revoked key", async () => {
    expect((await post({ email: address() })).status).toBe(401);
    expect((await post({ email: address() }, `sk_${"Z".repeat(43)}`)).status).toBe(401);
    const doomed = await makeKey(a, ["contacts:write"]);
    expect((await post({ email: address() }, doomed.secret)).status).toBe(201);
    await revokeApiKey(db, { accountId: a, actor: { type: "system" }, keyId: doomed.id });
    expect((await post({ email: address() }, doomed.secret)).status).toBe(401);
  });

  it("writes the log by the key and holds no address", async () => {
    const email = address();
    await post({ email }, writerA.secret);
    const log = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, a));
    expect(
      log.some((entry) => entry.action === "contact.created" && entry.actorId === writerA.id),
    ).toBe(true);
    expect(JSON.stringify(log)).not.toContain(email);
  });

  it("answers 400 for a field we do not know", async () => {
    const answer = await post({ email: address(), name: "Pat" }, writerA.secret);
    expect(answer.status).toBe(400);
    expect(answer.json().error).toMatchObject({ code: "invalid_request", field: "name" });
  });
});

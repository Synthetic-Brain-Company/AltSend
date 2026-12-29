import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  contacts,
  createDb,
  eq,
  inArray,
  suppressions,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The two address control routes in the real Cloudflare runtime: the Worker, Hono, core and a real
// Postgres through a Hyperdrive binding (D-108). Needs a migrated Postgres: set DATABASE_URL.

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    MAX_REQUEST_BYTES: "100000",
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function post(path: string, secret: string, body?: unknown) {
  const ctx = {
    waitUntil: () => {},
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request(`https://api.example.test${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    makeEnv(),
    ctx,
  );
  return { status: response.status, body: JSON.parse(await response.text()) as unknown };
}

describe("the address control routes in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let accountId = "";
  let contactId = "";
  let writeKey = "";
  let readKey = "";
  let otherWriteKey = "";

  const makeKey = async (id: string, scopes: string[]) => {
    const result = await createApiKey(db, {
      accountId: id,
      actor: { type: "system" },
      name: "Example key",
      scopes,
    });
    if (!result.ok) throw new Error("Setup failed.");
    return result.key.secret;
  };

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Address Door A" }, { name: "Example Address Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    accountId = accountIds[0] ?? "";
    const otherAccountId = accountIds[1] ?? "";
    const [contact] = await db
      .insert(contacts)
      .values({ accountId, email: `unsub-${run}@example.org` })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    contactId = contact.id;
    writeKey = await makeKey(accountId, ["contacts:write"]);
    readKey = await makeKey(accountId, ["contacts:read"]);
    otherWriteKey = await makeKey(otherAccountId, ["contacts:write"]);
  });

  afterAll(async () => {
    await db.delete(suppressions).where(inArray(suppressions.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("blocks an address: 201 the first time, 200 after, one row", async () => {
    const email = `block-${run}@example.org`;
    const first = await post("/v1/suppressions", writeKey, { email });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ email, reason: "manual", scope: "all" });
    const second = await post("/v1/suppressions", writeKey, { email: email.toUpperCase() });
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    const rows = await db.select().from(suppressions).where(eq(suppressions.accountId, accountId));
    expect(rows.filter((row) => row.email === email)).toHaveLength(1);
  });

  it("refuses a key that cannot write contacts, and a wrong key", async () => {
    const body = { email: `nope-${run}@example.org` };
    expect((await post("/v1/suppressions", readKey, body)).status).toBe(403);
    expect((await post("/v1/suppressions", "sk_wrong", body)).status).toBe(401);
    const rows = await db.select().from(suppressions).where(eq(suppressions.accountId, accountId));
    expect(rows.some((row) => row.email === body.email)).toBe(false);
  });

  it("unsubscribes a contact: marketing only, and the contact turns unsubscribed", async () => {
    const first = await post(`/v1/contacts/${contactId}/unsubscribe`, writeKey);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ reason: "unsubscribe", scope: "marketing" });
    const second = await post(`/v1/contacts/${contactId}/unsubscribe`, writeKey);
    expect(second.status).toBe(200);
    const [row] = await db.select().from(contacts).where(eq(contacts.id, contactId));
    expect(row?.subscriptionStatus).toBe("unsubscribed");
  });

  it("answers 404 to another account's key, the same as for an unknown contact", async () => {
    const theirs = await post(`/v1/contacts/${contactId}/unsubscribe`, otherWriteKey);
    const unknown = await post(`/v1/contacts/ctc_${"z".repeat(24)}/unsubscribe`, otherWriteKey);
    const nonsense = await post("/v1/contacts/nonsense/unsubscribe", otherWriteKey);
    expect(theirs.status).toBe(404);
    expect(theirs.body).toEqual(unknown.body);
    expect(nonsense.body).toEqual(unknown.body);
  });

  it("refuses a key that cannot write contacts before it looks at the ID", async () => {
    expect((await post("/v1/contacts/nonsense/unsubscribe", readKey)).status).toBe(403);
  });
});

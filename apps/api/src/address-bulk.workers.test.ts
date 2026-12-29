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

// The two bulk routes in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-111). Needs a migrated Postgres: set DATABASE_URL.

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

describe("the bulk address routes in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let accountId = "";
  let otherAccountId = "";
  let contactIds: string[] = [];
  let otherContactId = "";
  let writeKey = "";
  let readKey = "";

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
  const suppressed = () =>
    db.select().from(suppressions).where(eq(suppressions.accountId, accountId));

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Bulk Door A" }, { name: "Example Bulk Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    accountId = accountIds[0] ?? "";
    otherAccountId = accountIds[1] ?? "";
    const made = await db
      .insert(contacts)
      .values([
        { accountId, email: `bulk1-${run}@example.org` },
        { accountId, email: `bulk2-${run}@example.org` },
        { accountId: otherAccountId, email: `bulk3-${run}@example.org` },
      ])
      .returning();
    contactIds = made.filter((c) => c.accountId === accountId).map((c) => c.id);
    otherContactId = made.find((c) => c.accountId === otherAccountId)?.id ?? "";
    writeKey = await makeKey(accountId, ["contacts:write"]);
    readKey = await makeKey(accountId, ["contacts:read"]);
  });

  afterAll(async () => {
    await db.delete(suppressions).where(inArray(suppressions.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("blocks many addresses, and counts them when the call is repeated", async () => {
    const emails = [`blockA-${run}@example.org`, `blockB-${run}@example.org`];
    const first = await post("/v1/suppressions/import", writeKey, { emails });
    expect(first).toEqual({ status: 200, body: { total: 2, created: 2, alreadyBlocked: 0 } });
    const again = await post("/v1/suppressions/import", writeKey, {
      emails: [...emails, `blockC-${run}@example.org`],
    });
    expect(again.body).toEqual({ total: 3, created: 1, alreadyBlocked: 2 });
    const rows = (await suppressed()).filter((row) => row.email.startsWith("block"));
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row).toMatchObject({ reason: "manual", scope: "all" });
  });

  it("blocks nothing when one address is not valid", async () => {
    const before = (await suppressed()).length;
    const result = await post("/v1/suppressions/import", writeKey, {
      emails: [`fine-${run}@example.org`, "not an address"],
    });
    expect(result.status).toBe(400);
    expect(result.body).toMatchObject({ error: { code: "invalid_email", field: "emails.1" } });
    expect((await suppressed()).length).toBe(before);
  });

  it("unsubscribes many contacts: marketing only, and each contact turns unsubscribed", async () => {
    const result = await post("/v1/contacts/unsubscribe", writeKey, { contactIds });
    expect(result).toEqual({ status: 200, body: { total: 2, created: 2, alreadyBlocked: 0 } });
    const rows = (await suppressed()).filter((row) => row.email.startsWith("bulk"));
    expect(rows).toHaveLength(2);
    for (const row of rows)
      expect(row).toMatchObject({ reason: "unsubscribe", scope: "marketing" });
    const after = await db.select().from(contacts).where(inArray(contacts.id, contactIds));
    for (const row of after) expect(row.subscriptionStatus).toBe("unsubscribed");
    const again = await post("/v1/contacts/unsubscribe", writeKey, { contactIds });
    expect(again.body).toEqual({ total: 2, created: 0, alreadyBlocked: 2 });
  });

  it("answers 404 for a contact of another account, and changes nothing", async () => {
    const before = (await db.select().from(suppressions)).length;
    const result = await post("/v1/contacts/unsubscribe", writeKey, {
      contactIds: [otherContactId],
    });
    expect(result.status).toBe(404);
    expect(result.body).toMatchObject({ error: { code: "contact_not_found" } });
    expect((await db.select().from(suppressions)).length).toBe(before);
    const [row] = await db.select().from(contacts).where(eq(contacts.id, otherContactId));
    expect(row?.subscriptionStatus).not.toBe("unsubscribed");
  });

  it("refuses a key that cannot write contacts, a wrong key, and a list that is too long", async () => {
    const body = { emails: [`nope-${run}@example.org`] };
    expect((await post("/v1/suppressions/import", readKey, body)).status).toBe(403);
    expect((await post("/v1/suppressions/import", "sk_wrong", body)).status).toBe(401);
    expect((await post("/v1/contacts/unsubscribe", readKey, { contactIds })).status).toBe(403);
    const long = await post("/v1/suppressions/import", writeKey, {
      emails: Array.from({ length: 501 }, (_, i) => `many${i}-${run}@example.org`),
    });
    expect(long.status).toBe(400);
    expect(long.body).toMatchObject({ error: { code: "invalid_import", field: "emails" } });
    expect((await suppressed()).some((row) => row.email.startsWith("nope"))).toBe(false);
  });
});

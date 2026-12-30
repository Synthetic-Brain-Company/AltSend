import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  consents,
  contacts,
  createDb,
  inArray,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The details of a contact (D-124) in the real Cloudflare runtime: the Worker, Hono, core and a
// real Postgres through a Hyperdrive binding. Needs a migrated Postgres: set DATABASE_URL.

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    MAX_REQUEST_BYTES: "100000",
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function call(method: string, path: string, secret: string, body?: unknown) {
  const ctx = {
    waitUntil: () => {},
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request(`https://api.example.test${path}`, {
      method,
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    makeEnv(),
    ctx,
  );
  return { status: response.status, body: JSON.parse(await response.text()) as unknown };
}

describe("contact details in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let counter = 0;

  const setupAccount = async (scopes = ["contacts:read", "contacts:write"]) => {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Contact Details Door ${run} ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const made = await createApiKey(db, {
      accountId: account.id,
      actor: { type: "system" },
      name: "Example key",
      scopes,
    });
    if (!made.ok) throw new Error("Setup failed.");
    return { accountId: account.id, secret: made.key.secret };
  };
  const address = (tag: string) => `${tag}-${run}-${++counter}@example.org`;

  afterAll(async () => {
    await db.delete(consents).where(inArray(consents.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("saves details on create, changes them with PATCH, and reads them back", async () => {
    const s = await setupAccount();
    const created = await call("POST", "/v1/contacts", s.secret, {
      email: address("a"),
      firstName: "Ada",
      attributes: { plan: "free", city: "Oslo" },
    });
    expect(created.status).toBe(201);
    const { id } = created.body as { id: string };

    const patched = await call("PATCH", `/v1/contacts/${id}`, s.secret, {
      lastName: "Lovelace",
      attributes: { plan: "pro", city: null },
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({
      id,
      firstName: "Ada",
      lastName: "Lovelace",
      attributes: { plan: "pro" },
      changed: true,
    });

    const again = await call("PATCH", `/v1/contacts/${id}`, s.secret, { lastName: "Lovelace" });
    expect(again.body).toMatchObject({ changed: false });

    const read = await call("GET", `/v1/contacts/${id}`, s.secret);
    expect(read.body).toMatchObject({
      firstName: "Ada",
      lastName: "Lovelace",
      attributes: { plan: "pro" },
    });
    const list = await call("GET", "/v1/contacts", s.secret);
    expect(list.body).toMatchObject({ data: [{ id, firstName: "Ada", lastName: "Lovelace" }] });
  });

  it("imports details for new contacts and leaves a contact that exists as it is", async () => {
    const s = await setupAccount();
    const old = address("old");
    const fresh = address("new");
    await call("POST", "/v1/contacts", s.secret, { email: old, firstName: "Ada" });
    const imported = await call("POST", "/v1/contacts/import", s.secret, {
      contacts: [
        { email: old, firstName: "Changed" },
        { email: fresh, firstName: "Grace", attributes: { team: "a" } },
      ],
    });
    expect(imported.status).toBe(200);
    expect(imported.body).toMatchObject({ created: 1, existing: 1 });
    const list = (await call("GET", "/v1/contacts", s.secret)).body as {
      data: { email: string; firstName: string | null; attributes: Record<string, string> }[];
    };
    expect(list.data.find((c) => c.email === old)?.firstName).toBe("Ada");
    expect(list.data.find((c) => c.email === fresh)).toMatchObject({
      firstName: "Grace",
      attributes: { team: "a" },
    });
  });

  it("answers the details errors in the one error shape, and changes nothing", async () => {
    const s = await setupAccount();
    const created = await call("POST", "/v1/contacts", s.secret, {
      email: address("e"),
      firstName: "Ada",
    });
    const { id } = created.body as { id: string };
    const badName = await call("PATCH", `/v1/contacts/${id}`, s.secret, { firstName: "" });
    expect(badName.status).toBe(400);
    expect(badName.body).toMatchObject({
      error: { code: "invalid_name", field: "firstName" },
    });
    const badField = await call("PATCH", `/v1/contacts/${id}`, s.secret, {
      attributes: { Plan: "x" },
    });
    expect(badField.status).toBe(400);
    expect(badField.body).toMatchObject({ error: { code: "invalid_attributes" } });
    const badCreate = await call("POST", "/v1/contacts", s.secret, {
      email: address("f"),
      firstName: "a\nb",
    });
    expect(badCreate.status).toBe(400);
    expect(badCreate.body).toMatchObject({ error: { code: "invalid_name" } });
    expect((await call("GET", `/v1/contacts/${id}`, s.secret)).body).toMatchObject({
      firstName: "Ada",
    });
  });

  it("answers 404, not 403, for a contact of another account, and 403 for a key that cannot write", async () => {
    const mine = await setupAccount();
    const theirs = await setupAccount();
    const created = await call("POST", "/v1/contacts", theirs.secret, {
      email: address("t"),
      firstName: "Ada",
    });
    const { id } = created.body as { id: string };
    const other = await call("PATCH", `/v1/contacts/${id}`, mine.secret, { firstName: "Changed" });
    expect(other.status).toBe(404);
    expect(other.body).toMatchObject({ error: { code: "contact_not_found" } });
    expect((await call("GET", `/v1/contacts/${id}`, theirs.secret)).body).toMatchObject({
      firstName: "Ada",
    });
    const reader = await setupAccount(["contacts:read"]);
    const denied = await call("PATCH", `/v1/contacts/${id}`, reader.secret, { firstName: "X" });
    expect(denied.status).toBe(403);
  });
});

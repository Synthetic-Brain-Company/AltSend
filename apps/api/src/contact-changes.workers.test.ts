import { env } from "cloudflare:workers";
import { createApiKey, decideApprovalAs } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  approvalRequests,
  consents,
  contacts,
  createDb,
  eq,
  inArray,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The contact import and delete routes in the real Cloudflare runtime: the Worker, Hono, core and a
// real Postgres through a Hyperdrive binding (D-102). Needs a migrated Postgres: set DATABASE_URL
// (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The contact routes must not queue.");
      },
    },
    MAX_REQUEST_BYTES: "200000",
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function request(
  path: string,
  secret: string,
  init: { method?: string; body?: unknown } = {},
) {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise);
    },
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request(`https://api.example.test${path}`, {
      method: init.method ?? "GET",
      headers: {
        authorization: `Bearer ${secret}`,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    }),
    makeEnv(),
    ctx,
  );
  const text = await response.text();
  await Promise.all(pending);
  return { status: response.status, headers: response.headers, text };
}

const json = (text: string): Record<string, unknown> => JSON.parse(text) as Record<string, unknown>;

describe("the contact import and delete routes in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let a = "";
  let b = "";
  let keyA = { id: "", secret: "" };
  let readOnlyA = { id: "", secret: "" };
  let keyB = { id: "", secret: "" };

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
  const person = (accountId: string) => ({
    kind: "person" as const,
    accountId,
    userId: "usr_exampleuser",
    role: "owner" as const,
  });
  const list = (tag: string, n: number) =>
    Array.from({ length: n }, (_, i) => ({ email: `${tag}${i}-${run}@example.org` }));

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Contact Changes A" }, { name: "Example Contact Changes B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    keyA = await makeKey(a, ["contacts:write", "contacts:subscribe", "contacts:delete"]);
    readOnlyA = await makeKey(a, ["contacts:read"]);
    keyB = await makeKey(b, ["contacts:write", "contacts:delete"]);
  });

  afterAll(async () => {
    await db.delete(consents).where(inArray(consents.accountId, accountIds));
    await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  const countContacts = async (accountId: string) =>
    (await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.accountId, accountId)))
      .length;

  it("imports a small list at once and counts it", async () => {
    const answer = await request("/v1/contacts/import", keyA.secret, {
      method: "POST",
      body: { contacts: list("small", 3) },
    });
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(json(answer.text)).toEqual({
      status: "imported",
      total: 3,
      created: 3,
      existing: 0,
      subscribed: 0,
      skippedSuppressed: 0,
      addedToList: 0,
    });
    const again = await request("/v1/contacts/import", keyA.secret, {
      method: "POST",
      body: { contacts: list("small", 3) },
    });
    expect(json(again.text)).toMatchObject({ created: 0, existing: 3 });
  });

  it("subscribes with a note, and a read of the contacts shows the status", async () => {
    const rows = list("sub", 2);
    const answer = await request("/v1/contacts/import", keyA.secret, {
      method: "POST",
      body: { contacts: rows, subscribe: true, consentNote: "Ticked the box." },
    });
    expect(json(answer.text)).toMatchObject({ created: 2, subscribed: 2 });
    expect(
      await db.select({ id: consents.id }).from(consents).where(eq(consents.accountId, a)),
    ).toHaveLength(2);
  });

  it("answers the checks of core: a bad address, a missing note, an empty list", async () => {
    const bad = await request("/v1/contacts/import", keyA.secret, {
      method: "POST",
      body: { contacts: [{ email: "not an address" }] },
    });
    expect(bad.status).toBe(400);
    expect(json(bad.text)).toMatchObject({
      error: { code: "invalid_email", field: "contacts.0.email" },
    });
    const noNote = await request("/v1/contacts/import", keyA.secret, {
      method: "POST",
      body: { contacts: list("nn", 1), subscribe: true },
    });
    expect(json(noNote.text)).toMatchObject({ error: { code: "invalid_note" } });
    const empty = await request("/v1/contacts/import", keyA.secret, {
      method: "POST",
      body: { contacts: [] },
    });
    expect(json(empty.text)).toMatchObject({ error: { code: "invalid_import" } });
  });

  it("needs the scopes: contacts:write to import and contacts:subscribe to subscribe", async () => {
    const read = await request("/v1/contacts/import", readOnlyA.secret, {
      method: "POST",
      body: { contacts: list("rd", 1) },
    });
    expect(read.status).toBe(403);
    const noSubscribe = await request("/v1/contacts/import", keyB.secret, {
      method: "POST",
      body: { contacts: list("ns", 1), subscribe: true, consentNote: "Ticked." },
    });
    expect(noSubscribe.status).toBe(403);
    expect(await countContacts(b)).toBe(0);
  });

  it("asks a person for a big import, imports after the yes, and only once", async () => {
    const body = { contacts: list("big", 1001) };
    const asked = await request("/v1/contacts/import", keyA.secret, { method: "POST", body });
    expect(asked.status).toBe(202);
    const pending = json(asked.text) as { status: string; total: number; approval: { id: string } };
    expect(pending).toMatchObject({
      status: "approval_pending",
      total: 1001,
      approval: { status: "pending" },
    });
    const before = await countContacts(a);
    const decided = await decideApprovalAs(db, person(a), {
      approvalId: pending.approval.id,
      decision: "approve",
    });
    expect(decided.ok).toBe(true);
    const done = await request("/v1/contacts/import", keyA.secret, { method: "POST", body });
    expect(done.status).toBe(200);
    expect(json(done.text)).toMatchObject({ status: "imported", created: 1001 });
    expect(await countContacts(a)).toBe(before + 1001);
    const again = await request("/v1/contacts/import", keyA.secret, { method: "POST", body });
    expect(again.status).toBe(202);
  });

  it("does not let another account use the approval", async () => {
    const body = { contacts: list("tenant", 1001) };
    const asked = await request("/v1/contacts/import", keyA.secret, { method: "POST", body });
    const pending = json(asked.text) as { approval: { id: string } };
    await decideApprovalAs(db, person(a), { approvalId: pending.approval.id, decision: "approve" });
    const other = await request("/v1/contacts/import", keyB.secret, { method: "POST", body });
    expect(other.status).toBe(202);
    expect(await countContacts(b)).toBe(0);
  });

  it("deletes a contact only after a person approved, and then answers 404", async () => {
    const [made] = await db
      .insert(contacts)
      .values({ accountId: a, email: `del-${run}@example.org` })
      .returning();
    if (!made) throw new Error("Setup failed.");
    const asked = await request(`/v1/contacts/${made.id}`, keyA.secret, { method: "DELETE" });
    expect(asked.status).toBe(202);
    const pending = json(asked.text) as { id: string; approval: { id: string; status: string } };
    expect(pending).toMatchObject({ id: made.id, approval: { status: "pending" } });
    expect(await db.select().from(contacts).where(eq(contacts.id, made.id))).toHaveLength(1);
    await decideApprovalAs(db, person(a), { approvalId: pending.approval.id, decision: "approve" });
    const done = await request(`/v1/contacts/${made.id}`, keyA.secret, { method: "DELETE" });
    expect(done.status).toBe(200);
    expect(json(done.text)).toEqual({ id: made.id, deleted: true });
    expect(await db.select().from(contacts).where(eq(contacts.id, made.id))).toHaveLength(0);
    const gone = await request(`/v1/contacts/${made.id}`, keyA.secret, { method: "DELETE" });
    expect(gone.status).toBe(404);
  });

  it("answers 404 for a contact of another account, and 409 for a contact with an opt-in", async () => {
    const [theirs] = await db
      .insert(contacts)
      .values({ accountId: b, email: `other-${run}@example.org` })
      .returning();
    if (!theirs) throw new Error("Setup failed.");
    const wrong = await request(`/v1/contacts/${theirs.id}`, keyA.secret, { method: "DELETE" });
    expect(wrong.status).toBe(404);
    expect(json(wrong.text)).toMatchObject({ error: { code: "contact_not_found" } });
    expect(await db.select().from(contacts).where(eq(contacts.id, theirs.id))).toHaveLength(1);

    await request("/v1/contacts/import", keyA.secret, {
      method: "POST",
      body: { contacts: list("kept", 1), subscribe: true, consentNote: "Ticked." },
    });
    const [kept] = await db
      .select()
      .from(contacts)
      .where(eq(contacts.email, `kept0-${run}@example.org`));
    if (!kept) throw new Error("Setup failed.");
    const refused = await request(`/v1/contacts/${kept.id}`, keyA.secret, { method: "DELETE" });
    expect(refused.status).toBe(409);
    expect(json(refused.text)).toMatchObject({ error: { code: "contact_has_history" } });
  });

  it("needs the contacts:delete scope to delete", async () => {
    const answer = await request("/v1/contacts/ctc_abcdefghijklmnopqrstuvwx", readOnlyA.secret, {
      method: "DELETE",
    });
    expect(answer.status).toBe(403);
  });
});

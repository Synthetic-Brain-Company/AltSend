import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  approvalRequests,
  broadcasts,
  createDb,
  domains,
  eq,
  inArray,
  senderIdentities,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The sender control routes in the real Cloudflare runtime: the Worker, Hono, core and a real
// Postgres through a Hyperdrive binding (D-113). Needs a migrated Postgres: set DATABASE_URL.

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

describe("the sender control routes in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let domainId = "";
  let domainName = "";
  let otherDomainId = "";
  let writeKey = "";
  let readKey = "";
  let otherKey = "";
  const rows = () =>
    db
      .select()
      .from(senderIdentities)
      .where(eq(senderIdentities.accountId, accountIds[0] ?? ""));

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
    const made = await db
      .insert(accounts)
      .values([{ name: "Example Sender Door A" }, { name: "Example Sender Door B" }])
      .returning();
    for (const row of made) accountIds.push(row.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: accountIds[0] ?? "",
        name: `door-${run}.example.com`,
        status: "verified",
      })
      .returning();
    const [otherDomain] = await db
      .insert(domains)
      .values({
        accountId: accountIds[1] ?? "",
        name: `other-${run}.example.com`,
        status: "verified",
      })
      .returning();
    domainId = domain?.id ?? "";
    domainName = domain?.name ?? "";
    otherDomainId = otherDomain?.id ?? "";
    writeKey = await makeKey(accountIds[0] ?? "", ["domains:write", "domains:read"]);
    readKey = await makeKey(accountIds[0] ?? "", ["domains:read"]);
    otherKey = await makeKey(accountIds[1] ?? "", ["domains:write", "domains:read"]);
  });

  afterAll(async () => {
    await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
    await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
    await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(domains).where(inArray(domains.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("makes a sender: 201 the first time, 200 after, one row, and the sender can be read", async () => {
    const input = { domainId, fromEmail: `Hello@${domainName}`, fromName: "Example Team" };
    const first = await call("POST", "/v1/senders", writeKey, input);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      domainId,
      fromEmail: `hello@${domainName}`,
      fromName: "Example Team",
      created: true,
    });
    const second = await call("POST", "/v1/senders", writeKey, input);
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ created: false });
    expect(await rows()).toHaveLength(1);
    const id = (first.body as { id: string }).id;
    const read = await call("GET", `/v1/senders/${id}`, writeKey);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ id, fromName: "Example Team" });
  });

  it("refuses an address that is not on the domain, and a domain of another account", async () => {
    const off = await call("POST", "/v1/senders", writeKey, {
      domainId,
      fromEmail: `hello@elsewhere-${run}.example.com`,
      fromName: "Example Team",
    });
    expect(off.status).toBe(422);
    const theirs = await call("POST", "/v1/senders", writeKey, {
      domainId: otherDomainId,
      fromEmail: `hello@other-${run}.example.com`,
      fromName: "Example Team",
    });
    expect(theirs.status).toBe(404);
    expect(theirs.body).toMatchObject({ error: { code: "sender_domain_not_found" } });
  });

  it("renames a sender, and keeps the address", async () => {
    const [sender] = await rows();
    const id = sender?.id ?? "";
    const renamed = await call("PATCH", `/v1/senders/${id}`, writeKey, { fromName: "New Name" });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ id, fromName: "New Name", changed: true });
    const same = await call("PATCH", `/v1/senders/${id}`, writeKey, { fromName: "New Name" });
    expect(same.body).toMatchObject({ changed: false });
    const bad = await call("PATCH", `/v1/senders/${id}`, writeKey, {
      fromName: "help@example.com",
    });
    expect(bad.status).toBe(400);
    expect((await rows())[0]?.fromEmail).toBe(`hello@${domainName}`);
  });

  it("answers 404 to another account for a rename and a removal, the same as for an unknown sender", async () => {
    const [sender] = await rows();
    const id = sender?.id ?? "";
    const theirs = await call("PATCH", `/v1/senders/${id}`, otherKey, { fromName: "Hijack" });
    const unknown = await call("PATCH", `/v1/senders/snd_${"z".repeat(24)}`, otherKey, {
      fromName: "Hijack",
    });
    expect(theirs.status).toBe(404);
    expect(theirs.body).toEqual(unknown.body);
    expect((await call("DELETE", `/v1/senders/${id}`, otherKey)).status).toBe(404);
    expect((await rows())[0]?.fromName).toBe("New Name");
  });

  it("removes a sender only after a person approved: 202 first, then 200", async () => {
    const made = await call("POST", "/v1/senders", writeKey, {
      domainId,
      fromEmail: `old@${domainName}`,
      fromName: "Old Team",
    });
    const id = (made.body as { id: string }).id;
    const asked = await call("DELETE", `/v1/senders/${id}`, writeKey);
    expect(asked.status).toBe(202);
    const approvalId = (asked.body as { approval: { id: string } }).approval.id;
    expect((await rows()).some((row) => row.id === id)).toBe(true);
    // The same call again, before a person decided, gives the same request and removes nothing.
    const again = await call("DELETE", `/v1/senders/${id}`, writeKey);
    expect(again.status).toBe(202);
    expect((again.body as { approval: { id: string } }).approval.id).toBe(approvalId);
    await db
      .update(approvalRequests)
      .set({ status: "approved", decidedAt: new Date() })
      .where(eq(approvalRequests.id, approvalId));
    const done = await call("DELETE", `/v1/senders/${id}`, writeKey);
    expect(done).toEqual({ status: 200, body: { id, deleted: true } });
    expect((await rows()).some((row) => row.id === id)).toBe(false);
  });

  it("keeps a sender that a broadcast uses", async () => {
    const [sender] = await rows();
    await db.insert(broadcasts).values({
      accountId: accountIds[0] ?? "",
      name: "December news",
      senderId: sender?.id ?? "",
      subject: "News",
      bodyText: "Hello.",
      status: "draft",
    });
    const answer = await call("DELETE", `/v1/senders/${sender?.id}`, writeKey);
    expect(answer.status).toBe(409);
    expect(answer.body).toMatchObject({ error: { code: "sender_in_use" } });
  });

  it("refuses a key that cannot write domains, a wrong key, and another method", async () => {
    const input = { domainId, fromEmail: `no@${domainName}`, fromName: "Example Team" };
    expect((await call("POST", "/v1/senders", readKey, input)).status).toBe(403);
    expect((await call("POST", "/v1/senders", "sk_wrong", input)).status).toBe(401);
    expect((await call("PUT", "/v1/senders", writeKey)).status).toBe(405);
    expect((await rows()).some((row) => row.fromEmail.startsWith("no@"))).toBe(false);
  });
});

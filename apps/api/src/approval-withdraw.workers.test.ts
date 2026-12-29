import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  approvalRequests,
  createDb,
  eq,
  inArray,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The withdraw route and the new statuses in the real Cloudflare runtime: the Worker, Hono, core
// and a real Postgres through a Hyperdrive binding (D-114). Needs a migrated Postgres: set DATABASE_URL.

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

describe("withdrawing a request in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let counter = 0;
  let askerKey = "";
  let askerKeyId = "";
  let otherKey = "";
  let noScopeKey = "";
  let strangerKey = "";

  const makeKey = async (id: string, scopes: string[]) => {
    const result = await createApiKey(db, {
      accountId: id,
      actor: { type: "system" },
      name: "Example key",
      scopes,
    });
    if (!result.ok) throw new Error("Setup failed.");
    return { secret: result.key.secret, id: result.key.id };
  };
  const ask = async (accountId: string, requestedById: string | null = askerKeyId) => {
    const [row] = await db
      .insert(approvalRequests)
      .values({
        accountId,
        kind: "delete_data",
        subjectType: "thing",
        subjectId: `thing_${run}_${++counter}`,
        summary: "Remove the thing.",
        requestedByType: "key",
        requestedById,
      })
      .returning({ id: approvalRequests.id });
    if (!row) throw new Error("Setup failed.");
    return row.id;
  };
  const statusOf = async (id: string) => {
    const [row] = await db.select().from(approvalRequests).where(eq(approvalRequests.id, id));
    return row?.status;
  };

  beforeAll(async () => {
    const made = await db
      .insert(accounts)
      .values([{ name: `Example Withdraw A ${run}` }, { name: `Example Withdraw B ${run}` }])
      .returning();
    for (const row of made) accountIds.push(row.id);
    const asker = await makeKey(accountIds[0] ?? "", ["approvals:read"]);
    askerKey = asker.secret;
    askerKeyId = asker.id;
    otherKey = (await makeKey(accountIds[0] ?? "", ["approvals:read"])).secret;
    noScopeKey = (await makeKey(accountIds[0] ?? "", ["lists:read"])).secret;
    strangerKey = (await makeKey(accountIds[1] ?? "", ["approvals:read"])).secret;
  });

  afterAll(async () => {
    await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("withdraws the key's own waiting request: 200, then 200 with changed false", async () => {
    const id = await ask(accountIds[0] ?? "");
    const first = await call("POST", `/v1/approvals/${id}/withdraw`, askerKey);
    expect(first).toEqual({ status: 200, body: { id, status: "withdrawn", changed: true } });
    expect(await statusOf(id)).toBe("withdrawn");
    const second = await call("POST", `/v1/approvals/${id}/withdraw`, askerKey);
    expect(second).toEqual({ status: 200, body: { id, status: "withdrawn", changed: false } });
  });

  it("shows the new status when the request is read, and in the list filter", async () => {
    const id = await ask(accountIds[0] ?? "");
    await call("POST", `/v1/approvals/${id}/withdraw`, askerKey);
    const read = await call("GET", `/v1/approvals/${id}`, askerKey);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ id, status: "withdrawn" });
    const listed = await call("GET", "/v1/approvals?status=withdrawn", askerKey);
    expect(listed.status).toBe(200);
    const data = (listed.body as { data: { id: string }[] }).data;
    expect(data.map((row) => row.id)).toContain(id);
  });

  it("answers 404 for a request of another key, of another account and an unknown one, all the same", async () => {
    const id = await ask(accountIds[0] ?? "");
    const byOther = await call("POST", `/v1/approvals/${id}/withdraw`, otherKey);
    const byStranger = await call("POST", `/v1/approvals/${id}/withdraw`, strangerKey);
    const unknown = await call("POST", `/v1/approvals/apr_${"z".repeat(24)}/withdraw`, askerKey);
    expect(byOther.status).toBe(404);
    expect(byStranger).toEqual(byOther);
    expect(unknown).toEqual(byOther);
    expect(await statusOf(id)).toBe("pending");
  });

  it("refuses a key without the scope and a wrong key, and changes nothing", async () => {
    const id = await ask(accountIds[0] ?? "");
    expect((await call("POST", `/v1/approvals/${id}/withdraw`, noScopeKey)).status).toBe(403);
    expect((await call("POST", `/v1/approvals/${id}/withdraw`, "sk_wrong")).status).toBe(401);
    expect((await call("GET", `/v1/approvals/${id}/withdraw`, askerKey)).status).toBe(405);
    expect(await statusOf(id)).toBe("pending");
  });

  it("answers 409 for a request that a person already rejected", async () => {
    const id = await ask(accountIds[0] ?? "");
    await db
      .update(approvalRequests)
      .set({ status: "rejected" })
      .where(eq(approvalRequests.id, id));
    const answer = await call("POST", `/v1/approvals/${id}/withdraw`, askerKey);
    expect(answer.status).toBe(409);
    expect(answer.body).toMatchObject({ error: { code: "approval_already_decided" } });
  });
});

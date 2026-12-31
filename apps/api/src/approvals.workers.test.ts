import { env } from "cloudflare:workers";
import { createApiKey, decideApprovalAs, openApproval, type PersonCaller } from "@altsend/core";
import { accounts, activityLogEntries, apiKeys, approvalRequests, createDb, eq } from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// GET /v1/approvals in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-098). Needs a migrated Postgres: set DATABASE_URL (see
// `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The approval reads must not queue.");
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

describe("GET /v1/approvals in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let readerA = { id: "", secret: "" };
  let sendOnlyA = { id: "", secret: "" };
  let readerB = { id: "", secret: "" };
  // Account A has three requests, from oldest to newest: broadcast (approved), hold (pending),
  // domain (pending). Account B has one.
  let ids: string[] = [];
  let theirs = "";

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

  const ask = async (
    accountId: string,
    kind: "broadcast_send" | "release_hold" | "domain_change",
    subjectId: string,
  ) => {
    const result = await openApproval(db, {
      accountId,
      actor: { type: "agent", id: "key_example" },
      kind,
      subjectType: "thing",
      subjectId,
      summary: "A plain sentence for the person who decides.",
    });
    if (!result.ok) throw new Error("Setup failed.");
    // Requests made in one test run must come in a fixed order.
    await new Promise((resolve) => setTimeout(resolve, 5));
    return result.approvalId;
  };

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Approvals Door A" }, { name: "Example Approvals Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    readerA = await makeKey(a, ["approvals:read"]);
    sendOnlyA = await makeKey(a, ["emails:send"]);
    readerB = await makeKey(b, ["approvals:read"]);
    const first = await ask(a, "broadcast_send", "bct_one");
    const second = await ask(a, "release_hold", "bct_two");
    const third = await ask(a, "domain_change", "dom_one");
    ids = [third, second, first];
    theirs = await ask(b, "broadcast_send", "bct_one");
    const person: PersonCaller = {
      kind: "person",
      accountId: a,
      userId: "usr_exampleuser",
      role: "owner",
    };
    await decideApprovalAs(db, person, { approvalId: first, decision: "approve", note: "Fine." });
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(approvalRequests).where(eq(approvalRequests.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  const list = async (query: string, secret = readerA.secret) => {
    const answer = await get(`/v1/approvals${query}`, secret);
    return {
      ...answer,
      body: JSON.parse(answer.text) as {
        data: { id: string; status: string; kind: string }[];
        nextCursor: string | null;
      },
    };
  };

  it("lists the requests of the account, newest first, with the no-store header", async () => {
    const answer = await list("");
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(answer.body.data.map((row) => row.id)).toEqual(ids);
    expect(answer.body.nextCursor).toBeNull();
  });

  it("shows what a person decided, and nothing about another account", async () => {
    const answer = await list("?status=approved");
    expect(answer.body.data.map((row) => row.id)).toEqual([ids[2]]);
    expect(JSON.parse(answer.text).data[0]).toMatchObject({
      status: "approved",
      kind: "broadcast_send",
      subjectType: "thing",
      subjectId: "bct_one",
      requestedByType: "agent",
      decidedById: "usr_exampleuser",
      decisionNote: "Fine.",
      usedAt: null,
    });
    expect(answer.text).not.toContain(theirs);
  });

  it("filters by status and by kind, and by time", async () => {
    expect((await list("?status=pending")).body.data.map((row) => row.id)).toEqual([
      ids[0],
      ids[1],
    ]);
    expect((await list("?status=rejected")).body.data).toEqual([]);
    expect((await list("?kind=release_hold")).body.data.map((row) => row.id)).toEqual([ids[1]]);
    expect((await list("?since=2999-01-01T00:00:00Z")).body.data).toEqual([]);
    expect((await list("?until=2000-01-01T00:00:00Z")).body.data).toEqual([]);
  });

  it("pages through the requests with the cursor", async () => {
    const first = await list("?limit=2");
    expect(first.body.data.map((row) => row.id)).toEqual([ids[0], ids[1]]);
    expect(first.body.nextCursor).not.toBeNull();
    const second = await list(`?limit=2&cursor=${first.body.nextCursor}`);
    expect(second.body.data.map((row) => row.id)).toEqual([ids[2]]);
    expect(second.body.nextCursor).toBeNull();
  });

  it("gives account B only its own request", async () => {
    const answer = await list("", readerB.secret);
    expect(answer.body.data.map((row) => row.id)).toEqual([theirs]);
  });

  it("reads one request, and answers 404 for another account's request the same as for a missing one", async () => {
    const own = await get(`/v1/approvals/${ids[2]}`, readerA.secret);
    expect(own.status).toBe(200);
    expect(JSON.parse(own.text)).toMatchObject({ id: ids[2], status: "approved" });
    const foreign = await get(`/v1/approvals/${theirs}`, readerA.secret);
    const missing = await get(`/v1/approvals/apr_${"A".repeat(24)}`, readerA.secret);
    expect(foreign.status).toBe(404);
    expect(foreign.text).toBe(missing.text);
    expect(JSON.parse(foreign.text)).toMatchObject({
      error: { code: "approval_not_found", field: "id" },
    });
  });

  it("answers 403 missing_scope for a key without approvals:read, and 401 for no key", async () => {
    expect((await get("/v1/approvals", sendOnlyA.secret)).status).toBe(403);
    expect((await get(`/v1/approvals/${ids[0]}`, sendOnlyA.secret)).status).toBe(403);
    expect((await get("/v1/approvals")).status).toBe(401);
  });

  it("answers 400 for a bad query", async () => {
    for (const query of ["?status=open", "?kind=nonsense", "?page=2", "?limit=abc"]) {
      const answer = await get(`/v1/approvals${query}`, readerA.secret);
      expect(answer.status).toBe(400);
      expect(answer.text).toContain("invalid_request");
    }
  });

  it("has no route that makes or decides a request, and a read key changes nothing", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const list = await request("/v1/approvals", readerA.secret, method);
      expect([404, 405]).toContain(list.status);
      const one = await request(`/v1/approvals/${ids[0]}`, readerA.secret, method);
      expect(one.status).toBe(404);
      // Changed on purpose (D-140, approved by Mridu). `approve` is now a route for a signed-in
      // person. A key never opens it: a POST gets `server_misconfigured` here, because this test
      // sets no sign-in settings, and a real Worker gives `not_signed_in`. Both are refusals, and
      // neither decides. Any other method is `405`.
      const approve = await request(`/v1/approvals/${ids[0]}/approve`, readerA.secret, method);
      expect(approve.status).toBe(method === "POST" ? 500 : 405);
    }
    const answer = await list("?status=pending");
    expect(answer.body.data.map((row) => row.id)).toEqual([ids[0], ids[1]]);
  });
});

import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  approvalRequests,
  broadcasts,
  contacts,
  createDb,
  domains,
  eq,
  inArray,
  listMembers,
  lists,
  senderIdentities,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The list routes in the real Cloudflare runtime: the Worker, Hono, core and a real
// Postgres through a Hyperdrive binding (D-103). Needs a migrated Postgres: set DATABASE_URL (see
// `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The list routes must not queue.");
      },
    },
    MAX_REQUEST_BYTES: "100000",
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function request(
  path: string,
  secret: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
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
        ...init.headers,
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

describe("the list routes in the Worker", () => {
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
  let writerA = { id: "", secret: "" };
  let readerA = { id: "", secret: "" };
  let writerB = { id: "", secret: "" };
  let senderA = "";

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

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example List Door A" }, { name: "Example List Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    const all = [
      "lists:write",
      "lists:read",
      "contacts:read",
      "contacts:write",
      "broadcasts:write",
    ];
    writerA = await makeKey(a, all);
    readerA = await makeKey(a, ["lists:read", "contacts:read"]);
    writerB = await makeKey(b, all);
    const [domain] = await db
      .insert(domains)
      .values({ accountId: a, name: `door-a-${run}.example.com`, status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId: a,
        domainId: domain.id,
        fromEmail: `news@${domain.name}`,
        fromName: "Example",
      })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    senderA = sender.id;
  });

  afterAll(async () => {
    await db.delete(listMembers).where(inArray(listMembers.accountId, accountIds));
    await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
    await db.delete(lists).where(inArray(lists.accountId, accountIds));
    await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
    await db.delete(domains).where(inArray(domains.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  const makeList = async (secret: string, name: string) => {
    const answer = await request("/v1/lists", secret, { method: "POST", body: { name } });
    expect([200, 201]).toContain(answer.status);
    return json(answer.text);
  };
  const makeContact = async (tag: string) => {
    const answer = await request("/v1/contacts", writerA.secret, {
      method: "POST",
      body: { email: `${tag}-${run}@example.org` },
    });
    expect(answer.status).toBeLessThan(300);
    return String(json(answer.text).id);
  };

  it("makes a list, finds it again by name, reads it, lists it and renames it", async () => {
    const made = await makeList(writerA.secret, `Customers ${run}`);
    expect(made).toMatchObject({ name: `Customers ${run}`, memberCount: 0, created: true });
    expect(String(made.id)).toMatch(/^lst_[0-9A-Za-z]{24}$/);

    const again = await request("/v1/lists", writerA.secret, {
      method: "POST",
      body: { name: `CUSTOMERS ${run}` },
    });
    expect(again.status).toBe(200);
    expect(json(again.text)).toMatchObject({ id: made.id, created: false });

    const read = await request(`/v1/lists/${made.id}`, readerA.secret);
    expect(read.status).toBe(200);
    expect(read.headers.get("cache-control")).toBe("no-store");
    expect(json(read.text)).toMatchObject({ id: made.id, memberCount: 0 });

    const page = await request("/v1/lists?limit=100", readerA.secret);
    expect(page.status).toBe(200);
    expect((json(page.text).data as { id: string }[]).map((l) => l.id)).toContain(made.id);

    const renamed = await request(`/v1/lists/${made.id}`, writerA.secret, {
      method: "PATCH",
      body: { name: `Clients ${run}` },
    });
    expect(renamed.status).toBe(200);
    expect(json(renamed.text)).toMatchObject({ name: `Clients ${run}`, changed: true });
  });

  it("refuses a name that is taken with 409", async () => {
    const one = await makeList(writerA.secret, `Taken ${run}`);
    const two = await makeList(writerA.secret, `Free ${run}`);
    const clash = await request(`/v1/lists/${two.id}`, writerA.secret, {
      method: "PATCH",
      body: { name: `taken ${run}` },
    });
    expect(clash.status).toBe(409);
    expect(json(clash.text)).toMatchObject({ error: { code: "list_name_taken", field: "name" } });
    expect(one.id).not.toBe(two.id);
  });

  it("puts contacts on a list, shows them, takes one off and is safe to repeat", async () => {
    const list = await makeList(writerA.secret, `Members ${run}`);
    const one = await makeContact("m1");
    const two = await makeContact("m2");
    const added = await request(`/v1/lists/${list.id}/contacts`, writerA.secret, {
      method: "POST",
      body: { contactIds: [one, two] },
    });
    expect(added.status).toBe(200);
    expect(json(added.text)).toEqual({ added: 2, existing: 0 });
    const repeat = await request(`/v1/lists/${list.id}/contacts`, writerA.secret, {
      method: "POST",
      body: { contactIds: [one] },
    });
    expect(json(repeat.text)).toEqual({ added: 0, existing: 1 });

    const members = await request(`/v1/lists/${list.id}/contacts`, readerA.secret);
    expect(members.status).toBe(200);
    expect((json(members.text).data as { id: string }[]).map((c) => c.id).sort()).toEqual(
      [one, two].sort(),
    );
    const count = await request(`/v1/lists/${list.id}`, readerA.secret);
    expect(json(count.text)).toMatchObject({ memberCount: 2 });

    const removed = await request(`/v1/lists/${list.id}/contacts/${one}`, writerA.secret, {
      method: "DELETE",
    });
    expect(json(removed.text)).toEqual({ removed: true });
    const removedAgain = await request(`/v1/lists/${list.id}/contacts/${one}`, writerA.secret, {
      method: "DELETE",
    });
    expect(json(removedAgain.text)).toEqual({ removed: false });
  });

  it("names the place of a contact ID that is not one of ours, and adds nobody", async () => {
    const list = await makeList(writerA.secret, `Place ${run}`);
    const mine = await makeContact("p1");
    const answer = await request(`/v1/lists/${list.id}/contacts`, writerA.secret, {
      method: "POST",
      body: { contactIds: [mine, "ctc_000000000000000000000000"] },
    });
    expect(answer.status).toBe(404);
    expect(json(answer.text)).toMatchObject({
      error: { code: "contact_not_found", field: "contactIds.1" },
    });
    const after = await request(`/v1/lists/${list.id}`, readerA.secret);
    expect(json(after.text)).toMatchObject({ memberCount: 0 });
  });

  it("answers 404, never 403, for a list of another account, on every route", async () => {
    const theirs = await makeList(writerB.secret, `Theirs ${run}`);
    const mine = await makeContact("x1");
    const probes: [string, string, unknown?][] = [
      ["GET", `/v1/lists/${theirs.id}`],
      ["PATCH", `/v1/lists/${theirs.id}`, { name: "Mine now" }],
      ["DELETE", `/v1/lists/${theirs.id}`],
      ["POST", `/v1/lists/${theirs.id}/contacts`, { contactIds: [mine] }],
      ["GET", `/v1/lists/${theirs.id}/contacts`],
      ["DELETE", `/v1/lists/${theirs.id}/contacts/${mine}`],
    ];
    for (const [method, path, body] of probes) {
      const answer = await request(path, writerA.secret, {
        method,
        ...(body === undefined ? {} : { body }),
      });
      expect(answer.status, `${method} ${path}`).toBe(404);
      expect(json(answer.text)).toMatchObject({ error: { code: "list_not_found" } });
    }
    const still = await request(`/v1/lists/${theirs.id}`, writerB.secret);
    expect(json(still.text)).toMatchObject({ name: `Theirs ${run}`, memberCount: 0 });
  });

  it("does not show a list of another account in the page", async () => {
    const theirs = await makeList(writerB.secret, `Hidden ${run}`);
    const page = await request("/v1/lists?limit=100", writerA.secret);
    expect((json(page.text).data as { id: string }[]).map((l) => l.id)).not.toContain(theirs.id);
  });

  it("checks the scopes", async () => {
    const list = await makeList(writerA.secret, `Scopes ${run}`);
    const write = await request("/v1/lists", readerA.secret, {
      method: "POST",
      body: { name: "Nope" },
    });
    expect(write.status).toBe(403);
    const del = await request(`/v1/lists/${list.id}`, readerA.secret, { method: "DELETE" });
    expect(del.status).toBe(403);
    const none = await request("/v1/lists", "sk_wrong");
    expect(none.status).toBe(401);
  });

  it("asks a person before it deletes: 202 first, and the list stays", async () => {
    const list = await makeList(writerA.secret, `Delete ${run}`);
    const member = await makeContact("d1");
    await request(`/v1/lists/${list.id}/contacts`, writerA.secret, {
      method: "POST",
      body: { contactIds: [member] },
    });
    const asked = await request(`/v1/lists/${list.id}`, writerA.secret, { method: "DELETE" });
    expect(asked.status).toBe(202);
    expect(json(asked.text)).toMatchObject({ id: list.id, approval: { status: "pending" } });
    const again = await request(`/v1/lists/${list.id}`, writerA.secret, { method: "DELETE" });
    expect(again.status).toBe(202);
    expect(json(again.text)).toEqual(json(asked.text));
    const still = await request(`/v1/lists/${list.id}`, readerA.secret);
    expect(json(still.text)).toMatchObject({ memberCount: 1 });
    const requests = await db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.subjectId, String(list.id)));
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ kind: "delete_data", status: "pending" });
  });

  it("uses a list on a broadcast, and keeps a list that a broadcast uses", async () => {
    const list = await makeList(writerA.secret, `Used ${run}`);
    const made = await request("/v1/broadcasts", writerA.secret, {
      method: "POST",
      body: {
        name: "December news",
        senderId: senderA,
        subject: "What is new",
        bodyText: "Hello.",
        listId: list.id,
      },
    });
    expect(made.status).toBe(201);
    expect(json(made.text)).toMatchObject({ listId: list.id });
    const del = await request(`/v1/lists/${list.id}`, writerA.secret, { method: "DELETE" });
    expect(del.status).toBe(409);
    expect(json(del.text)).toMatchObject({ error: { code: "list_in_use" } });
    const bad = await request("/v1/broadcasts", writerA.secret, {
      method: "POST",
      body: {
        name: "Other",
        senderId: senderA,
        subject: "Other",
        bodyText: "Hello.",
        listId: "lst_000000000000000000000000",
      },
    });
    expect(bad.status).toBe(404);
    expect(json(bad.text)).toMatchObject({ error: { code: "list_not_found", field: "listId" } });
  });

  it("imports into a list and counts the new links", async () => {
    const list = await makeList(writerA.secret, `Import ${run}`);
    const answer = await request("/v1/contacts/import", writerA.secret, {
      method: "POST",
      body: {
        contacts: [{ email: `i1-${run}@example.org` }, { email: `i2-${run}@example.org` }],
        listId: list.id,
      },
    });
    expect(answer.status).toBe(200);
    expect(json(answer.text)).toMatchObject({ created: 2, addedToList: 2 });
    const count = await request(`/v1/lists/${list.id}`, readerA.secret);
    expect(json(count.text)).toMatchObject({ memberCount: 2 });
  });

  it("answers 405 with Allow for a method that the path does not take", async () => {
    const answer = await request("/v1/lists", writerA.secret, { method: "DELETE" });
    expect(answer.status).toBe(405);
    expect(answer.headers.get("allow")).toBe("GET, POST");
  });
});

import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  broadcasts,
  contacts,
  createDb,
  domains,
  eq,
  inArray,
  lists,
  segments,
  senderIdentities,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// Segments (D-126) in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding. Needs a migrated Postgres: set DATABASE_URL.

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    MAX_REQUEST_BYTES: "100000",
    TRANSACTIONAL_QUEUE: { send: async () => {} },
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

const RULE = { conditions: [{ type: "attribute", name: "plan", op: "equals", value: "pro" }] };

describe("segments in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let counter = 0;

  const SCOPES = [
    "segments:read",
    "segments:write",
    "contacts:read",
    "broadcasts:write",
    "broadcasts:read",
  ];
  async function setupAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Segments Door ${run} ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `sw${counter}-${run}.example.com`,
        status: "verified",
      })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId: account.id,
        domainId: domain.id,
        fromEmail: `news@${domain.name}`,
        fromName: "Example News",
      })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    const made = await createApiKey(db, {
      accountId: account.id,
      actor: { type: "system" },
      name: "Example key",
      scopes: SCOPES,
    });
    if (!made.ok) throw new Error("Setup failed.");
    return { accountId: account.id, sender, secret: made.key.secret };
  }

  afterAll(async () => {
    await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
    await db.delete(segments).where(inArray(segments.accountId, accountIds));
    await db.delete(lists).where(inArray(lists.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
    await db.delete(domains).where(inArray(domains.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("saves, reads, lists, changes and counts a segment", async () => {
    const s = await setupAccount();
    await db.insert(contacts).values([
      {
        accountId: s.accountId,
        email: `a-${run}@example.org`,
        subscriptionStatus: "subscribed",
        attributes: { plan: "pro" },
      },
      {
        accountId: s.accountId,
        email: `b-${run}@example.org`,
        subscriptionStatus: "never_subscribed",
        attributes: { plan: "pro" },
      },
      {
        accountId: s.accountId,
        email: `c-${run}@example.org`,
        subscriptionStatus: "subscribed",
        attributes: { plan: "free" },
      },
    ]);
    const created = await call("POST", "/v1/segments", s.secret, { name: "Pro users", rule: RULE });
    expect(created.status).toBe(201);
    const made = created.body as { id: string };
    expect(made).toMatchObject({ created: true, name: "Pro users", rule: RULE });
    expect(made.id).toMatch(/^seg_[0-9A-Za-z]{24}$/);

    const read = await call("GET", `/v1/segments/${made.id}`, s.secret);
    expect(read.body).toMatchObject({ id: made.id, rule: RULE });

    const list = await call("GET", "/v1/segments", s.secret);
    expect(list.body).toMatchObject({ data: [{ id: made.id }], nextCursor: null });
    expect(JSON.stringify(list.body)).not.toContain("rule");

    const count = await call("GET", `/v1/segments/${made.id}/count`, s.secret);
    expect(count).toMatchObject({
      status: 200,
      body: { id: made.id, matching: 2, reachable: 1 },
    });
    expect(JSON.stringify(count.body)).not.toContain("@");

    const changed = await call("PATCH", `/v1/segments/${made.id}`, s.secret, { name: "Pros" });
    expect(changed.body).toMatchObject({ name: "Pros", changed: true });
    const same = await call("PATCH", `/v1/segments/${made.id}`, s.secret, {
      name: "Pros",
      rule: RULE,
    });
    expect(same.body).toMatchObject({ changed: false });
  });

  it("filters the contact list by a segment", async () => {
    const s = await setupAccount();
    await db.insert(contacts).values([
      { accountId: s.accountId, email: `p-${run}@example.org`, attributes: { plan: "pro" } },
      { accountId: s.accountId, email: `f-${run}@example.org`, attributes: { plan: "free" } },
    ]);
    const made = (await call("POST", "/v1/segments", s.secret, { name: "Pro users", rule: RULE }))
      .body as { id: string };
    const answer = await call("GET", `/v1/contacts?segmentId=${made.id}`, s.secret);
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ data: [{ email: `p-${run}@example.org` }] });
    expect((answer.body as { data: unknown[] }).data).toHaveLength(1);
  });

  it("makes a broadcast draft with a segment, and shows the segment ID", async () => {
    const s = await setupAccount();
    const seg = (await call("POST", "/v1/segments", s.secret, { name: "Pro", rule: RULE }))
      .body as { id: string };
    const draft = await call("POST", "/v1/broadcasts", s.secret, {
      name: "News",
      senderId: s.sender.id,
      subject: "News",
      bodyText: "Hello",
      segmentId: seg.id,
    });
    expect(draft).toMatchObject({ status: 201, body: { segmentId: seg.id, status: "draft" } });
    expect(JSON.stringify(draft.body)).not.toContain("audienceRule");
    const id = (draft.body as { id: string }).id;
    const cleared = await call("PATCH", `/v1/broadcasts/${id}`, s.secret, { segmentId: null });
    expect(cleared.body).toMatchObject({ segmentId: null, changed: true });
  });

  it("says 400 for a bad rule, 404 for another account's segment, and 404 for a bad segmentId", async () => {
    const a = await setupAccount();
    const b = await setupAccount();
    const bad = await call("POST", "/v1/segments", a.secret, {
      name: "Bad",
      rule: { conditions: [{ type: "attribute", name: "Plan", op: "exists" }] },
    });
    expect(bad).toMatchObject({
      status: 400,
      body: { error: { code: "invalid_segment", field: "rule.conditions[0].name" } },
    });
    const theirs = (await call("POST", "/v1/segments", b.secret, { name: "Theirs", rule: RULE }))
      .body as { id: string };
    for (const [method, path, body] of [
      ["GET", `/v1/segments/${theirs.id}`, undefined],
      ["GET", `/v1/segments/${theirs.id}/count`, undefined],
      ["PATCH", `/v1/segments/${theirs.id}`, { name: "Mine" }],
    ] as const) {
      const answer = await call(method, path, a.secret, body);
      expect(answer).toMatchObject({
        status: 404,
        body: { error: { code: "segment_not_found" } },
      });
    }
    const draft = await call("POST", "/v1/broadcasts", a.secret, {
      name: "News",
      senderId: a.sender.id,
      subject: "News",
      bodyText: "Hello",
      segmentId: theirs.id,
    });
    expect(draft).toMatchObject({
      status: 404,
      body: { error: { code: "segment_not_found", field: "segmentId" } },
    });
    const filter = await call("GET", `/v1/contacts?segmentId=${theirs.id}`, a.secret);
    expect(filter).toMatchObject({
      status: 404,
      body: { error: { code: "segment_not_found", field: "segmentId" } },
    });
    // A rule that names another account's list is refused with the list code.
    const theirList = await db
      .insert(lists)
      .values({ accountId: b.accountId, name: "Their list" })
      .returning();
    const refused = await call("POST", "/v1/segments", a.secret, {
      name: "Mine",
      rule: { conditions: [{ type: "list", listId: theirList[0]?.id }] },
    });
    expect(refused).toMatchObject({
      status: 404,
      body: { error: { code: "list_not_found", field: "rule.conditions[0].listId" } },
    });
    const row = await db.select().from(segments).where(eq(segments.accountId, a.accountId));
    expect(row).toEqual([]);
  });
});

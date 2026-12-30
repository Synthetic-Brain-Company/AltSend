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
  listMembers,
  lists,
  messages,
  senderIdentities,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The routes of D-116 in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding. Needs a migrated Postgres: set DATABASE_URL.

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    MAX_REQUEST_BYTES: "100000",
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function call(
  method: string,
  path: string,
  secret: string,
  body?: unknown,
  extra: Record<string, string> = {},
) {
  const ctx = {
    waitUntil: () => {},
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request(`https://api.example.test${path}`, {
      method,
      headers: {
        authorization: `Bearer ${secret}`,
        "content-type": "application/json",
        ...extra,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    makeEnv(),
    ctx,
  );
  return { status: response.status, body: JSON.parse(await response.text()) as unknown };
}

describe("broadcast tools in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let counter = 0;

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
  const setupAccount = async () => {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Tools Door ${run} ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `tw${counter}-${run}.example.com`,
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
    const [list] = await db
      .insert(lists)
      .values({ accountId: account.id, name: `Customers ${run} ${counter}` })
      .returning();
    const [contact] = await db
      .insert(contacts)
      .values({
        accountId: account.id,
        email: `reader-${counter}-${run}@example.org`,
        subscriptionStatus: "subscribed",
      })
      .returning();
    if (!list || !contact) throw new Error("Setup failed.");
    await db
      .insert(listMembers)
      .values({ accountId: account.id, listId: list.id, contactId: contact.id });
    const [made] = await db
      .insert(broadcasts)
      .values({
        accountId: account.id,
        name: "December news",
        senderId: sender.id,
        subject: "News",
        bodyText: "Hello.",
        bodyHtml: "<p>Hello.</p>",
        listId: list.id,
      })
      .returning();
    if (!made) throw new Error("Setup failed.");
    const all = ["broadcasts:write", "broadcasts:read", "contacts:read", "lists:read"];
    return {
      accountId: account.id,
      sender,
      list,
      contact,
      broadcast: made,
      key: await makeKey(account.id, all),
      readKey: await makeKey(account.id, ["broadcasts:read"]),
    };
  };
  type Setup = Awaited<ReturnType<typeof setupAccount>>;
  let mine: Setup;
  let theirs: Setup;

  beforeAll(async () => {
    mine = await setupAccount();
    theirs = await setupAccount();
  });

  afterAll(async () => {
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(messages).where(inArray(messages.accountId, accountIds));
    await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
    await db.delete(listMembers).where(inArray(listMembers.accountId, accountIds));
    await db.delete(lists).where(inArray(lists.accountId, accountIds));
    await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(domains).where(inArray(domains.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("copies a broadcast: 201 for the first call, 200 for a repeat with the same key", async () => {
    const path = `/v1/broadcasts/${mine.broadcast.id}/duplicate`;
    const headers = { "idempotency-key": `copy-${run}` };
    const first = await call("POST", path, mine.key, undefined, headers);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      name: "December news (copy)",
      status: "draft",
      revision: 1,
      listId: mine.list.id,
      senderId: mine.sender.id,
      created: true,
    });
    const again = await call("POST", path, mine.key, undefined, headers);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({
      id: (first.body as { id: string }).id,
      created: false,
    });
    const listed = await call("GET", "/v1/broadcasts", mine.key);
    expect((listed.body as { data: unknown[] }).data).toHaveLength(2);
  });

  it("answers 404 to another account, as for an unknown broadcast, and copies nothing", async () => {
    const copy = await call("POST", `/v1/broadcasts/${theirs.broadcast.id}/duplicate`, mine.key);
    const unknown = await call("POST", `/v1/broadcasts/bct_${"z".repeat(24)}/duplicate`, mine.key);
    expect(copy.status).toBe(404);
    expect(unknown).toEqual(copy);
    const preview = await call("GET", `/v1/broadcasts/${theirs.broadcast.id}/preview`, mine.key);
    expect(preview.status).toBe(404);
    expect(
      await db.select().from(broadcasts).where(eq(broadcasts.accountId, theirs.accountId)),
    ).toHaveLength(1);
  });

  it("previews a broadcast, and a key without the scope cannot copy", async () => {
    const shown = await call("GET", `/v1/broadcasts/${mine.broadcast.id}/preview`, mine.readKey);
    expect(shown.status).toBe(200);
    expect(shown.body).toEqual({
      id: mine.broadcast.id,
      status: "draft",
      revision: 1,
      from: { name: "Example News", address: mine.sender.fromEmail },
      subject: "News",
      text: "Hello.",
      html: "<p>Hello.</p>",
      footer: {
        text: "--\nYou get this email because you agreed to hear from the sender.\nUnsubscribe: [unsubscribe link]\n",
        html: expect.stringContaining('<a href="[unsubscribe link]">Unsubscribe</a>'),
      },
      senderDomainVerified: true,
      problems: [],
    });
    const refused = await call(
      "POST",
      `/v1/broadcasts/${mine.broadcast.id}/duplicate`,
      mine.readKey,
    );
    expect(refused.status).toBe(403);
  });

  it("lists the lists of a contact, and refuses a contact of another account", async () => {
    const shown = await call("GET", `/v1/contacts/${mine.contact.id}/lists`, mine.key);
    expect(shown.status).toBe(200);
    expect(shown.body).toMatchObject({
      data: [{ id: mine.list.id, name: mine.list.name, memberCount: 1 }],
      nextCursor: null,
    });
    const foreign = await call("GET", `/v1/contacts/${theirs.contact.id}/lists`, mine.key);
    expect(foreign.status).toBe(404);
  });

  it("filters the broadcast list by sender and by list, and a foreign one gives an empty page", async () => {
    const bySender = await call("GET", `/v1/broadcasts?senderId=${mine.sender.id}`, mine.key);
    expect((bySender.body as { data: unknown[] }).data.length).toBeGreaterThan(0);
    const byList = await call("GET", `/v1/broadcasts?listId=${mine.list.id}`, mine.key);
    expect((byList.body as { data: unknown[] }).data.length).toBeGreaterThan(0);
    const foreign = await call("GET", `/v1/broadcasts?listId=${theirs.list.id}`, mine.key);
    expect(foreign).toEqual({ status: 200, body: { data: [], nextCursor: null } });
    const bad = await call("GET", "/v1/broadcasts?listId=nope", mine.key);
    expect(bad.status).toBe(400);
  });
});

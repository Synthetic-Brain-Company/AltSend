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
  messages,
  senderIdentities,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The cancel route in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-115). Needs a migrated Postgres: set DATABASE_URL.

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

describe("cancelling a broadcast in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let counter = 0;
  let domainId = "";
  let senderId = "";
  let strangerSenderId = "";
  let strangerDomainId = "";
  let writeKey = "";
  let readKey = "";
  let strangerKey = "";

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
  const setupAccount = async (name: string) => {
    const [account] = await db.insert(accounts).values({ name }).returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `cw${++counter}-${run}.example.com`,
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
    return { accountId: account.id, domainId: domain.id, senderId: sender.id };
  };
  const sending = async (accountId: string, sender: string, domain: string, waiting: number) => {
    const [row] = await db
      .insert(broadcasts)
      .values({
        accountId,
        name: "December news",
        senderId: sender,
        subject: "News",
        bodyText: "Hello.",
        status: "sending",
      })
      .returning({ id: broadcasts.id });
    if (!row) throw new Error("Setup failed.");
    const ids: string[] = [];
    for (let i = 0; i < waiting; i++) {
      const [contact] = await db
        .insert(contacts)
        .values({
          accountId,
          email: `w${++counter}-${run}@example.org`,
          subscriptionStatus: "subscribed",
        })
        .returning();
      const [message] = await db
        .insert(messages)
        .values({
          accountId,
          domainId: domain,
          contactId: contact?.id ?? "",
          stream: "marketing",
          fromAddress: `news@cw-${run}.example.com`,
          subject: "News",
          broadcastId: row.id,
        })
        .returning({ id: messages.id });
      ids.push(message?.id ?? "");
    }
    return { id: row.id, messageIds: ids };
  };
  const broadcastStatus = async (id: string) =>
    (await db.select().from(broadcasts).where(eq(broadcasts.id, id)))[0]?.status;
  const messageStatus = async (id: string) =>
    (await db.select().from(messages).where(eq(messages.id, id)))[0]?.status;

  beforeAll(async () => {
    const mine = await setupAccount(`Example Cancel Door A ${run}`);
    const theirs = await setupAccount(`Example Cancel Door B ${run}`);
    domainId = mine.domainId;
    senderId = mine.senderId;
    strangerDomainId = theirs.domainId;
    strangerSenderId = theirs.senderId;
    writeKey = await makeKey(mine.accountId, ["broadcasts:write", "broadcasts:read"]);
    readKey = await makeKey(mine.accountId, ["broadcasts:read"]);
    strangerKey = await makeKey(theirs.accountId, ["broadcasts:write", "broadcasts:read"]);
  });

  afterAll(async () => {
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(messages).where(inArray(messages.accountId, accountIds));
    await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
    await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(domains).where(inArray(domains.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("stops the waiting emails: 200 with the count, then 200 with changed false", async () => {
    const b = await sending(accountIds[0] ?? "", senderId, domainId, 3);
    const first = await call("POST", `/v1/broadcasts/${b.id}/cancel`, writeKey);
    expect(first).toEqual({
      status: 200,
      body: { id: b.id, status: "cancelled", changed: true, cancelledEmails: 3 },
    });
    expect(await broadcastStatus(b.id)).toBe("cancelled");
    for (const id of b.messageIds) expect(await messageStatus(id)).toBe("failed");
    const second = await call("POST", `/v1/broadcasts/${b.id}/cancel`, writeKey);
    expect(second).toEqual({
      status: 200,
      body: { id: b.id, status: "cancelled", changed: false, cancelledEmails: 0 },
    });
  });

  it("shows the new status when the broadcast is read, in the results and in the list filter", async () => {
    const b = await sending(accountIds[0] ?? "", senderId, domainId, 2);
    await call("POST", `/v1/broadcasts/${b.id}/cancel`, writeKey);
    const read = await call("GET", `/v1/broadcasts/${b.id}`, writeKey);
    expect(read.body).toMatchObject({ id: b.id, status: "cancelled" });
    const results = await call("GET", `/v1/broadcasts/${b.id}/results`, writeKey);
    expect(results.body).toMatchObject({
      status: "cancelled",
      counts: { failed: 2 },
      failures: [{ code: "broadcast_cancelled", count: 2 }],
    });
    const listed = await call("GET", "/v1/broadcasts?status=cancelled", writeKey);
    const data = (listed.body as { data: { id: string }[] }).data;
    expect(data.map((row) => row.id)).toContain(b.id);
  });

  it("answers 404 to another account, the same as for an unknown broadcast, and changes nothing", async () => {
    const b = await sending(accountIds[0] ?? "", senderId, domainId, 1);
    const theirs = await call("POST", `/v1/broadcasts/${b.id}/cancel`, strangerKey);
    const unknown = await call("POST", `/v1/broadcasts/bct_${"z".repeat(24)}/cancel`, strangerKey);
    expect(theirs.status).toBe(404);
    expect(unknown).toEqual(theirs);
    expect(await broadcastStatus(b.id)).toBe("sending");
    expect(await messageStatus(b.messageIds[0] ?? "")).toBe("queued");
    const mine = await sending(accountIds[1] ?? "", strangerSenderId, strangerDomainId, 1);
    expect((await call("POST", `/v1/broadcasts/${mine.id}/cancel`, writeKey)).status).toBe(404);
  });

  it("refuses a key without the scope and a wrong key, and a broadcast that is not sending", async () => {
    const b = await sending(accountIds[0] ?? "", senderId, domainId, 1);
    expect((await call("POST", `/v1/broadcasts/${b.id}/cancel`, readKey)).status).toBe(403);
    expect((await call("POST", `/v1/broadcasts/${b.id}/cancel`, "sk_wrong")).status).toBe(401);
    expect(await broadcastStatus(b.id)).toBe("sending");
    await db.update(broadcasts).set({ status: "sent" }).where(eq(broadcasts.id, b.id));
    const answer = await call("POST", `/v1/broadcasts/${b.id}/cancel`, writeKey);
    expect(answer.status).toBe(409);
    expect(answer.body).toMatchObject({ error: { code: "broadcast_not_sending" } });
  });
});

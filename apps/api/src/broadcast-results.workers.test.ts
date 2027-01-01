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
  emailEvents,
  eq,
  inArray,
  messages,
  senderIdentities,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The results route in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-107). Needs a migrated Postgres: set DATABASE_URL.

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    MAX_REQUEST_BYTES: "100000",
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function get(path: string, secret: string) {
  const ctx = {
    waitUntil: () => {},
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request(`https://api.example.test${path}`, {
      method: "GET",
      headers: { authorization: `Bearer ${secret}` },
    }),
    makeEnv(),
    ctx,
  );
  return { status: response.status, body: JSON.parse(await response.text()) as unknown };
}

describe("the results route in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let accountId = "";
  let broadcastId = "";
  let readKey = "";
  let writeKey = "";
  let otherReadKey = "";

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
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Results Door A" }, { name: "Example Results Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    accountId = accountIds[0] ?? "";
    const otherAccountId = accountIds[1] ?? "";
    const [domain] = await db
      .insert(domains)
      .values({ accountId, name: `results-${run}.example.com`, status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId,
        domainId: domain.id,
        fromEmail: `news@${domain.name}`,
        fromName: "Example News",
      })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    const [broadcast] = await db
      .insert(broadcasts)
      .values({
        accountId,
        name: "December news",
        senderId: sender.id,
        subject: "News",
        bodyText: "Hello.",
        status: "sending",
      })
      .returning();
    if (!broadcast) throw new Error("Setup failed.");
    broadcastId = broadcast.id;
    const statuses = ["queued", "sent", "delivered", "delivered", "failed"] as const;
    for (const [index, status] of statuses.entries()) {
      const [contact] = await db
        .insert(contacts)
        .values({ accountId, email: `res${index}-${run}@example.org` })
        .returning();
      if (!contact) throw new Error("Setup failed.");
      await db.insert(messages).values({
        accountId,
        domainId: domain.id,
        contactId: contact.id,
        stream: "marketing",
        fromAddress: sender.fromEmail,
        subject: "News",
        broadcastId,
        status,
        ...(status === "failed" ? { failureCode: "recipient_suppressed" } : {}),
      });
    }
    readKey = await makeKey(accountId, ["broadcasts:read"]);
    writeKey = await makeKey(accountId, ["broadcasts:write"]);
    otherReadKey = await makeKey(otherAccountId, ["broadcasts:read"]);
  });

  afterAll(async () => {
    await db.delete(emailEvents).where(inArray(emailEvents.accountId, accountIds));
    await db.delete(messages).where(inArray(messages.accountId, accountIds));
    await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
    await db.delete(domains).where(inArray(domains.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("answers the counts and the reasons for the key's own broadcast", async () => {
    const answer = await get(`/v1/broadcasts/${broadcastId}/results`, readKey);
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({
      id: broadcastId,
      status: "sending",
      recipients: 5,
      counts: { queued: 1, sent: 1, delivered: 2, bounced: 0, complained: 0, failed: 1 },
      failures: [{ code: "recipient_suppressed", count: 1 }],
      // The new field is added on purpose (D-142). There are no tracking events in this test.
      engagement: { opened: 0, clicked: 0, likelyMachineOpened: 0, likelyMachineClicked: 0 },
    });
  });

  it("counts the opens and clicks of the broadcast by email, and keeps programs apart (D-142)", async () => {
    const rows = await db.select().from(messages).where(eq(messages.broadcastId, broadcastId));
    const [first, second] = rows;
    if (!first || !second) throw new Error("Setup failed.");
    const at = new Date("2026-12-30T10:00:00.000Z");
    const event = (
      messageId: string,
      type: "opened" | "clicked",
      likelyMachine: boolean,
      n: number,
    ) => ({
      accountId,
      messageId,
      type,
      sourceEventId: `eng-${run}-${n}`,
      occurredAt: at,
      likelyMachine,
    });
    await db
      .insert(emailEvents)
      .values([
        event(first.id, "opened", false, 1),
        event(first.id, "opened", false, 2),
        event(first.id, "clicked", false, 3),
        event(second.id, "opened", true, 4),
        event(second.id, "clicked", true, 5),
      ]);
    try {
      const answer = await get(`/v1/broadcasts/${broadcastId}/results`, readKey);
      expect(answer.status).toBe(200);
      expect((answer.body as { engagement: unknown }).engagement).toEqual({
        opened: 1,
        clicked: 1,
        likelyMachineOpened: 1,
        likelyMachineClicked: 1,
      });
    } finally {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, accountId));
    }
  });

  it("answers 404 to another account's key, the same as for an unknown broadcast", async () => {
    const theirs = await get(`/v1/broadcasts/${broadcastId}/results`, otherReadKey);
    const unknown = await get(`/v1/broadcasts/bct_${"z".repeat(24)}/results`, otherReadKey);
    expect(theirs.status).toBe(404);
    expect(theirs.body).toEqual(unknown.body);
  });

  it("answers 403 to a key that cannot read broadcasts, and 401 to a wrong key", async () => {
    expect((await get(`/v1/broadcasts/${broadcastId}/results`, writeKey)).status).toBe(403);
    expect((await get(`/v1/broadcasts/${broadcastId}/results`, "sk_wrong")).status).toBe(401);
  });

  it("writes no activity log entry", async () => {
    const before = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, accountId));
    await get(`/v1/broadcasts/${broadcastId}/results`, readKey);
    const after = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, accountId));
    expect(after.length).toBe(before.length);
  });
});

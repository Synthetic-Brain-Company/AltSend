import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  contacts,
  createDb,
  inArray,
  listMembers,
  lists,
  suppressions,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The listId and blocked filters of GET /v1/contacts in the real Cloudflare runtime: the Worker,
// Hono, core and a real Postgres through a Hyperdrive binding (D-112). Needs a migrated Postgres: set DATABASE_URL.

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

type Page = { data: { id: string; email: string }[]; nextCursor: string | null };

describe("the contact filters in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let listId = "";
  let otherListId = "";
  const ids: Record<string, string> = {};
  let readKey = "";
  let otherKey = "";
  let noScopeKey = "";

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
  const idsOf = (page: unknown) => (page as Page).data.map((c) => c.id).sort();

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Filter Door A" }, { name: "Example Filter Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    const accountId = accountIds[0] ?? "";
    const otherAccountId = accountIds[1] ?? "";
    const [list] = await db.insert(lists).values({ accountId, name: "Example list" }).returning();
    const [otherList] = await db
      .insert(lists)
      .values({ accountId: otherAccountId, name: "Example list" })
      .returning();
    if (!list || !otherList) throw new Error("Setup failed.");
    listId = list.id;
    otherListId = otherList.id;
    const made = await db
      .insert(contacts)
      .values(
        ["onList", "blockedOnList", "blockedOff", "plain"].map((name) => ({
          accountId,
          email: `${name.toLowerCase()}-${run}@example.org`,
        })),
      )
      .returning();
    const byName = (name: string) => made.find((c) => c.email.startsWith(name.toLowerCase()));
    for (const name of ["onList", "blockedOnList", "blockedOff", "plain"]) {
      ids[name] = byName(name)?.id ?? "";
    }
    const [theirs] = await db
      .insert(contacts)
      .values({ accountId: otherAccountId, email: `theirs-${run}@example.org` })
      .returning();
    await db.insert(listMembers).values([
      { accountId, listId, contactId: ids.onList ?? "" },
      { accountId, listId, contactId: ids.blockedOnList ?? "" },
      { accountId: otherAccountId, listId: otherListId, contactId: theirs?.id ?? "" },
    ]);
    await db.insert(suppressions).values(
      ["blockedOnList", "blockedOff"].map((name) => ({
        accountId,
        email: `${name.toLowerCase()}-${run}@example.org`,
        reason: "manual" as const,
        scope: "all" as const,
      })),
    );
    readKey = await makeKey(accountId, ["contacts:read"]);
    noScopeKey = await makeKey(accountId, ["emails:read"]);
    otherKey = await makeKey(otherAccountId, ["contacts:read"]);
  });

  afterAll(async () => {
    await db.delete(listMembers).where(inArray(listMembers.accountId, accountIds));
    await db.delete(lists).where(inArray(lists.accountId, accountIds));
    await db.delete(suppressions).where(inArray(suppressions.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("lists only the contacts on the list", async () => {
    const answer = await get(`/v1/contacts?listId=${listId}`, readKey);
    expect(answer.status).toBe(200);
    expect(idsOf(answer.body)).toEqual([ids.onList, ids.blockedOnList].sort());
  });

  it("lists only the blocked contacts, and only the ones that are not", async () => {
    const blocked = await get("/v1/contacts?blocked=true", readKey);
    expect(idsOf(blocked.body)).toEqual([ids.blockedOnList, ids.blockedOff].sort());
    const fine = await get("/v1/contacts?blocked=false", readKey);
    expect(idsOf(fine.body)).toEqual([ids.onList, ids.plain].sort());
  });

  it("works with both filters together", async () => {
    const answer = await get(`/v1/contacts?listId=${listId}&blocked=false`, readKey);
    expect(idsOf(answer.body)).toEqual([ids.onList]);
  });

  it("gives another account nothing for this list, the same as for an unknown list", async () => {
    const theirs = await get(`/v1/contacts?listId=${listId}`, otherKey);
    const unknown = await get(`/v1/contacts?listId=lst_${"z".repeat(24)}`, otherKey);
    expect(theirs.status).toBe(200);
    expect(theirs.body).toEqual(unknown.body);
    expect((theirs.body as Page).data).toEqual([]);
    const mine = await get(`/v1/contacts?listId=${otherListId}`, readKey);
    expect((mine.body as Page).data).toEqual([]);
  });

  it("refuses a bad query, a key without the scope, and a wrong key", async () => {
    expect((await get("/v1/contacts?listId=nonsense", readKey)).status).toBe(400);
    expect((await get("/v1/contacts?blocked=maybe", readKey)).status).toBe(400);
    expect((await get(`/v1/contacts?listId=${listId}`, noScopeKey)).status).toBe(403);
    expect((await get(`/v1/contacts?listId=${listId}`, "sk_wrong")).status).toBe(401);
  });
});

import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  consents,
  contacts,
  createDb,
  eq,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The time range of GET /v1/contacts/{id}/consents in the real Cloudflare runtime: the Worker, Hono, core and a
// real Postgres through a Hyperdrive binding (D-094). Needs a migrated Postgres: set DATABASE_URL
// (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The consent list must not queue.");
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

describe("GET /v1/contacts/{id}/consents by source in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let counter = 0;
  let ids: string[] = [];
  let otherAccountId = "";
  let readerA = { id: "", secret: "" };
  let contactA = "";
  // The tag keeps these addresses apart from the ones other test files make in the same database.
  const tag = Math.random().toString(36).slice(2, 10);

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

  async function addContact(accountId: string) {
    const [row] = await db
      .insert(contacts)
      .values({ accountId, email: `csource-${tag}-${++counter}@example.com` })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row.id;
  }

  async function addEntry(
    accountId: string,
    contactId: string,
    at: string,
    source: "api" | "form" | "import" | "dashboard",
  ) {
    const [row] = await db
      .insert(consents)
      .values({ accountId, contactId, source, note: null, createdAt: new Date(at) })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row.id;
  }

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([
        { name: "Example Consents Source Door A" },
        { name: "Example Consents Source Door B" },
      ])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    readerA = await makeKey(a, ["contacts:read"]);
    contactA = await addContact(a);
    const contactB = await addContact(b);
    // Three records of one contact of account A, one a day: form, api, form. The list is newest
    // first.
    const d20 = await addEntry(a, contactA, "2026-12-20T09:00:00.000000Z", "form");
    const d21 = await addEntry(a, contactA, "2026-12-21T09:00:00.000000Z", "api");
    const d22 = await addEntry(a, contactA, "2026-12-22T09:00:00.000000Z", "form");
    ids = [d22, d21, d20];
    otherAccountId = await addEntry(b, contactB, "2026-12-21T09:30:00.000000Z", "form");
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(consents).where(eq(consents.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  const read = async (query: string) =>
    (
      JSON.parse(
        (await get(`/v1/contacts/${contactA}/consents?${query}`, readerA.secret)).text,
      ) as {
        data: { id: string }[];
      }
    ).data.map((row) => row.id);

  it("gives only the records with the source that was asked for, newest first", async () => {
    expect(await read("source=form")).toEqual([ids[0], ids[2]]);
    expect(await read("source=api")).toEqual([ids[1]]);
    expect(await read("source=import")).toEqual([]);
  });

  it("gives all the records of the contact when no source is sent", async () => {
    expect(await read("")).toEqual(ids);
  });

  it("pages through the records of one source with the cursor", async () => {
    const path = `/v1/contacts/${contactA}/consents`;
    const first = JSON.parse((await get(`${path}?limit=1&source=form`, readerA.secret)).text) as {
      data: { id: string }[];
      nextCursor: string | null;
    };
    expect(first.data.map((row) => row.id)).toEqual([ids[0]]);
    expect(first.nextCursor).not.toBeNull();
    const second = JSON.parse(
      (await get(`${path}?limit=1&source=form&cursor=${first.nextCursor}`, readerA.secret)).text,
    ) as { data: { id: string }[]; nextCursor: string | null };
    expect(second.data.map((row) => row.id)).toEqual([ids[2]]);
    expect(second.nextCursor).toBeNull();
  });

  it("works with a time range", async () => {
    expect(await read("source=form&until=2026-12-21T00:00:00Z")).toEqual([ids[2]]);
  });

  it("never gives a record of another account", async () => {
    expect(await read("source=form")).not.toContain(otherAccountId);
  });

  it.each(["?source=nonsense", "?source=Form", "?source=", "?source=form&source=api"])(
    "answers 400 invalid_request for %s",
    async (query) => {
      const answer = await get(`/v1/contacts/${contactA}/consents${query}`, readerA.secret);
      expect(answer.status).toBe(400);
      expect(answer.text).toContain("invalid_request");
    },
  );
});

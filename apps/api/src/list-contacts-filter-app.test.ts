import type { AuthenticateResult, KeyCaller, ListContactsInput } from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The `listId` and `blocked` queries of GET /v1/contacts, with every other dependency left out: a
// call to one of them fails the test (D-112).
const SECRET = `sk_${"A".repeat(43)}`;
const LST = `lst_${"a".repeat(24)}`;
const READER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["contacts:read"],
};

function makeApp(caller: KeyCaller = READER) {
  const seen: { caller: KeyCaller; input: ListContactsInput }[] = [];
  const deps = {
    maxRequestBytes: 400,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    listContacts: async (c: KeyCaller, input: ListContactsInput) => {
      seen.push({ caller: c, input });
      return { ok: true, contacts: [], nextCursor: null };
    },
  } as unknown as AppDeps;
  const app = createApp(deps);
  const call = (query: string) =>
    app.request(`/v1/contacts${query}`, {
      method: "GET",
      headers: { authorization: `Bearer ${SECRET}` },
    });
  return { seen, call };
}

describe("GET /v1/contacts with listId", () => {
  it("passes the list ID to core", async () => {
    const { seen, call } = makeApp();
    const response = await call(`?listId=${LST}`);
    expect(response.status).toBe(200);
    expect(seen).toEqual([{ caller: READER, input: { listId: LST } }]);
  });

  it("works with the other filters", async () => {
    const { seen, call } = makeApp();
    const response = await call(
      `?limit=5&cursor=abc_-123&subscriptionStatus=subscribed&listId=${LST}&since=2026-12-20T00:00:00Z`,
    );
    expect(response.status).toBe(200);
    expect(seen[0]?.input).toEqual({
      limit: 5,
      cursor: "abc_-123",
      subscriptionStatus: "subscribed",
      listId: LST,
      since: new Date("2026-12-20T00:00:00Z"),
    });
  });

  it("sends no list ID when none was asked for", async () => {
    const { seen, call } = makeApp();
    await call("");
    expect(seen).toHaveLength(1);
    expect(seen[0]?.input).not.toHaveProperty("listId");
  });

  it.each([
    ["an ID of another kind", "?listId=ctc_abcdefghijklmnopqrstuvwx"],
    ["an ID that is too short", "?listId=lst_abc"],
    ["an ID that is too long", `?listId=${LST}y`],
    ["an ID with a bad character", "?listId=lst_abcdefghijklmnopqrstuv-x"],
    ["an empty ID", "?listId="],
    ["the ID twice", `?listId=${LST}&listId=${LST}`],
  ])("refuses %s and does not call core", async (_name, query) => {
    const { seen, call } = makeApp();
    const response = await call(query);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "invalid_request", field: "listId" },
    });
    expect(seen).toEqual([]);
  });
});

describe("GET /v1/contacts with blocked", () => {
  it.each([
    ["true", true],
    ["false", false],
  ])("passes blocked=%s to core as a real boolean", async (text, value) => {
    const { seen, call } = makeApp();
    const response = await call(`?blocked=${text}`);
    expect(response.status).toBe(200);
    expect(seen[0]?.input).toEqual({ blocked: value });
  });

  it("sends no blocked value when none was asked for", async () => {
    const { seen, call } = makeApp();
    await call("");
    expect(seen[0]?.input).not.toHaveProperty("blocked");
  });

  it.each(["", "yes", "1", "TRUE", "True", "null"])("refuses blocked=%j", async (value) => {
    const { seen, call } = makeApp();
    const response = await call(`?blocked=${value}`);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "invalid_request", field: "blocked" },
    });
    expect(seen).toEqual([]);
  });

  it("refuses blocked twice", async () => {
    const { seen, call } = makeApp();
    expect((await call("?blocked=true&blocked=false")).status).toBe(400);
    expect(seen).toEqual([]);
  });

  it("works with the list filter", async () => {
    const { seen, call } = makeApp();
    await call(`?listId=${LST}&blocked=false`);
    expect(seen[0]?.input).toEqual({ listId: LST, blocked: false });
  });
});

describe("the two filters and the scope", () => {
  it("refuses a key without contacts:read before it looks at the query", async () => {
    const { seen, call } = makeApp({ ...READER, scopes: ["emails:read"] });
    const response = await call("?listId=nonsense&blocked=maybe");
    expect(response.status).toBe(403);
    expect(seen).toEqual([]);
  });
});

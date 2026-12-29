import type { AuthenticateResult, KeyCaller } from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The `broadcastId` query of GET /v1/emails, GET /v1/events and GET /v1/stats, with every other
// dependency left out: a call to one of them fails the test (D-110).
const SECRET = `sk_${"A".repeat(43)}`;
const BCT = `bct_${"a".repeat(24)}`;
const READER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["emails:read"],
};
const OTHER: KeyCaller = { ...READER, scopes: ["broadcasts:read"] };
const STATS_TIME = "since=2026-12-01T00:00:00Z&until=2026-12-02T00:00:00Z";

type Seen = { list: unknown[]; events: unknown[]; stats: unknown[] };

function makeApp(caller: KeyCaller = READER) {
  const seen: Seen = { list: [], events: [], stats: [] };
  const deps = {
    maxRequestBytes: 400,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    list: async (_caller: KeyCaller, input: unknown) => {
      seen.list.push(input);
      return { ok: true, messages: [], nextCursor: null };
    },
    searchEvents: async (_caller: KeyCaller, input: unknown) => {
      seen.events.push(input);
      return { ok: true, events: [], nextCursor: null };
    },
    getStats: async (_caller: KeyCaller, input: unknown) => {
      seen.stats.push(input);
      return {
        ok: true,
        stats: {
          since: new Date("2026-12-01T00:00:00Z"),
          until: new Date("2026-12-02T00:00:00Z"),
          emails: { total: 0, byStatus: {} },
          events: { total: 0, byType: {} },
        },
      };
    },
  } as unknown as AppDeps;
  const app = createApp(deps);
  const call = (path: string) =>
    app.request(path, { method: "GET", headers: { authorization: `Bearer ${SECRET}` } });
  return { seen, call };
}

const ROUTES = [
  { name: "GET /v1/emails", path: "/v1/emails", extra: "", key: "list" as const },
  { name: "GET /v1/events", path: "/v1/events", extra: "", key: "events" as const },
  { name: "GET /v1/stats", path: "/v1/stats", extra: STATS_TIME, key: "stats" as const },
];

describe.each(ROUTES)("$name with broadcastId", ({ path, extra, key }) => {
  const url = (query: string) => `${path}?${[extra, query].filter(Boolean).join("&")}`;

  it("passes the broadcast ID to core", async () => {
    const { seen, call } = makeApp();
    const response = await call(url(`broadcastId=${BCT}`));
    expect(response.status).toBe(200);
    expect(seen[key]).toHaveLength(1);
    expect(seen[key][0]).toMatchObject({ broadcastId: BCT });
  });

  it("does not send a broadcast ID when none was asked for", async () => {
    const { seen, call } = makeApp();
    await call(url(""));
    expect(seen[key]).toHaveLength(1);
    expect(seen[key][0]).not.toHaveProperty("broadcastId");
  });

  it.each([
    ["an ID of another kind", "broadcastId=ctc_abcdefghijklmnopqrstuvwx"],
    ["an ID that is too short", "broadcastId=bct_abc"],
    ["an ID that is too long", `broadcastId=${BCT}y`],
    ["an ID with a bad character", "broadcastId=bct_abcdefghijklmnopqrstuv-x"],
    ["an empty ID", "broadcastId="],
    ["the ID twice", `broadcastId=${BCT}&broadcastId=${BCT}`],
  ])("refuses %s and does not call core", async (_name, query) => {
    const { seen, call } = makeApp();
    const response = await call(url(query));
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string; field: string } };
    expect(body.error).toMatchObject({ code: "invalid_request", field: "broadcastId" });
    expect(seen[key]).toEqual([]);
  });

  it("refuses a key without the emails:read scope before it looks at the query", async () => {
    const { seen, call } = makeApp(OTHER);
    const response = await call(url("broadcastId=nonsense"));
    expect(response.status).toBe(403);
    expect(seen[key]).toEqual([]);
  });
});

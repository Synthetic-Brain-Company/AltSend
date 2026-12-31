import type {
  AuthenticateResult,
  GetStatsInput,
  GetStatsResult,
  KeyCaller,
  StatsView,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The include option of GET /v1/stats (D-145). Every other dependency is left out: a route that
// calls one that is not listed here fails the test.
const SECRET = `sk_${"A".repeat(43)}`;
const READER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["emails:read"],
};
const WINDOW = "since=2026-12-10T00:00:00Z&until=2026-12-12T00:00:00Z";

const counts = {
  emails: {
    total: 0,
    byStatus: { queued: 0, sent: 0, delivered: 0, bounced: 0, complained: 0, failed: 0 },
  },
  events: {
    total: 0,
    byType: {
      delivered: 0,
      hard_bounce: 0,
      soft_bounce: 0,
      complaint: 0,
      reject: 0,
      delivery_delay: 0,
    },
  },
};
const engagement = { opened: 3, clicked: 2, likelyMachineOpened: 1, likelyMachineClicked: 0 };
const stats: StatsView = {
  since: new Date("2026-12-10T00:00:00.000Z"),
  until: new Date("2026-12-12T00:00:00.000Z"),
  ...counts,
  engagement,
  days: [{ day: "2026-12-10", ...counts, engagement }],
  byStream: {
    transactional: { ...counts, engagement },
    marketing: { ...counts, engagement },
  },
};

function makeApp(options: { caller?: KeyCaller; result?: GetStatsResult } = {}) {
  const reads: { caller: KeyCaller; input: GetStatsInput }[] = [];
  const deps = {
    maxRequestBytes: 2000,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: options.caller ?? READER }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    getStats: async (caller: KeyCaller, input: GetStatsInput): Promise<GetStatsResult> => {
      reads.push({ caller, input });
      return options.result ?? { ok: true, stats };
    },
  } as unknown as AppDeps;
  const app = createApp(deps);
  const get = (query: string, auth: string | null = `Bearer ${SECRET}`) =>
    app.request(`/v1/stats?${query}`, {
      method: "GET",
      ...(auth === null ? {} : { headers: { authorization: auth } }),
    });
  return { reads, get };
}

describe("GET /v1/stats with include=engagement", () => {
  it("passes include to core and gives back the numbers, in the whole answer, the days and the streams", async () => {
    const { reads, get } = makeApp();
    const response = await get(`${WINDOW}&include=engagement&interval=day&groupBy=stream`);
    expect(response.status).toBe(200);
    expect(reads[0]?.input).toMatchObject({ include: "engagement", interval: "day" });
    const body = (await response.json()) as {
      engagement: unknown;
      days: { engagement: unknown }[];
      byStream: Record<string, { engagement: unknown }>;
    };
    expect(body.engagement).toEqual(engagement);
    expect(body.days[0]?.engagement).toEqual(engagement);
    expect(body.byStream.marketing?.engagement).toEqual(engagement);
    expect(body.byStream.transactional?.engagement).toEqual(engagement);
  });

  it("passes no include when it is not asked for, so the answer keeps its old shape", async () => {
    const { reads, get } = makeApp({
      result: { ok: true, stats: { since: stats.since, until: stats.until, ...counts } },
    });
    const response = await get(WINDOW);
    expect(response.status).toBe(200);
    expect(reads[0]?.input).not.toHaveProperty("include");
    expect(await response.json()).not.toHaveProperty("engagement");
  });

  it("refuses a value that we do not know, and names the field", async () => {
    const { reads, get } = makeApp();
    for (const query of [
      "include=opens",
      "include=",
      "include=ENGAGEMENT",
      "include=engagement&include=engagement",
      "include=engagement,clicks",
    ]) {
      const response = await get(`${WINDOW}&${query}`);
      expect(response.status, query).toBe(400);
      expect(await response.json(), query).toMatchObject({
        error: { code: "invalid_request", field: "include" },
      });
    }
    expect(reads).toEqual([]);
  });

  it("checks the key and then the scope, before it reads the query", async () => {
    const { reads, get } = makeApp({ caller: { ...READER, scopes: ["contacts:read"] } });
    expect((await get(`${WINDOW}&include=engagement`, null)).status).toBe(401);
    expect((await get(`${WINDOW}&include=engagement`, "Bearer wrong")).status).toBe(401);
    const refused = await get(`${WINDOW}&include=opens`);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: { code: "missing_scope" } });
    expect(reads).toEqual([]);
  });

  it("gives the error of core as it is", async () => {
    const { get } = makeApp({
      result: {
        ok: false,
        error: { code: "invalid_window", message: "since must be before until.", field: "since" },
      },
    });
    const response = await get(`${WINDOW}&include=engagement`);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_window" } });
  });
});

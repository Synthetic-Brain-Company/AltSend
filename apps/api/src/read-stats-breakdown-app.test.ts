import type {
  AuthenticateResult,
  GetStatsInput,
  GetStatsResult,
  KeyCaller,
  StatsView,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The interval and groupBy options of GET /v1/stats (D-121). Every other dependency is left out: a
// route that calls one that is not listed here fails the test.
const SECRET = `sk_${"A".repeat(43)}`;
const READER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["emails:read"],
};
const WINDOW = "since=2026-12-10T00:00:00Z&until=2026-12-12T00:00:00Z";

const zeroStatus = { queued: 0, sent: 0, delivered: 0, bounced: 0, complained: 0, failed: 0 };
const zeroType = {
  delivered: 0,
  hard_bounce: 0,
  soft_bounce: 0,
  complaint: 0,
  reject: 0,
  delivery_delay: 0,
};
const counts = {
  emails: { total: 0, byStatus: zeroStatus },
  events: { total: 0, byType: zeroType },
};
const stats: StatsView = {
  since: new Date("2026-12-10T00:00:00.000Z"),
  until: new Date("2026-12-12T00:00:00.000Z"),
  ...counts,
  days: [
    { day: "2026-12-10", ...counts },
    { day: "2026-12-11", ...counts },
  ],
  byStream: { transactional: counts, marketing: counts },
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

describe("GET /v1/stats with interval and groupBy", () => {
  it("passes interval=day to core and gives back the days", async () => {
    const { reads, get } = makeApp();
    const response = await get(`${WINDOW}&interval=day`);
    expect(response.status).toBe(200);
    expect(reads).toHaveLength(1);
    expect(reads[0]?.input.interval).toBe("day");
    expect(reads[0]?.input).not.toHaveProperty("groupBy");
    const body = (await response.json()) as { days: { day: string }[] };
    expect(body.days.map((day) => day.day)).toEqual(["2026-12-10", "2026-12-11"]);
  });

  it("passes groupBy=stream to core and gives back byStream", async () => {
    const { reads, get } = makeApp();
    const response = await get(`${WINDOW}&groupBy=stream`);
    expect(response.status).toBe(200);
    expect(reads[0]?.input.groupBy).toBe("stream");
    expect(reads[0]?.input).not.toHaveProperty("interval");
    const body = (await response.json()) as { byStream: Record<string, unknown> };
    expect(Object.keys(body.byStream).sort()).toEqual(["marketing", "transactional"]);
  });

  it("passes both when both are asked, with the other filters", async () => {
    const { reads, get } = makeApp();
    const response = await get(`${WINDOW}&interval=day&groupBy=stream&stream=marketing`);
    expect(response.status).toBe(200);
    expect(reads[0]?.input).toMatchObject({
      interval: "day",
      groupBy: "stream",
      stream: "marketing",
    });
  });

  it("passes neither when none is asked, so the answer keeps its old shape", async () => {
    const { reads, get } = makeApp();
    await get(WINDOW);
    expect(reads[0]?.input).not.toHaveProperty("interval");
    expect(reads[0]?.input).not.toHaveProperty("groupBy");
  });

  it("refuses a value that we do not know, and names the field", async () => {
    const { reads, get } = makeApp();
    for (const [query, field] of [
      ["interval=hour", "interval"],
      ["interval=", "interval"],
      ["interval=DAY", "interval"],
      ["interval=day&interval=day", "interval"],
      ["groupBy=domain", "groupBy"],
      ["groupBy=", "groupBy"],
      ["groupby=stream", "groupby"],
    ] as const) {
      const response = await get(`${WINDOW}&${query}`);
      expect(response.status, query).toBe(400);
      expect(await response.json(), query).toMatchObject({
        error: { code: "invalid_request", field },
      });
    }
    expect(reads).toEqual([]);
  });

  it("checks the scope before the query, and the key before the scope", async () => {
    const noScope = makeApp({ caller: { ...READER, scopes: ["emails:send"] } });
    for (const query of [`${WINDOW}&interval=day`, "interval=bad", ""]) {
      const response = await noScope.get(query);
      expect(response.status, query).toBe(403);
    }
    expect(noScope.reads).toEqual([]);
    const noKey = makeApp();
    expect((await noKey.get(`${WINDOW}&interval=day`, null)).status).toBe(401);
    expect((await noKey.get(`${WINDOW}&interval=day`, "Bearer wrong")).status).toBe(401);
    expect(noKey.reads).toEqual([]);
  });

  it("gives the error of core as it is", async () => {
    const { get } = makeApp({
      result: {
        ok: false,
        error: {
          code: "invalid_window",
          message: "The time can be at most 92 days.",
          field: "since",
        },
      },
    });
    const response = await get(`${WINDOW}&interval=day`);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_window" } });
  });

  it("gives the caller of the key to core", async () => {
    const { reads, get } = makeApp();
    await get(`${WINDOW}&interval=day`);
    expect(reads[0]?.caller).toBe(READER);
  });
});

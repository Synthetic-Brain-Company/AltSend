import type { AuthenticateResult, GetUsageResult, KeyCaller, UsageView } from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The usage route, with every other dependency left out: a call to one of them fails the test
// (D-104).
const SECRET = `sk_${"A".repeat(43)}`;
const READER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["usage:read"],
};
const OTHER: KeyCaller = { ...READER, scopes: ["emails:read", "contacts:read", "lists:read"] };

const usage: UsageView = {
  month: "2026-12",
  since: new Date("2026-12-01T00:00:00.000Z"),
  until: new Date("2027-01-01T00:00:00.000Z"),
  activeContacts: { total: 3, byStream: { transactional: 2, marketing: 2 } },
  emails: { total: 5, byStream: { transactional: 3, marketing: 2 } },
  limit: 10,
  remaining: 7,
  overLimit: false,
};
const usageJson = {
  ...usage,
  since: "2026-12-01T00:00:00.000Z",
  until: "2027-01-01T00:00:00.000Z",
};

function makeApp(
  options: { caller?: KeyCaller; getUsage?: AppDeps["getUsage"]; now?: () => Date } = {},
) {
  const seen = { months: [] as string[], callers: [] as KeyCaller[] };
  const deps = {
    maxRequestBytes: 400,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: options.caller ?? READER }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    getUsage:
      options.getUsage ??
      (async (who, input): Promise<GetUsageResult> => {
        seen.callers.push(who);
        seen.months.push(input.month);
        return { ok: true, usage };
      }),
    ...(options.now === undefined ? {} : { now: options.now }),
  } as unknown as AppDeps;
  const app = createApp(deps);
  const call = (path: string, init: { method?: string; auth?: string | null } = {}) =>
    app.request(path, {
      method: init.method ?? "GET",
      headers: init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` },
    });
  return { seen, call };
}

describe("GET /v1/usage", () => {
  it("answers 200 with the numbers, and gives core the month and the caller", async () => {
    const { seen, call } = makeApp();
    const response = await call("/v1/usage?month=2026-12");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(usageJson);
    expect(seen.months).toEqual(["2026-12"]);
    expect(seen.callers).toEqual([READER]);
  });

  it("uses the month that is running now, in UTC, when no month is sent", async () => {
    const { seen, call } = makeApp({ now: () => new Date("2026-12-31T23:59:59.999Z") });
    await call("/v1/usage");
    const next = makeApp({ now: () => new Date("2027-01-01T00:00:00.000Z") });
    await next.call("/v1/usage");
    expect(seen.months).toEqual(["2026-12"]);
    expect(next.seen.months).toEqual(["2027-01"]);
  });

  it("uses the real clock when none is set", async () => {
    const { seen, call } = makeApp();
    await call("/v1/usage");
    expect(seen.months).toEqual([new Date().toISOString().slice(0, 7)]);
  });

  it("answers 403 without usage:read, before it reads the query", async () => {
    const { seen, call } = makeApp({ caller: OTHER });
    const response = await call("/v1/usage?month=nope&x=1");
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: {
        code: "missing_scope",
        message: "This API key cannot read usage. Use a key with the usage:read scope.",
      },
    });
    expect(seen.months).toEqual([]);
  });

  it("answers 401 without a key and with a wrong key", async () => {
    const { seen, call } = makeApp();
    expect((await call("/v1/usage", { auth: null })).status).toBe(401);
    expect((await call("/v1/usage", { auth: "Bearer x" })).status).toBe(401);
    expect(seen.months).toEqual([]);
  });

  it.each([
    "?x=1",
    "?month=2026-12&month=2026-11",
    "?limit=5",
    "?month=2026-12&since=2026-12-01T00:00:00Z",
  ])("answers 400 invalid_request for the query %s", async (query) => {
    const { seen, call } = makeApp();
    const response = await call(`/v1/usage${query}`);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
    expect(seen.months).toEqual([]);
  });

  it.each([
    ["invalid_month", 400, "month"],
    ["server_misconfigured", 500, undefined],
    ["key_paused", 403, undefined],
  ] as const)("passes the core error %s on as status %s", async (code, status, field) => {
    const error =
      field === undefined ? { code, message: "Example." } : { code, message: "Example.", field };
    const { call } = makeApp({ getUsage: async () => ({ ok: false, error }) });
    const response = await call("/v1/usage?month=2026-13");
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error });
  });

  it("answers 405 with Allow for other methods", async () => {
    const { call } = makeApp();
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const response = await call("/v1/usage", { method });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET");
    }
  });
});

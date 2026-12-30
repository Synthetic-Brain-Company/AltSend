import type {
  AccountRead,
  AuthenticateResult,
  GetAccountResult,
  GetLimitsResult,
  GetSendingResult,
  KeyCaller,
  LimitsRead,
  SendingRead,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The three account routes, with every other dependency left out: a call to one of them fails
// the test (D-128).
const SECRET = `sk_${"A".repeat(43)}`;
const READER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["account:read"],
};
const OTHER: KeyCaller = { ...READER, scopes: ["usage:read", "emails:read", "contacts:read"] };

const account: AccountRead = {
  id: "acc_example",
  name: "Example Studio",
  createdAt: new Date("2026-12-01T08:00:00.000Z"),
};
const limits: LimitsRead = {
  activeContacts: { limit: 1000 },
  key: {
    approvalMode: "pending_approval",
    dailyWriteLimit: 50,
    usedToday: 3,
    remainingToday: 47,
    expiresAt: new Date("2027-01-01T00:00:00.000Z"),
  },
};
const sending: SendingRead = {
  domains: { verified: 1, pending: 0, failed: 0 },
  streams: [
    { stream: "transactional", status: "running", pause: null },
    {
      stream: "marketing",
      status: "paused",
      pause: {
        id: "pau_example",
        reason: "bounce_rate",
        pausedAt: new Date("2026-12-20T10:00:00.000Z"),
      },
    },
  ],
};

function makeApp(options: { caller?: KeyCaller; fault?: boolean } = {}) {
  const seen = { calls: [] as string[], callers: [] as KeyCaller[] };
  const deps = {
    maxRequestBytes: 400,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: options.caller ?? READER }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    getAccount: async (who: KeyCaller): Promise<GetAccountResult> => {
      seen.calls.push("account");
      seen.callers.push(who);
      if (options.fault)
        return { ok: false, error: { code: "server_misconfigured", message: "Bad." } };
      return { ok: true, account };
    },
    getLimits: async (who: KeyCaller): Promise<GetLimitsResult> => {
      seen.calls.push("limits");
      seen.callers.push(who);
      if (options.fault) {
        return {
          ok: false,
          error: {
            code: "server_misconfigured",
            message: "The setting ACTIVE_CONTACTS_LIMIT must be a whole number.",
          },
        };
      }
      return { ok: true, limits };
    },
    getSending: async (who: KeyCaller): Promise<GetSendingResult> => {
      seen.calls.push("sending");
      seen.callers.push(who);
      return { ok: true, sending };
    },
  } as unknown as AppDeps;
  const app = createApp(deps);
  const call = (path: string, init: { method?: string; auth?: string | null } = {}) =>
    app.request(path, {
      method: init.method ?? "GET",
      headers: init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` },
    });
  return { seen, call };
}

const ROUTES: [string, string, unknown][] = [
  [
    "/v1/account",
    "account",
    { id: "acc_example", name: "Example Studio", createdAt: "2026-12-01T08:00:00.000Z" },
  ],
  [
    "/v1/account/limits",
    "limits",
    {
      activeContacts: { limit: 1000 },
      key: {
        approvalMode: "pending_approval",
        dailyWriteLimit: 50,
        usedToday: 3,
        remainingToday: 47,
        expiresAt: "2027-01-01T00:00:00.000Z",
      },
    },
  ],
  [
    "/v1/account/sending",
    "sending",
    {
      domains: { verified: 1, pending: 0, failed: 0 },
      streams: [
        { stream: "transactional", status: "running", pause: null },
        {
          stream: "marketing",
          status: "paused",
          pause: { id: "pau_example", reason: "bounce_rate", pausedAt: "2026-12-20T10:00:00.000Z" },
        },
      ],
    },
  ],
];

describe.each(ROUTES)("GET %s", (path, name, expected) => {
  it("answers 200 with the answer of core, and gives core the caller", async () => {
    const { seen, call } = makeApp();
    const response = await call(path);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(expected);
    expect(seen.calls).toEqual([name]);
    expect(seen.callers).toEqual([READER]);
  });

  it("answers 403 without account:read, before it reads the query", async () => {
    const { seen, call } = makeApp({ caller: OTHER });
    const response = await call(`${path}?x=1`);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: {
        code: "missing_scope",
        message: "This API key cannot read the account. Use a key with the account:read scope.",
      },
    });
    expect(seen.calls).toEqual([]);
  });

  it("answers 401 without a key and with a wrong key", async () => {
    const { seen, call } = makeApp();
    expect((await call(path, { auth: null })).status).toBe(401);
    expect((await call(path, { auth: "Bearer x" })).status).toBe(401);
    expect(seen.calls).toEqual([]);
  });

  it.each(["?x=1", "?month=2026-12", "?limit=5", "?a=1&a=2"])(
    "answers 400 invalid_request for the query %s",
    async (query) => {
      const { seen, call } = makeApp();
      const response = await call(`${path}${query}`);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
      expect(seen.calls).toEqual([]);
    },
  );

  it.each(["POST", "PUT", "PATCH", "DELETE"])("answers 405 for %s", async (method) => {
    const { seen, call } = makeApp();
    const response = await call(path, { method });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
    expect(seen.calls).toEqual([]);
  });
});

describe("the faults of the routes", () => {
  it("answers 500 server_misconfigured for a bad setting, and shows the message of core", async () => {
    const { call } = makeApp({ fault: true });
    const response = await call("/v1/account/limits");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: {
        code: "server_misconfigured",
        message: "The setting ACTIVE_CONTACTS_LIMIT must be a whole number.",
      },
    });
  });
});

import type {
  DecideApprovalResult,
  LiftPauseByIdResult,
  PersonCaller,
  PersonRole,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp, type PersonAuthResult } from "./app.js";

// The routes for a person that decide an approval and lift a pause (D-140). Every other dependency
// is left out, so a route that calls one fails the test. The role rules are in core and are tested
// there. Here the tests check what the routes do with the person, the ID, the body and the answer.
const APPROVAL_ID = `apr_${"a".repeat(24)}`;
const PAUSE_ID = `pau_${"b".repeat(24)}`;
const PERSON: PersonCaller = {
  kind: "person",
  accountId: "acc_example",
  userId: "usr_example",
  role: "admin" as PersonRole,
};
const USER = { id: "usr_example", name: "Asha Example", email: "asha@example.org" };
const NOT_SIGNED_IN: PersonAuthResult = {
  ok: false,
  error: { code: "not_signed_in", message: "Sign in to do this." },
};
const PAUSE = {
  id: PAUSE_ID,
  stream: "marketing" as const,
  reason: "bounce_rate" as const,
  pausedAt: new Date("2026-12-01T08:00:00.000Z"),
  liftedAt: new Date("2026-12-02T09:30:00.000Z"),
};

type Decide = { caller: PersonCaller; input: { approvalId: string; note?: string | undefined } };

function makeApp(
  options: {
    who?: PersonAuthResult;
    decided?: DecideApprovalResult;
    lifted?: LiftPauseByIdResult;
    maxRequestBytes?: number;
  } = {},
) {
  const approve: Decide[] = [];
  const reject: Decide[] = [];
  const lift: Array<{ caller: PersonCaller; input: { pauseId: string } }> = [];
  const requests: Request[] = [];
  const deps = {
    maxRequestBytes: options.maxRequestBytes ?? 2000,
    authenticate: async () => {
      throw new Error("A person route must not look for a key.");
    },
    authenticatePerson: async (request: Request): Promise<PersonAuthResult> => {
      requests.push(request);
      return options.who ?? { ok: true, person: PERSON, user: USER };
    },
    approveApproval: async (caller: PersonCaller, input: Decide["input"]) => {
      approve.push({ caller, input });
      return options.decided ?? { ok: true, status: "approved", changed: true };
    },
    rejectApproval: async (caller: PersonCaller, input: Decide["input"]) => {
      reject.push({ caller, input });
      return options.decided ?? { ok: true, status: "rejected", changed: true };
    },
    liftPause: async (caller: PersonCaller, input: { pauseId: string }) => {
      lift.push({ caller, input });
      return options.lifted ?? { ok: true, pause: PAUSE, changed: true };
    },
  } as unknown as AppDeps;
  const app = createApp(deps);
  const post = (path: string, body?: string, headers: Record<string, string> = {}) =>
    app.request(path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://app.example.test",
        ...headers,
      },
      ...(body === undefined ? {} : { body }),
    });
  return { approve, reject, lift, requests, app, post };
}

const errorOf = async (response: Response) =>
  ((await response.json()) as { error: { code: string; field?: string } }).error;

describe.each([
  ["approve", "approved"],
  ["reject", "rejected"],
] as const)("POST /v1/approvals/{id}/%s", (action, status) => {
  const path = `/v1/approvals/${APPROVAL_ID}/${action}`;
  const pick = (m: ReturnType<typeof makeApp>) => (action === "approve" ? m.approve : m.reject);

  it("answers 200 and gives core the person, the ID and the note", async () => {
    const m = makeApp({ decided: { ok: true, status, changed: true } });
    const res = await m.post(path, JSON.stringify({ note: "Checked the list." }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: APPROVAL_ID, status, changed: true });
    expect(pick(m)).toEqual([
      { caller: PERSON, input: { approvalId: APPROVAL_ID, note: "Checked the list." } },
    ]);
    expect((action === "approve" ? m.reject : m.approve).length).toBe(0);
  });

  it("takes an empty object and sends no note", async () => {
    const m = makeApp({ decided: { ok: true, status, changed: false } });
    const res = await m.post(path, "{}");
    expect(await res.json()).toEqual({ id: APPROVAL_ID, status, changed: false });
    expect(pick(m)[0]?.input).toEqual({ approvalId: APPROVAL_ID });
  });

  it("gives the whole request to the person check, so it sees the cookie and the origin", async () => {
    const m = makeApp();
    await m.post(path, "{}", { cookie: "a=b" });
    expect(m.requests[0]?.headers.get("cookie")).toBe("a=b");
    expect(m.requests[0]?.headers.get("origin")).toBe("https://app.example.test");
    expect(m.requests[0]?.method).toBe("POST");
  });

  it("asks who is calling first, and reads nothing when nobody is signed in", async () => {
    for (const who of [
      NOT_SIGNED_IN,
      { ok: false, error: { code: "invalid_origin", message: "From the dashboard only." } },
    ] as PersonAuthResult[]) {
      const m = makeApp({ who });
      const res = await m.post(path, "not json");
      expect(res.status).toBe(who.ok ? 200 : who.error.code === "invalid_origin" ? 403 : 401);
      expect(pick(m)).toHaveLength(0);
    }
  });

  it("answers 404 approval_not_found for an ID that cannot be ours, before it reads the body", async () => {
    const m = makeApp();
    for (const id of [
      "nonsense",
      `apr_${"a".repeat(23)}`,
      `apr_${"a".repeat(25)}`,
      `pau_${"a".repeat(24)}`,
    ]) {
      const res = await m.post(`/v1/approvals/${id}/${action}`, "not json");
      expect(res.status, id).toBe(404);
      expect(await errorOf(res)).toMatchObject({ code: "approval_not_found", field: "id" });
    }
    expect(pick(m)).toHaveLength(0);
  });

  it("refuses a body that is not JSON, is not an object, or has a field we do not know", async () => {
    const m = makeApp();
    for (const body of ["not json", "[]", "null", '"text"', '{"other":1}', '{"note":5}', ""]) {
      const res = await m.post(path, body);
      expect(res.status, body).toBe(400);
      expect((await errorOf(res)).code).toBe("invalid_request");
    }
    expect(pick(m)).toHaveLength(0);
  });

  it("answers 413 when the body is too big", async () => {
    const m = makeApp({ maxRequestBytes: 50 });
    const res = await m.post(path, JSON.stringify({ note: "x".repeat(100) }));
    expect(res.status).toBe(413);
    expect((await errorOf(res)).code).toBe("request_too_large");
  });

  it("passes on the errors of core: role, note, already decided, not found", async () => {
    const cases: Array<[string, number]> = [
      ["missing_role", 403],
      ["invalid_note", 400],
      ["approval_already_decided", 409],
      ["approval_not_found", 404],
    ];
    for (const [code, statusCode] of cases) {
      const m = makeApp({
        decided: { ok: false, error: { code, message: "Words of core." } } as DecideApprovalResult,
      });
      const res = await m.post(path, "{}");
      expect(res.status, code).toBe(statusCode);
      expect((await errorOf(res)).code).toBe(code);
    }
  });

  it("answers 405 with Allow: POST for other methods, and 401 never reaches them", async () => {
    const m = makeApp();
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      const res = await m.app.request(path, { method });
      expect(res.status, method).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
  });

  it("never takes an API key", async () => {
    const m = makeApp({ who: NOT_SIGNED_IN });
    const res = await m.post(path, "{}", { authorization: `Bearer sk_${"A".repeat(43)}` });
    expect(res.status).toBe(401);
    expect(pick(m)).toHaveLength(0);
  });
});

describe("POST /v1/streams/pauses/{id}/lift", () => {
  const path = `/v1/streams/pauses/${PAUSE_ID}/lift`;

  it("answers 200 with the pause and whether it changed", async () => {
    const m = makeApp();
    const res = await m.post(path);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: PAUSE_ID,
      stream: "marketing",
      reason: "bounce_rate",
      pausedAt: "2026-12-01T08:00:00.000Z",
      liftedAt: "2026-12-02T09:30:00.000Z",
      changed: true,
    });
    expect(m.lift).toEqual([{ caller: PERSON, input: { pauseId: PAUSE_ID } }]);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("says changed: false when it was lifted before", async () => {
    const m = makeApp({ lifted: { ok: true, pause: PAUSE, changed: false } });
    const res = await m.post(path);
    expect(((await res.json()) as { changed: boolean }).changed).toBe(false);
  });

  it("asks who is calling first", async () => {
    for (const [who, code] of [
      [NOT_SIGNED_IN, 401],
      [{ ok: false, error: { code: "invalid_origin", message: "x" } }, 403],
    ] as Array<[PersonAuthResult, number]>) {
      const m = makeApp({ who });
      const res = await m.post(path);
      expect(res.status).toBe(code);
      expect(m.lift).toHaveLength(0);
    }
  });

  it("answers 404 pause_not_found for an ID that cannot be ours", async () => {
    const m = makeApp();
    for (const id of ["nonsense", `pau_${"b".repeat(23)}`, `apr_${"b".repeat(24)}`]) {
      const res = await m.post(`/v1/streams/pauses/${id}/lift`);
      expect(res.status, id).toBe(404);
      expect(await errorOf(res)).toMatchObject({ code: "pause_not_found", field: "id" });
    }
    expect(m.lift).toHaveLength(0);
  });

  it("passes on the errors of core", async () => {
    for (const [code, statusCode] of [
      ["missing_role", 403],
      ["pause_not_found", 404],
    ] as const) {
      const m = makeApp({
        lifted: { ok: false, error: { code, message: "Words of core." } } as LiftPauseByIdResult,
      });
      const res = await m.post(path);
      expect(res.status, code).toBe(statusCode);
      expect((await errorOf(res)).code).toBe(code);
    }
  });

  it("answers 405 with Allow: POST for other methods", async () => {
    const m = makeApp();
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      const res = await m.app.request(path, { method });
      expect(res.status, method).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
  });

  it("does not take the place of the read route: GET on a pause still reads it", async () => {
    const m = makeApp({ who: NOT_SIGNED_IN });
    const res = await m.app.request(`/v1/streams/pauses/${PAUSE_ID}`);
    expect(res.status).toBe(401);
    expect((await errorOf(res)).code).toBe("invalid_key");
  });
});

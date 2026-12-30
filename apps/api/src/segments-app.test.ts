import type {
  AuthenticateResult,
  ChangeSegmentResult,
  CountSegmentResult,
  CreateBroadcastDraftInput,
  CreateSegmentInput,
  CreateSegmentResult,
  GetSegmentResult,
  KeyCaller,
  ListContactsInput,
  ListSegmentsResult,
  SegmentRule,
  UpdateBroadcastDraftInput,
  UpdateSegmentInput,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The segment routes (D-126), the segmentId on broadcast drafts, and the segmentId filter on the
// contact list. Every other dependency is left out, so a route that calls one fails the test.
const SECRET = `sk_${"A".repeat(43)}`;
const SEGMENT_ID = `seg_${"a".repeat(24)}`;
const WRITER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_writer",
  scopes: ["segments:write", "broadcasts:write", "contacts:read"],
};
const READER: KeyCaller = { ...WRITER, scopes: ["segments:read"] };
const RULE: SegmentRule = {
  conditions: [{ type: "attribute", name: "plan", op: "equals", value: "pro" }],
};
const SEGMENT = {
  id: SEGMENT_ID,
  name: "Pro users",
  rule: RULE,
  createdAt: new Date("2026-12-22T09:00:00.000Z"),
  updatedAt: new Date("2026-12-22T09:00:00.000Z"),
};
const SEGMENT_JSON = {
  ...SEGMENT,
  createdAt: "2026-12-22T09:00:00.000Z",
  updatedAt: "2026-12-22T09:00:00.000Z",
};

function makeApp(options: { caller?: KeyCaller; maxRequestBytes?: number } = {}) {
  const creates: CreateSegmentInput[] = [];
  const updates: UpdateSegmentInput[] = [];
  const lists: { limit?: number; cursor?: string }[] = [];
  const gets: string[] = [];
  const counts: string[] = [];
  const drafts: CreateBroadcastDraftInput[] = [];
  const draftChanges: UpdateBroadcastDraftInput[] = [];
  const contactLists: ListContactsInput[] = [];
  const deps = {
    maxRequestBytes: options.maxRequestBytes ?? 5000,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: options.caller ?? WRITER }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    createSegment: async (
      _caller: KeyCaller,
      input: CreateSegmentInput,
    ): Promise<CreateSegmentResult> => {
      creates.push(input);
      return { ok: true, created: input.idempotencyKey !== "again", segment: SEGMENT };
    },
    listSegments: async (
      _caller: KeyCaller,
      input: { limit?: number; cursor?: string },
    ): Promise<ListSegmentsResult> => {
      lists.push(input);
      const { rule: _rule, ...summary } = SEGMENT;
      return { ok: true, segments: [summary], nextCursor: "next" };
    },
    getSegment: async (
      _caller: KeyCaller,
      input: { segmentId: string },
    ): Promise<GetSegmentResult> => {
      gets.push(input.segmentId);
      return { ok: true, segment: SEGMENT };
    },
    updateSegment: async (
      _caller: KeyCaller,
      input: UpdateSegmentInput,
    ): Promise<ChangeSegmentResult> => {
      updates.push(input);
      return { ok: true, changed: true, segment: SEGMENT };
    },
    countSegment: async (
      _caller: KeyCaller,
      input: { segmentId: string },
    ): Promise<CountSegmentResult> => {
      counts.push(input.segmentId);
      return { ok: true, count: { id: input.segmentId, matching: 4, reachable: 3 } };
    },
    createBroadcast: async (_caller: KeyCaller, input: CreateBroadcastDraftInput) => {
      drafts.push(input);
      return { ok: true, created: true, broadcast: { id: "bct_example" } };
    },
    updateBroadcast: async (_caller: KeyCaller, input: UpdateBroadcastDraftInput) => {
      draftChanges.push(input);
      return { ok: true, changed: true, broadcast: { id: "bct_example" } };
    },
    listContacts: async (_caller: KeyCaller, input: ListContactsInput) => {
      contactLists.push(input);
      return { ok: true, contacts: [], nextCursor: null };
    },
  } as unknown as AppDeps;
  const app = createApp(deps);
  const send = (
    method: string,
    path: string,
    body?: string,
    headers: Record<string, string> = {},
    auth: string | null = `Bearer ${SECRET}`,
  ) =>
    app.request(path, {
      method,
      headers: {
        ...(auth === null ? {} : { authorization: auth }),
        "content-type": "application/json",
        ...headers,
      },
      ...(body === undefined ? {} : { body }),
    });
  return { creates, updates, lists, gets, counts, drafts, draftChanges, contactLists, send };
}

const GOOD = { name: "Pro users", rule: RULE };

describe("POST /v1/segments", () => {
  it("passes the fields and the Idempotency-Key to core, and answers 201 with the segment", async () => {
    const { creates, send } = makeApp();
    const response = await send("POST", "/v1/segments", JSON.stringify(GOOD), {
      "idempotency-key": "key-1",
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ...SEGMENT_JSON, created: true });
    expect(creates).toEqual([{ ...GOOD, idempotencyKey: "key-1" }]);
  });

  it("answers 200 when the key was used before", async () => {
    const { send } = makeApp();
    const response = await send("POST", "/v1/segments", JSON.stringify(GOOD), {
      "idempotency-key": "again",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ created: false });
  });

  it("passes no key when none is sent, and passes the rule on as it came, for core to check", async () => {
    const { creates, send } = makeApp();
    const rule = { conditions: [{ type: "unknown_kind", anything: 1 }] };
    await send("POST", "/v1/segments", JSON.stringify({ name: "x", rule }));
    expect(creates).toEqual([{ name: "x", rule }]);
  });

  it.each([
    ["a missing name", { rule: RULE }, "name"],
    ["a missing rule", { name: "x" }, "rule"],
    ["a number for the name", { ...GOOD, name: 5 }, "name"],
    ["a rule that is a string", { ...GOOD, rule: "pro" }, "rule"],
    ["a rule with no conditions field", { ...GOOD, rule: {} }, "rule.conditions"],
    ["conditions that are not a list", { ...GOOD, rule: { conditions: "x" } }, "rule.conditions"],
    ["a condition that is a string", { ...GOOD, rule: { conditions: ["x"] } }, "rule.conditions.0"],
    ["a field we do not know", { ...GOOD, accountId: "acc_other" }, "accountId"],
  ])("answers 400 for %s, and names the field", async (_label, body, field) => {
    const { creates, send } = makeApp();
    const response = await send("POST", "/v1/segments", JSON.stringify(body));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_request", field } });
    expect(creates).toEqual([]);
  });

  it("answers 400 for a bad Idempotency-Key, 413 for a big body, and 401 without a key", async () => {
    const { creates, send } = makeApp({ maxRequestBytes: 150 });
    const bad = await send("POST", "/v1/segments", JSON.stringify(GOOD), {
      "idempotency-key": "has space",
    });
    expect(bad.status).toBe(400);
    const big = await send(
      "POST",
      "/v1/segments",
      JSON.stringify({ ...GOOD, name: "x".repeat(500) }),
    );
    expect(big.status).toBe(413);
    const none = await send("POST", "/v1/segments", JSON.stringify(GOOD), {}, null);
    expect(none.status).toBe(401);
    expect(creates).toEqual([]);
  });

  it("answers 403 for a key without segments:write, before it reads the body", async () => {
    const { creates, send } = makeApp({ caller: READER });
    const response = await send("POST", "/v1/segments", "not json");
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "missing_scope" } });
    expect(creates).toEqual([]);
  });
});

describe("GET /v1/segments", () => {
  it("lists a page, and passes the limit and the cursor on", async () => {
    const { lists, send } = makeApp({ caller: READER });
    const response = await send("GET", "/v1/segments?limit=5&cursor=abc");
    expect(response.status).toBe(200);
    const { rule: _rule, ...summary } = SEGMENT_JSON;
    expect(await response.json()).toEqual({ data: [summary], nextCursor: "next" });
    expect(lists).toEqual([{ limit: 5, cursor: "abc" }]);
  });

  it("passes nothing when no query is sent", async () => {
    const { lists, send } = makeApp({ caller: READER });
    await send("GET", "/v1/segments");
    expect(lists).toEqual([{}]);
  });

  it.each(["limit=abc", "limit=-1", "extra=1"])("answers 400 for the query %s", async (query) => {
    const { lists, send } = makeApp({ caller: READER });
    const response = await send("GET", `/v1/segments?${query}`);
    expect(response.status).toBe(400);
    expect(lists).toEqual([]);
  });

  it("answers 403 for a key without segments:read", async () => {
    const { lists, send } = makeApp();
    const response = await send("GET", "/v1/segments");
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "missing_scope" } });
    expect(lists).toEqual([]);
  });

  it("answers 405 with an Allow header for a method that is not used", async () => {
    const { send } = makeApp();
    const response = await send("DELETE", "/v1/segments");
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, POST");
  });
});

describe("GET /v1/segments/{id}", () => {
  it("answers with the segment and its rule", async () => {
    const { gets, send } = makeApp({ caller: READER });
    const response = await send("GET", `/v1/segments/${SEGMENT_ID}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(SEGMENT_JSON);
    expect(gets).toEqual([SEGMENT_ID]);
  });

  it("answers 404 for an ID of the wrong shape, without calling core", async () => {
    const { gets, send } = makeApp({ caller: READER });
    for (const id of ["nope", `tpl_${"a".repeat(24)}`, "seg_short"]) {
      const response = await send("GET", `/v1/segments/${id}`);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({
        error: { code: "segment_not_found", field: "id" },
      });
    }
    expect(gets).toEqual([]);
  });

  it("answers 403 for a key without segments:read", async () => {
    const { gets, send } = makeApp();
    expect((await send("GET", `/v1/segments/${SEGMENT_ID}`)).status).toBe(403);
    expect(gets).toEqual([]);
  });
});

describe("PATCH /v1/segments/{id}", () => {
  it("passes only the fields that are sent, and answers with changed", async () => {
    const { updates, send } = makeApp();
    const response = await send(
      "PATCH",
      `/v1/segments/${SEGMENT_ID}`,
      JSON.stringify({ name: "New" }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...SEGMENT_JSON, changed: true });
    await send("PATCH", `/v1/segments/${SEGMENT_ID}`, JSON.stringify({ rule: RULE }));
    expect(updates).toEqual([
      { segmentId: SEGMENT_ID, name: "New" },
      { segmentId: SEGMENT_ID, rule: RULE },
    ]);
  });

  it.each([
    ["an empty body", {}],
    ["a field we do not know", { name: "x", id: "seg_other" }],
    ["a rule that is a string", { rule: "pro" }],
    ["a name that is a number", { name: 5 }],
  ])("answers 400 for %s", async (_label, body) => {
    const { updates, send } = makeApp();
    const response = await send("PATCH", `/v1/segments/${SEGMENT_ID}`, JSON.stringify(body));
    expect(response.status).toBe(400);
    expect(updates).toEqual([]);
  });

  it("answers 404 for an ID of the wrong shape, and 403 without segments:write", async () => {
    const { updates, send } = makeApp();
    expect((await send("PATCH", "/v1/segments/nope", JSON.stringify({ name: "x" }))).status).toBe(
      404,
    );
    const reader = makeApp({ caller: READER });
    expect(
      (await reader.send("PATCH", `/v1/segments/${SEGMENT_ID}`, JSON.stringify({ name: "x" })))
        .status,
    ).toBe(403);
    expect(updates).toEqual([]);
    expect(reader.updates).toEqual([]);
  });
});

describe("GET /v1/segments/{id}/count", () => {
  it("answers with two numbers and the ID, and no address", async () => {
    const { counts, send } = makeApp({ caller: READER });
    const response = await send("GET", `/v1/segments/${SEGMENT_ID}/count`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: SEGMENT_ID, matching: 4, reachable: 3 });
    expect(counts).toEqual([SEGMENT_ID]);
  });

  it("answers 404 for an ID of the wrong shape, and 403 without segments:read", async () => {
    const { counts, send } = makeApp({ caller: READER });
    expect((await send("GET", "/v1/segments/nope/count")).status).toBe(404);
    const writer = makeApp();
    expect((await writer.send("GET", `/v1/segments/${SEGMENT_ID}/count`)).status).toBe(403);
    expect(counts).toEqual([]);
    expect(writer.counts).toEqual([]);
  });
});

describe("the segmentId on broadcast drafts and on the contact list", () => {
  it("passes a segmentId on create and on change, including null", async () => {
    const { drafts, draftChanges, send } = makeApp();
    const draft = { name: "X", senderId: "snd_x", subject: "S", bodyText: "T" };
    await send("POST", "/v1/broadcasts", JSON.stringify({ ...draft, segmentId: SEGMENT_ID }));
    await send("POST", "/v1/broadcasts", JSON.stringify({ ...draft, segmentId: null }));
    await send("POST", "/v1/broadcasts", JSON.stringify(draft));
    expect(drafts).toEqual([
      { ...draft, segmentId: SEGMENT_ID },
      { ...draft, segmentId: null },
      draft,
    ]);
    const id = `bct_${"a".repeat(24)}`;
    await send("PATCH", `/v1/broadcasts/${id}`, JSON.stringify({ segmentId: SEGMENT_ID }));
    await send("PATCH", `/v1/broadcasts/${id}`, JSON.stringify({ segmentId: null }));
    await send("PATCH", `/v1/broadcasts/${id}`, JSON.stringify({ name: "Only name" }));
    expect(draftChanges).toEqual([
      { broadcastId: id, segmentId: SEGMENT_ID },
      { broadcastId: id, segmentId: null },
      { broadcastId: id, name: "Only name" },
    ]);
  });

  it("passes a segmentId filter to the contact list, and refuses one of the wrong shape", async () => {
    const { contactLists, send } = makeApp();
    const good = await send("GET", `/v1/contacts?segmentId=${SEGMENT_ID}&limit=5`);
    expect(good.status).toBe(200);
    expect(contactLists).toEqual([{ limit: 5, segmentId: SEGMENT_ID }]);
    for (const value of ["nope", `lst_${"a".repeat(24)}`]) {
      const bad = await send("GET", `/v1/contacts?segmentId=${value}`);
      expect(bad.status).toBe(400);
      expect(await bad.json()).toMatchObject({
        error: { code: "invalid_request", field: "segmentId" },
      });
    }
    expect(contactLists).toHaveLength(1);
  });
});

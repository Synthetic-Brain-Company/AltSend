import type {
  AuthenticateResult,
  ChangeBroadcastResult,
  CreateBroadcastDraftInput,
  CreateBroadcastDraftResult,
  ImportContactsInput,
  ImportContactsResult,
  KeyCaller,
  UpdateBroadcastDraftInput,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The `listId` on a broadcast and on an import (D-103), with every dependency faked. A route that
// the test does not name is not set, so a call to it fails the test.
const SECRET = `sk_${"A".repeat(43)}`;
const LIST = "lst_abcdefghijklmnopqrstuvwx";
const SENDER = "snd_abcdefghijklmnopqrstuvwx";
const KEY: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["broadcasts:write", "contacts:write", "lists:write"],
};
const broadcast = {
  id: "bct_abcdefghijklmnopqrstuvwx",
  name: "News",
  senderId: SENDER,
  subject: "Hello",
  listId: LIST as string | null,
  segmentId: null,
  scheduledFor: null,
  scheduleApproved: false,
  wordsDeleted: false,
  status: "draft" as const,
  revision: 1,
  createdAt: new Date("2026-12-22T09:00:09.000Z"),
  updatedAt: new Date("2026-12-22T09:00:09.000Z"),
  bodyText: "Hi.",
  bodyHtml: null,
};

function makeApp() {
  const seen = {
    created: [] as CreateBroadcastDraftInput[],
    updated: [] as UpdateBroadcastDraftInput[],
    imports: [] as ImportContactsInput[],
  };
  const deps = {
    maxRequestBytes: 2000,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: KEY }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    createBroadcast: async (_who: KeyCaller, input: CreateBroadcastDraftInput) => {
      seen.created.push(input);
      return { ok: true, created: true, broadcast } satisfies CreateBroadcastDraftResult;
    },
    updateBroadcast: async (_who: KeyCaller, input: UpdateBroadcastDraftInput) => {
      seen.updated.push(input);
      return { ok: true, changed: true, broadcast } satisfies ChangeBroadcastResult;
    },
    importContacts: async (_who: KeyCaller, input: ImportContactsInput) => {
      seen.imports.push(input);
      return {
        ok: true,
        outcome: "imported",
        total: 1,
        created: 1,
        existing: 0,
        subscribed: 0,
        skippedSuppressed: 0,
        addedToList: 1,
      } satisfies ImportContactsResult;
    },
  } as unknown as AppDeps;
  const app = createApp(deps);
  const call = (path: string, method: string, body: unknown) =>
    app.request(path, {
      method,
      headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return { seen, call };
}

const NEW = { name: "News", senderId: SENDER, subject: "Hello", bodyText: "Hi." };

describe("the list on a broadcast", () => {
  it("passes a listId on create, including null, and shows it in the answer", async () => {
    const { seen, call } = makeApp();
    const withList = await call("/v1/broadcasts", "POST", { ...NEW, listId: LIST });
    expect(withList.status).toBe(201);
    expect(await withList.json()).toMatchObject({ listId: LIST });
    await call("/v1/broadcasts", "POST", { ...NEW, listId: null });
    await call("/v1/broadcasts", "POST", NEW);
    expect(seen.created).toEqual([{ ...NEW, listId: LIST }, { ...NEW, listId: null }, NEW]);
  });

  it("passes a listId on change, including null, and leaves it out when it is not sent", async () => {
    const { seen, call } = makeApp();
    const id = broadcast.id;
    await call(`/v1/broadcasts/${id}`, "PATCH", { listId: LIST });
    await call(`/v1/broadcasts/${id}`, "PATCH", { listId: null });
    await call(`/v1/broadcasts/${id}`, "PATCH", { name: "Other" });
    expect(seen.updated).toEqual([
      { broadcastId: id, listId: LIST },
      { broadcastId: id, listId: null },
      { broadcastId: id, name: "Other" },
    ]);
  });

  it("answers 400 when listId is not text", async () => {
    const { seen, call } = makeApp();
    const created = await call("/v1/broadcasts", "POST", { ...NEW, listId: 5 });
    expect(created.status).toBe(400);
    const changed = await call(`/v1/broadcasts/${broadcast.id}`, "PATCH", { listId: 5 });
    expect(changed.status).toBe(400);
    expect(seen.created).toEqual([]);
    expect(seen.updated).toEqual([]);
  });
});

describe("the list on an import", () => {
  const body = { contacts: [{ email: "ada@example.org" }] };

  it("passes the listId and shows addedToList", async () => {
    const { seen, call } = makeApp();
    const response = await call("/v1/contacts/import", "POST", { ...body, listId: LIST });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: "imported",
      total: 1,
      created: 1,
      existing: 0,
      subscribed: 0,
      skippedSuppressed: 0,
      addedToList: 1,
    });
    expect(seen.imports).toMatchObject([{ listId: LIST }]);
  });

  it("gives core no listId when there is none", async () => {
    const { seen, call } = makeApp();
    await call("/v1/contacts/import", "POST", body);
    expect(seen.imports).toHaveLength(1);
    expect(seen.imports[0]).not.toHaveProperty("listId");
  });

  it("answers 400 when listId is not text", async () => {
    const { seen, call } = makeApp();
    const response = await call("/v1/contacts/import", "POST", { ...body, listId: 5 });
    expect(response.status).toBe(400);
    expect(seen.imports).toEqual([]);
  });
});

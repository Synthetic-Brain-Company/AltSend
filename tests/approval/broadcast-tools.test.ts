import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Copy and preview a broadcast, and the lists of one contact (D-116). A copy is a plain draft and
// a preview only reads: neither sends, releases or approves anything (CLAUDE.md, rule 2). These
// tests read the source as text and need no database. The behavior is in
// packages/core/src/broadcast-tools.db.test.ts.

const root = join(import.meta.dirname, "..", "..");
const text = (path: string) => readFileSync(join(root, path), "utf8");
const code = (path: string) => text(path).replace(/\/\/.*$/gm, "");
const TOOLS = "packages/core/src/broadcast-tools.ts";

function between(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  expect(from, start).toBeGreaterThan(-1);
  const to = source.indexOf(end, from + start.length);
  return source.slice(from, to === -1 ? undefined : to);
}

describe("a copy and a preview never send, release or approve", () => {
  it("does not use an approval, SES, a queue or the limiter anywhere in the file", () => {
    const source = code(TOOLS);
    expect(source).not.toMatch(/useApproval|openApproval|decideApproval|approvalRequests/);
    expect(source).not.toMatch(/enqueue|queue\.send|sendRaw|takeSlot|SEND_LIMITER|deps\./);
    expect(source).not.toMatch(/\.delete\(|\.insert\(messages\)|\.update\(/);
  });

  it("writes in two places only: one new draft and one log entry", () => {
    const source = code(TOOLS);
    expect(source.match(/\.insert\(/g)).toHaveLength(2);
    expect(source.match(/\.insert\(broadcasts\)/g)).toHaveLength(1);
    expect(source.match(/\.insert\(activityLogEntries\)/g)).toHaveLength(1);
  });

  it("makes the copy a plain draft: it sets no status, no revision and no approval", () => {
    const values = between(code(TOOLS), ".insert(broadcasts)", ".returning(readColumns)");
    expect(values).not.toMatch(/status|revision|approval/i);
    expect(values).toContain("accountId,");
    expect(values).toContain("copyName(source.name)");
  });

  it("reads the source inside the account, so another account's broadcast is not found", () => {
    const source = code(TOOLS);
    expect(source).toContain(
      ".where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.id, input.broadcastId)));",
    );
    expect(source.match(/eq\(broadcasts\.accountId, accountId\)/g)?.length).toBeGreaterThanOrEqual(
      3,
    );
  });

  it("needs the write scope and counts against the daily limit before it reads or writes", () => {
    const duplicate = between(
      code(TOOLS),
      "export async function duplicateBroadcastAs",
      "PreviewProblem",
    );
    expect(duplicate.indexOf('includes("broadcasts:write")')).toBeGreaterThan(-1);
    expect(duplicate.indexOf('includes("broadcasts:write")')).toBeLessThan(
      duplicate.indexOf("checkWriteLimit("),
    );
    expect(duplicate.indexOf("checkWriteLimit(")).toBeLessThan(duplicate.indexOf(".select("));
    expect(duplicate.indexOf("BROADCAST_ID.test(")).toBeLessThan(duplicate.indexOf(".select("));
  });

  it("logs the copy by the key with its ID only", () => {
    const source = code(TOOLS);
    const log = between(source, ".insert(activityLogEntries)", "});");
    expect(log).toContain('action: "broadcast.duplicated"');
    expect(log).toContain('actorType: "key"');
    expect(log).toContain("actorId: caller.keyId");
    expect(log).toContain("targetId: row.id");
    expect(log).not.toMatch(/email|name|subject|body/i);
  });

  it("gives the same copy for the same Idempotency-Key, inside the account", () => {
    const source = code(TOOLS);
    expect(source).toContain("eq(broadcasts.idempotencyKey, key)");
    expect(source).toContain('"broadcasts_account_id_idempotency_key_key"');
  });

  it("makes a preview that only reads: no write, no log, scope broadcasts:read", () => {
    const preview = between(code(TOOLS), "export async function previewBroadcastAs", "\n}\n");
    expect(preview).toContain('includes("broadcasts:read")');
    expect(preview).not.toMatch(
      /\.insert\(|\.update\(|\.delete\(|activityLogEntries|\.transaction\(/,
    );
    expect(preview).toContain("eq(broadcasts.accountId, accountId)");
    expect(preview).toContain("eq(senderIdentities.accountId, broadcasts.accountId)");
  });

  it("builds no email with a marketing label: only the delivery job does", () => {
    const source = code(TOOLS);
    expect(source).not.toMatch(/stream:\s*"marketing"/);
    expect(source).toMatch(/stream:\s*"transactional"/);
    expect(source).not.toMatch(/unsubscribeUrl|UNSUBSCRIBE_/);
  });

  it("reads the lists of a contact with both scopes, in the account, and writes nothing", () => {
    const lists = code("packages/core/src/lists.ts");
    const read = between(lists, "export async function listContactListsAs", "\n}\n");
    expect(read).toContain('includes("contacts:read")');
    expect(read).toContain('includes("lists:read")');
    expect(read).not.toMatch(/\.insert\(|\.update\(|\.delete\(|activityLogEntries/);
    expect(read).toContain("eq(listMembers.accountId, accountId)");
    expect(read).toContain("eq(contacts.accountId, accountId)");
    expect(read).not.toMatch(/contacts\.email/);
  });

  it("has routes with the right scopes that call core and nothing else", () => {
    const app = code("apps/api/src/app.ts");
    const routeOf = (head: string) => {
      const start = app.indexOf(head);
      expect(start, head).toBeGreaterThan(-1);
      return app.slice(start, app.indexOf("\n  });\n", start));
    };
    const dup = routeOf('app.post("/v1/broadcasts/:id/duplicate"');
    expect(dup).toContain('includes("broadcasts:write")');
    expect(dup).toContain("deps.duplicateBroadcast(");
    expect(dup).not.toMatch(/sendBroadcast|requestBroadcastSend|enqueue|useApproval/);
    const view = routeOf('app.get("/v1/broadcasts/:id/preview"');
    expect(view).toContain('includes("broadcasts:read")');
    expect(view).toContain("deps.previewBroadcast(");
    const mine = routeOf('app.get("/v1/contacts/:id/lists"');
    expect(mine).toContain('includes("contacts:read")');
    expect(mine).toContain('includes("lists:read")');
    expect(mine).toContain("deps.listContactLists(");
  });

  it("is wired from the API door only, and by no Worker", () => {
    const index = code("apps/api/src/index.ts");
    expect(index).toContain("duplicateBroadcastAs(db, caller, input)");
    expect(index).toContain("previewBroadcastAs(db, caller, input)");
    expect(index).toContain("listContactListsAs(db, caller, input)");
    for (const file of ["apps/pipeline/src/index.ts", "apps/edge/src/index.ts"]) {
      expect(code(file), file).not.toMatch(/duplicateBroadcast|previewBroadcast|listContactLists/);
    }
  });

  it("filters the broadcast list inside the account, with the new filters as equal tests", () => {
    const broadcasts = code("packages/core/src/broadcasts.ts");
    expect(broadcasts).toContain("eq(broadcasts.senderId, input.senderId)");
    expect(broadcasts).toContain("eq(broadcasts.listId, input.listId)");
    expect(broadcasts).toContain("eq(broadcasts.accountId, caller.accountId)");
  });
});

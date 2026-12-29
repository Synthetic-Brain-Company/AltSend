import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Cancelling a broadcast that is sending (D-115). Stopping is the safe direction: it sends,
// releases and approves nothing, and it never touches transactional mail. These tests read the
// source as text and need no database. The behavior is in
// packages/core/src/broadcast-cancel.db.test.ts.

const root = join(import.meta.dirname, "..", "..");
const text = (path: string) => readFileSync(join(root, path), "utf8");
const code = (path: string) => text(path).replace(/\/\/.*$/gm, "");
const CANCEL = "packages/core/src/broadcast-cancel.ts";

describe("a cancel only ever stops mail", () => {
  it("never asks for or uses an approval, never calls SES, a queue or the limiter", () => {
    const source = code(CANCEL);
    expect(source).not.toMatch(/useApproval|openApproval|decideApproval|approvalRequests/);
    expect(source).not.toMatch(/enqueue|queue\.send|sendRaw|takeSlot|SEND_LIMITER|deps\./);
    expect(source).not.toMatch(/\.insert\(messages\)|\.delete\(/);
  });

  it("changes an email only from queued and unclaimed to failed, in one account, one broadcast and the marketing stream", () => {
    const source = code(CANCEL);
    expect(source).toContain('.set({ status: "failed", failureCode: CANCELLED_FAILURE_CODE })');
    expect(source).toContain('export const CANCELLED_FAILURE_CODE = "broadcast_cancelled"');
    for (const needle of [
      "eq(messages.accountId, accountId)",
      "eq(messages.broadcastId, row.id)",
      'eq(messages.stream, "marketing")',
      'eq(messages.status, "queued")',
      "isNull(messages.sendingStartedAt)",
    ]) {
      expect(source, needle).toContain(needle);
    }
    expect(source.match(/\.update\(messages\)/g)).toHaveLength(1);
  });

  it("moves a broadcast only from sending to cancelled, with the row locked, in one transaction", () => {
    const source = code(CANCEL);
    expect(source).toContain('.set({ status: "cancelled", updatedAt: new Date() })');
    expect(source).toContain('.for("update")');
    expect(source).toContain('row.status !== "sending"');
    expect(source).toContain("db.transaction(");
    expect(source.indexOf('row.status !== "sending"')).toBeLessThan(
      source.indexOf(".update(messages)"),
    );
    expect(source.indexOf(".update(messages)")).toBeLessThan(source.indexOf(".update(broadcasts)"));
    expect(source.match(/\.update\(broadcasts\)/g)).toHaveLength(1);
    // The change is scoped to the account, as the read is.
    expect(source).toContain(
      ".where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.id, row.id)));",
    );
  });

  it("checks the scope first, and logs by the key with the broadcast ID only", () => {
    const source = code(CANCEL);
    expect(source.indexOf('includes("broadcasts:write")')).toBeGreaterThan(-1);
    expect(source.indexOf('includes("broadcasts:write")')).toBeLessThan(
      source.indexOf("db.transaction("),
    );
    expect(source).toContain('action: "broadcast.cancelled"');
    expect(source).toContain('actorType: "key"');
    const from = source.indexOf("activityLogEntries).values");
    const log = source.slice(from, source.indexOf("});", from));
    expect(log).not.toMatch(/email|cancelledEmails|stopped/i);
  });

  it("sets the status cancelled in this file only", () => {
    const files = [
      "packages/core/src/broadcasts.ts",
      "packages/core/src/broadcast-send.ts",
      "packages/core/src/broadcast-results.ts",
      "packages/core/src/deliver-marketing.ts",
    ];
    for (const file of files) expect(code(file), file).not.toMatch(/status: "cancelled"/);
    expect(code(CANCEL)).toMatch(/status: "cancelled"/);
  });

  it("keeps the end of a broadcast to the move from sending to sent, so a cancelled one never becomes sent", () => {
    const results = code("packages/core/src/broadcast-results.ts");
    expect(results).toContain('eq(broadcasts.status, "sending")');
    expect(results).toContain('.set({ status: "sent", updatedAt: new Date() })');
  });

  it("fails an email of a cancelled broadcast before it builds or claims anything, in marketing delivery only", () => {
    const marketing = code("packages/core/src/deliver-marketing.ts");
    const guard = marketing.indexOf('row.broadcastStatus === "cancelled"');
    expect(guard).toBeGreaterThan(-1);
    expect(marketing).toContain('failBeforeSend(db, input, "broadcast_cancelled")');
    expect(guard).toBeLessThan(marketing.indexOf("buildRawMime("));
    expect(guard).toBeLessThan(marketing.indexOf("claimAndSend("));
    // Transactional delivery knows nothing of a broadcast, so a cancel can never hold it.
    const transactional = code("packages/core/src/deliver-message.ts");
    expect(transactional.match(/broadcast_cancelled/g)).toHaveLength(1);
    expect(transactional).not.toMatch(/broadcasts\./);
  });

  it("has a cancel route with the write scope that calls core and nothing else", () => {
    const app = code("apps/api/src/app.ts");
    const start = app.indexOf('app.post("/v1/broadcasts/:id/cancel"');
    expect(start).toBeGreaterThan(-1);
    const route = app.slice(start, app.indexOf('app.post("/v1/lists"', start));
    expect(route).toContain('includes("broadcasts:write")');
    expect(route).toContain("deps.cancelBroadcast(");
    expect(route).not.toMatch(/sendBroadcast|enqueue|requestBroadcastSend|useApproval/);
    expect(code("apps/api/src/index.ts")).toContain("cancelBroadcastAs(db, caller, input)");
  });

  it("is called from the API door only, and by no Worker", () => {
    for (const file of ["apps/pipeline/src/index.ts", "apps/edge/src/index.ts"]) {
      expect(code(file), file).not.toContain("cancelBroadcast");
    }
  });

  it("has the new status in the schema", () => {
    const schema = code("packages/db/src/schema.ts");
    const start = schema.indexOf('pgEnum("broadcast_status"');
    const list = schema.slice(start, schema.indexOf("]);", start));
    expect([...list.matchAll(/"([a-z_]+)"/g)].map((m) => m[1])).toEqual([
      "broadcast_status",
      "draft",
      "discarded",
      "sending",
      "sent",
      "cancelled",
    ]);
  });
});

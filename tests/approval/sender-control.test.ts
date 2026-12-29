import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Sender control (D-113). A key can make and rename a sender. Removing one goes through the
// approval gate, and a rename cannot change the name under a draft that a person is deciding on.
// These tests read the source as text. They need no database. The behavior is tested in
// packages/core/src/sender-control.db.test.ts.

const root = join(import.meta.dirname, "..", "..");
const text = (path: string) => readFileSync(join(root, path), "utf8");
const code = (path: string) => text(path).replace(/\/\/.*$/gm, "");
const CONTROL = "packages/core/src/sender-control.ts";

const part = (name: string) => {
  const source = code(CONTROL);
  const start = source.indexOf(`export async function ${name}`);
  expect(start, name).toBeGreaterThan(-1);
  const next = source.indexOf("\nexport ", start + 10);
  return source.slice(start, next === -1 ? undefined : next);
};

describe("sender control keeps the promises", () => {
  it("asks a person before it removes a sender, with the kind delete_data", () => {
    const body = part("deleteSenderAs");
    expect(body).toContain('kind: "delete_data"');
    expect(body.match(/kind: "delete_data"/g)).toHaveLength(2);
    expect(body.indexOf("useApproval(")).toBeGreaterThan(-1);
    expect(body.indexOf("useApproval(")).toBeLessThan(body.indexOf(".delete(senderIdentities)"));
    expect(body.indexOf("mayAskApproval(caller)")).toBeLessThan(body.indexOf("openApproval("));
    expect(body.indexOf("checkWriteLimit(")).toBeLessThan(body.indexOf("openApproval("));
  });

  it("deletes a sender in one place only, and only inside the approval", () => {
    const source = code(CONTROL);
    expect(source.match(/\.delete\(/g)).toHaveLength(1);
    const body = part("deleteSenderAs");
    const inside = body.slice(
      body.indexOf("useApproval("),
      body.indexOf("return { ok: true, outcome"),
    );
    expect(inside).toContain(".delete(senderIdentities)");
    const files = ["packages/core/src/create-sender-identity.ts", "apps/api/src/app.ts"];
    for (const file of files) expect(code(file), file).not.toContain(".delete(senderIdentities)");
  });

  it("checks the scope and the write limit before any change, in all three functions", () => {
    const source = code(CONTROL);
    expect(source.match(/includes\("domains:write"\)/g)).toHaveLength(3);
    expect(source.match(/checkWriteLimit\(/g)).toHaveLength(3);
  });

  it("keeps a sender that a broadcast uses, and checks again inside the transaction", () => {
    const body = part("deleteSenderAs");
    expect(body.match(/usedByBroadcast\(/g)?.length).toBeGreaterThanOrEqual(2);
    expect(body).toContain("await usedByBroadcast(tx, accountId, senderId)");
  });

  it("refuses a rename while a send request of a draft of this sender is open, also inside the transaction", () => {
    const body = part("renameSenderAs");
    expect(body).toContain("hasOpenSendApproval(db, accountId, input.senderId)");
    expect(body).toContain("hasOpenSendApproval(tx, accountId, input.senderId)");
    expect(body).toContain('.for("update")');
    const lookup = code("packages/core/src/open-send-approval.ts");
    expect(lookup).toContain('"broadcast_send"');
    expect(lookup).toContain('eq(broadcasts.status, "draft")');
    expect(lookup).toMatch(/usedAt\} is null/);
    expect(lookup).toContain("eq(broadcasts.senderId, senderId)");
    expect(lookup).toContain("eq(approvalRequests.accountId, accountId)");
  });

  it("never holds an address or a name in the activity log or in the approval summary", () => {
    const source = code(CONTROL);
    const logs = source.match(/activityLogEntries\)\s*\.values\(\{[^}]*\}\)/g) ?? [];
    expect(logs).toHaveLength(2);
    for (const log of logs) expect(log).not.toMatch(/fromEmail|fromName|email/i);
    const summary = source.slice(
      source.indexOf("summary:"),
      source.indexOf("});", source.indexOf("summary:")),
    );
    expect(summary).not.toContain("fromEmail");
  });

  it("writes nothing to the open approval lookup, and does not use or open an approval there", () => {
    const lookup = code("packages/core/src/open-send-approval.ts");
    expect(lookup).not.toMatch(/\.(insert|update|delete)\(/);
    expect(lookup).not.toMatch(/useApproval|openApproval|decideApproval/);
  });

  it("has these routes for senders, and none that approves", () => {
    const app = code("apps/api/src/app.ts");
    const routes = [...app.matchAll(/app\.(get|post|put|patch|delete|all)\(\s*"([^"]+)"/g)].map(
      (match) => `${match[1]?.toUpperCase()} ${match[2]}`,
    );
    expect(routes.filter((route) => /\/v1\/senders/.test(route)).sort()).toEqual([
      "ALL /v1/senders",
      "DELETE /v1/senders/:id",
      "GET /v1/senders",
      "GET /v1/senders/:id",
      "PATCH /v1/senders/:id",
      "POST /v1/senders",
    ]);
  });

  it("is called from the API door only", () => {
    const door = text("apps/api/src/index.ts");
    expect(door).toContain("createSenderAs(db, caller, input)");
    expect(door).toContain("renameSenderAs(db, caller, input)");
    expect(door).toContain("deleteSenderAs(db, caller, input)");
  });
});

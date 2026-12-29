import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// How a request ends without a person deciding on it (D-114). A key takes back its own request, or
// the time limit ends it. Neither one can approve, reject or use a request. These tests read the
// source as text and need no database. The behavior is in
// packages/core/src/approval-lifetime.db.test.ts.

const root = join(import.meta.dirname, "..", "..");
const text = (path: string) => readFileSync(join(root, path), "utf8");
const code = (path: string) => text(path).replace(/\/\/.*$/gm, "");
const APPROVALS = "packages/core/src/approvals.ts";

const part = (name: string) => {
  const source = code(APPROVALS);
  const start = source.indexOf(`export async function ${name}`);
  expect(start, name).toBeGreaterThan(-1);
  const next = source.indexOf("\nexport ", start + 10);
  return source.slice(start, next === -1 ? undefined : next);
};

describe("a request can end by a withdraw or by time, and only in a safe way", () => {
  it("has the two new statuses, and no others than these five", () => {
    const schema = code("packages/db/src/schema.ts");
    const start = schema.indexOf('pgEnum("approval_status"');
    const list = schema.slice(start, schema.indexOf("]);", start));
    expect([...list.matchAll(/"([a-z_]+)"/g)].map((m) => m[1])).toEqual([
      "approval_status",
      "pending",
      "approved",
      "rejected",
      "expired",
      "withdrawn",
    ]);
  });

  it("keeps the one-open-request index to a waiting or approved-unused request, so an ended request frees its action", () => {
    const schema = code("packages/db/src/schema.ts");
    expect(schema).toMatch(
      /where\(sql`\$\{t\.status\} = 'pending' or \(\$\{t\.status\} = 'approved' and \$\{t\.usedAt\} is null\)`\)/,
    );
    expect(code(APPROVALS)).toMatch(
      /\(\$\{approvalRequests\.status\} = 'pending' or \(\$\{approvalRequests\.status\} = 'approved' and \$\{approvalRequests\.usedAt\} is null\)\)/,
    );
  });

  it("lets only the key that asked withdraw, in one statement, and it only sets the status", () => {
    const body = part("withdrawApprovalAs");
    expect(body).toContain('includes("approvals:read")');
    expect(body).toContain('.set({ status: "withdrawn" })');
    expect(body).toContain('eq(approvalRequests.requestedByType, "key")');
    expect(body).toContain("eq(approvalRequests.requestedById, keyId)");
    expect(body).toContain("eq(approvalRequests.accountId, accountId)");
    expect(body).toContain("approvalRequests.usedAt} is null");
    // It never writes a decision, a use or another status.
    expect(body).not.toMatch(/decidedAt|decidedById|decisionNote/);
    expect(body).not.toMatch(/\.set\(\{[^}]*usedAt/);
    expect(body.match(/\.set\(/g)).toHaveLength(1);
    expect(body).not.toMatch(/\.(insert|delete)\(approvalRequests\)/);
  });

  it("gives another key's request, a person's request and another account's request the same answer", () => {
    const body = part("withdrawApprovalAs");
    expect(body).toContain(
      'existing?.requestedByType !== "key" || existing.requestedById !== keyId',
    );
    expect(body).toContain("return notFound");
  });

  it("writes the log by the key for a withdraw, and by the system for an expiry, with the ID only", () => {
    const withdraw = part("withdrawApprovalAs");
    expect(withdraw).toContain('actorType: "key"');
    expect(withdraw).toMatch(/action: `approval\.withdrawn\.\$\{ended\.kind\}`/);
    expect(withdraw).not.toContain("summary");
    const expire = part("expireApprovals");
    expect(expire).toContain('actorType: "system"');
    expect(expire).toMatch(/action: `approval\.expired\.\$\{row\.kind\}`/);
    expect(expire).not.toContain("summary");
  });

  it("ends a request in one statement, only from a waiting or an approved-unused state", () => {
    const body = part("expireApprovals");
    expect(body.match(/\.set\(/g)).toHaveLength(1);
    expect(body).toContain('.set({ status: "expired" })');
    expect(body).toContain('eq(approvalRequests.status, "pending")');
    expect(body).toContain('eq(approvalRequests.status, "approved")');
    expect(body).toContain("isNull(approvalRequests.usedAt)");
    expect(body).toContain("lt(approvalRequests.createdAt, cutoff)");
    expect(body).toMatch(
      /coalesce\(\$\{approvalRequests\.decidedAt\}, \$\{approvalRequests\.createdAt\}\)/,
    );
    // It never decides or uses a request.
    expect(body).not.toMatch(
      /decidedAt: |decidedById|usedAt: |status: "approved"|status: "rejected"/,
    );
  });

  it("tells a person that a request expired or was withdrawn, and does not allow a decision", () => {
    const body = part("decideApprovalAs");
    expect(body).toContain('existing.status === "expired" || existing.status === "withdrawn"');
    expect(body).toContain('eq(approvalRequests.status, "pending")');
  });

  it("calls the expiry from the pipeline only, and the withdraw from the API door only", () => {
    const pipeline = code("apps/pipeline/src/index.ts");
    expect(pipeline).toContain("expireApprovals(db, { now: new Date(), ttlMs: config.ttlMs })");
    expect(code("apps/api/src/index.ts")).not.toContain("expireApprovals");
    expect(code("apps/edge/src/index.ts")).not.toContain("expireApprovals");
    expect(code("apps/edge/src/index.ts")).not.toContain("withdrawApprovalAs");
    expect(pipeline).not.toContain("withdrawApprovalAs");
    expect(code("apps/api/src/index.ts")).toContain("withdrawApprovalAs(db, caller, input)");
  });

  it("runs the expiry from a setting that is off until it is set, and logs a count only", () => {
    const settings = code("apps/pipeline/src/pipeline-settings.ts");
    expect(settings).toContain("settings.APPROVAL_TTL_HOURS");
    expect(settings).toContain('if (hours === undefined || hours === "") return null;');
    const index = code("apps/pipeline/src/index.ts");
    const job = index.slice(
      index.indexOf("async function runApprovalExpiryJob"),
      index.indexOf("export default {"),
    );
    expect(job).toContain("if (config === null) return;");
    // The database connection is closed, also when the job fails.
    expect(job).toMatch(/\} finally \{\s*await close\(\);\s*\}/);
    expect(job).toContain('JSON.stringify({ event: "approval_expiry", ...summary })');
    expect(job).not.toMatch(/console\.log\([^)]*(accountId|approvalId|error)/);
  });

  it("makes the withdraw route end a request and nothing else", () => {
    const app = code("apps/api/src/app.ts");
    const start = app.indexOf('app.post("/v1/approvals/:id/withdraw"');
    expect(start).toBeGreaterThan(-1);
    const route = app.slice(start, app.indexOf("app.all(", start));
    expect(route).toContain("deps.withdrawApproval(");
    expect(route).not.toMatch(/decideApproval|useApproval|openApproval/);
  });
});

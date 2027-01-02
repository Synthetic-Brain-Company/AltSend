import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A signed-in person takes back their own request (D-155). Taking back only ends a request. It
// cannot approve, reject or use one. These tests read the source as text and need no database. The
// behavior is in packages/core/src/approval-withdraw-person.db.test.ts and
// apps/api/src/gaps-155.workers.test.ts.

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

describe("the withdraw by a person only ends the request that the person asked for", () => {
  const body = part("withdrawOwnApprovalAsPerson");

  it("needs the scope of reading approvals, and a caller that is a person", () => {
    expect(body).toContain('includes("approvals:read")');
    expect(body).toContain('caller.actorType !== "person"');
  });

  it("changes one row, in one statement, and only sets the status", () => {
    expect(body.match(/\.set\(/g)).toHaveLength(1);
    expect(body).toContain('.set({ status: "withdrawn" })');
    expect(body).toContain("eq(approvalRequests.accountId, accountId)");
    expect(body).toContain('eq(approvalRequests.requestedByType, "person")');
    expect(body).toContain("eq(approvalRequests.requestedById, userId)");
    expect(body).toContain("approvalRequests.usedAt} is null");
    expect(body).not.toMatch(/decidedAt|decidedById|decisionNote/);
    expect(body).not.toMatch(/\.set\(\{[^}]*usedAt/);
    expect(body).not.toMatch(/\.(insert|delete)\(approvalRequests\)/);
    expect(body).not.toMatch(/useApproval|decideApprovalAs|openApproval/);
  });

  it("gives another person's request, a key's request and another account's request the same answer", () => {
    expect(body).toContain(
      'existing?.requestedByType !== "person" || existing.requestedById !== userId',
    );
    expect(body).toContain("return notFound");
  });

  it("logs the person and the request ID, and never the summary", () => {
    expect(body).toContain('actorType: "person"');
    expect(body).toMatch(/action: `approval\.withdrawn\.\$\{ended\.kind\}`/);
    expect(body).not.toContain("summary");
  });

  it("is called from the API door only, and only for a person", () => {
    const index = code("apps/api/src/index.ts");
    expect(index).toContain('caller.actorType === "person"');
    expect(index).toContain("withdrawOwnApprovalAsPerson(db, caller, input)");
    expect(index).toContain("withdrawApprovalAs(db, caller, input)");
    for (const file of [
      "apps/pipeline/src/index.ts",
      "apps/edge/src/index.ts",
      "packages/core/src/system-mail.ts",
    ]) {
      expect(code(file), file).not.toContain("withdrawOwnApprovalAsPerson");
    }
  });

  it("leaves the withdraw of a key as it was: only its own request", () => {
    const key = part("withdrawApprovalAs");
    expect(key).toContain('eq(approvalRequests.requestedByType, "key")');
    expect(key).not.toContain('"person"');
  });

  it("adds no route: the route is the same one, and it cannot decide", () => {
    const app = code("apps/api/src/app.ts");
    const start = app.indexOf('app.post("/v1/approvals/:id/withdraw"');
    const route = app.slice(start, app.indexOf("app.all(", start));
    expect(route).toContain("deps.withdrawApproval(");
    expect(route).not.toMatch(/decideApproval|useApproval|openApproval|withdrawOwn/);
  });
});

describe("making a key with an Idempotency-Key never shows a second secret", () => {
  const keys = code("packages/core/src/api-keys.ts");
  const create = keys.slice(
    keys.indexOf("export async function createApiKey"),
    keys.indexOf("export type AuthenticateResult"),
  );

  it("looks for the first key inside the transaction, after a lock on the account", () => {
    const lock = create.indexOf('.for("update")');
    const look = create.indexOf("eq(apiKeys.idempotencyKey, idempotencyKey)");
    const insert = create.indexOf(".insert(apiKeys)");
    expect(lock).toBeGreaterThan(-1);
    expect(look).toBeGreaterThan(lock);
    expect(insert).toBeGreaterThan(look);
    expect(create).toContain("eq(apiKeys.accountId, accountId)");
  });

  it("answers with the ID of the first key and never with a secret or a hash", () => {
    const start = create.indexOf('"key_already_created"');
    expect(start).toBeGreaterThan(-1);
    const answer = create.slice(start - 40, start + 400);
    expect(answer).toMatch(/\$\{made\.again\}/);
    expect(answer).not.toMatch(/secret\}|keyHash|hash\}/);
    // The refusal is made before a secret is shown: `secret` is in the answer only on success.
    expect(create.indexOf('"key_already_created"')).toBeLessThan(create.lastIndexOf("secret }"));
  });

  it("writes no log entry for a repeat", () => {
    const again = create.indexOf('if ("again" in made)');
    expect(again).toBeGreaterThan(-1);
    const refused = create.slice(again, create.indexOf("const id = made.id;"));
    expect(refused).not.toContain("activityLogEntries");
  });

  it("is backed by a unique index of the database, and the column can be empty", () => {
    const schema = code("packages/db/src/schema.ts");
    expect(schema).toContain('uniqueIndex("api_keys_idempotency_key")');
    expect(schema).toContain('idempotencyKey: text("idempotency_key"),');
  });

  it("is read from the header by the route, and a key stays unable to make a key that makes keys", () => {
    const app = code("apps/api/src/app.ts");
    const start = app.indexOf('app.post("/v1/keys", async');
    const route = app.slice(start, app.indexOf("\n  });\n", start));
    expect(route).toContain('c.req.header("idempotency-key")');
    expect(route).toContain("IDEMPOTENCY_KEY.test(idempotencyKey)");
    expect(route).toContain('includes("keys:write")');
    const control = code("packages/core/src/key-control.ts");
    expect(control).toContain('asked.includes("keys:write")');
  });
});

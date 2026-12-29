import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The approval gate must stay the only way past "agents prepare, people approve" (CLAUDE.md,
// rule 2, D-098). These tests read the source as text, like the tests in tests/deploy. They need no
// database. The behavior of the gate is tested in tests/approval/approval-gate.db.test.ts.

const root = join(import.meta.dirname, "..", "..");

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === ".wrangler") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path));
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(path);
  }
  return files;
}

const appsAndPackages = [
  ...sourceFiles(join(root, "apps")),
  ...sourceFiles(join(root, "packages")),
];
const read = (path: string) => readFileSync(path, "utf8");
const rel = (path: string) => path.slice(root.length + 1).replaceAll("\\", "/");

describe("the approval gate stays the only way to decide", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(appsAndPackages.length).toBeGreaterThan(50);
    expect(appsAndPackages.map(rel)).toContain("packages/core/src/approvals.ts");
  });

  it("changes an approval request only inside packages/core/src/approvals.ts", () => {
    const writers = appsAndPackages.filter((file) =>
      /\.(update|insert|delete)\(approvalRequests\)/.test(read(file)),
    );
    expect(writers.map(rel)).toEqual(["packages/core/src/approvals.ts"]);
  });

  it("calls the decision function from no app, so no route, tool or agent can decide", () => {
    const users = appsAndPackages.filter(
      (file) => /decideApprovalAs/.test(read(file)) && !rel(file).startsWith("packages/core/src/"),
    );
    expect(users.map(rel)).toEqual([]);
  });

  it("has no key scope that decides, approves or rejects", () => {
    const keys = read(join(root, "packages/core/src/api-keys.ts"));
    const list = keys.slice(keys.indexOf("API_KEY_SCOPES = ["), keys.indexOf("] as const"));
    expect(list).not.toMatch(/approv\w*:(write|decide|approve|reject)/);
    expect(list).toContain('"approvals:read"');
  });

  it("has no API route that makes, approves or rejects a request", () => {
    const app = read(join(root, "apps/api/src/app.ts"));
    const routes = [...app.matchAll(/app\.(get|post|put|patch|delete|all)\(\s*"([^"]+)"/g)].map(
      (match) => `${match[1]?.toUpperCase()} ${match[2]}`,
    );
    const approvalRoutes = routes.filter((route) => route.includes("/approvals"));
    expect(approvalRoutes.sort()).toEqual([
      "ALL /v1/approvals",
      // D-114: the key that asked takes its own request back. It cannot decide or use anything.
      "ALL /v1/approvals/:id/withdraw",
      "GET /v1/approvals",
      "GET /v1/approvals/:id",
      "POST /v1/approvals/:id/withdraw",
    ]);
    expect(routes.filter((route) => /approve|reject|decide/i.test(route))).toEqual([]);
  });
});

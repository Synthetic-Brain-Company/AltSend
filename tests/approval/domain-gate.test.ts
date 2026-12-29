import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Removing a sending domain must go through the approval gate (CLAUDE.md, rule 2, D-098, D-099).
// These tests read the source as text. They need no database. The behavior is tested in
// packages/core/src/domain-setup.db.test.ts.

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

const files = [...sourceFiles(join(root, "apps")), ...sourceFiles(join(root, "packages"))];
const read = (path: string) => readFileSync(path, "utf8");
const rel = (path: string) => path.slice(root.length + 1).replaceAll("\\", "/");
const where = (pattern: RegExp) => files.filter((file) => pattern.test(read(file))).map(rel);

describe("a sending domain can be removed only through the approval gate", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain("packages/core/src/domain-setup.ts");
  });

  it("sets the status removed in one place only", () => {
    expect(where(/status:\s*"removed"/)).toEqual(["packages/core/src/domain-setup.ts"]);
  });

  it("deletes a domain in SES from one place only: the function that calls the gate", () => {
    expect(where(/deleteEmailIdentity\(/).sort()).toEqual([
      "apps/api/src/domain-identity.ts",
      "packages/email/src/ses-identity.ts",
    ]);
    expect(where(/\bses\.remove\(/)).toEqual(["packages/core/src/domain-setup.ts"]);
  });

  it("uses the approval inside removeDomainAs, before it changes anything", () => {
    const source = read(join(root, "packages/core/src/domain-setup.ts"));
    const start = source.indexOf("export async function removeDomainAs");
    const body = source.slice(start);
    expect(start).toBeGreaterThan(0);
    const use = body.indexOf('kind: "domain_change"');
    expect(use).toBeGreaterThan(0);
    expect(body.indexOf("useApproval(")).toBeGreaterThan(0);
    expect(body.indexOf("useApproval(")).toBeLessThan(body.indexOf('status: "removed"'));
    expect(body.indexOf("useApproval(")).toBeLessThan(body.indexOf("ses.remove("));
  });

  it("has one route that removes a domain, and it only asks for the removal", () => {
    const app = read(join(root, "apps/api/src/app.ts"));
    const routes = [...app.matchAll(/app\.(get|post|put|patch|delete|all)\(\s*"([^"]+)"/g)].map(
      (match) => `${match[1]?.toUpperCase()} ${match[2]}`,
    );
    expect(routes.filter((route) => route.includes("/domains")).sort()).toEqual([
      "ALL /v1/domains",
      "DELETE /v1/domains/:id",
      "GET /v1/domains",
      "GET /v1/domains/:id",
      "GET /v1/domains/:id/dns-records",
      "POST /v1/domains",
      "POST /v1/domains/:id/verify",
    ]);
    // The route does not call the decision function, and no door does.
    expect(
      where(/decideApprovalAs/).filter((file) => !file.startsWith("packages/core/src/")),
    ).toEqual([]);
  });

  it("has a write scope for domains and no scope that approves", () => {
    const keys = read(join(root, "packages/core/src/api-keys.ts"));
    const list = keys.slice(keys.indexOf("API_KEY_SCOPES = ["), keys.indexOf("] as const"));
    expect(list).toContain('"domains:write"');
    expect(list).not.toMatch(/approv\w*:(write|decide|approve|reject)/);
  });
});

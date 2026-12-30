import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A key must not be able to free itself, make a stronger key or loosen its own limits (D-100,
// CLAUDE.md, rule 2). These tests read the source as text. They need no database. The behavior is
// tested in packages/core/src/key-control.db.test.ts.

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
const body = (source: string, start: string) => {
  const from = source.indexOf(start);
  expect(from).toBeGreaterThan(0);
  const next = source.indexOf("\nexport ", from + 10);
  return source.slice(from, next === -1 ? undefined : next);
};

describe("key control: only a person can resume a key or change its controls", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain("packages/core/src/key-control.ts");
  });

  it("calls the person-only functions from no door", () => {
    for (const name of ["resumeKeyAs", "updateKeyControlsAs"]) {
      expect(where(new RegExp(`\\b${name}\\(`))).toEqual(["packages/core/src/key-control.ts"]);
    }
    const index = read(join(root, "apps/api/src/index.ts"));
    expect(index).not.toMatch(/resumeKeyAs|updateKeyControlsAs/);
    const app = read(join(root, "apps/api/src/app.ts"));
    expect(app).not.toMatch(/resumeKey|updateKeyControls|deps\.(resume|updateKey)/);
  });

  it("lets only an owner or an admin person run them, and never a key", () => {
    const source = read(join(root, "packages/core/src/key-control.ts"));
    for (const name of [
      "export async function resumeKeyAs",
      "export async function updateKeyControlsAs",
    ]) {
      const text = body(source, name);
      expect(text).toContain('caller.kind !== "person"');
      expect(text).toContain("MANAGER_ROLES");
      expect(text.indexOf("MANAGER_ROLES")).toBeLessThan(text.indexOf("db.transaction"));
    }
    expect(source).toContain('const MANAGER_ROLES: readonly string[] = ["owner", "admin"]');
  });

  it("clears the pause in one place, and changes the approval mode in one place", () => {
    expect(where(/pausedAt:\s*null/)).toEqual(["packages/core/src/key-control.ts"]);
    expect(where(/\.set\(\{[^}]*approvalMode/)).toEqual(["packages/core/src/key-control.ts"]);
    expect(where(/\.set\(\{[^}]*dailyWriteLimit/)).toEqual(["packages/core/src/key-control.ts"]);
  });

  it("has five key routes that change something, and none resumes or sets a limit", () => {
    const app = read(join(root, "apps/api/src/app.ts"));
    const routes = [...app.matchAll(/app\.(get|post|put|patch|delete|all)\(\s*"([^"]+)"/g)].map(
      (match) => `${match[1]?.toUpperCase()} ${match[2]}`,
    );
    expect(routes.filter((route) => route.includes("/keys")).sort()).toEqual([
      "ALL /v1/keys",
      "DELETE /v1/keys/:id",
      "GET /v1/keys",
      "GET /v1/keys/:id",
      // D-118: a key renames a key or moves its stop time closer. It resumes nothing and sets no limit.
      "PATCH /v1/keys/:id",
      "POST /v1/keys",
      "POST /v1/keys/:id/pause",
      // D-117: a key swaps a key for a new one that is no stronger. It resumes nothing and sets no limit.
      "POST /v1/keys/:id/rotate",
    ]);
  });
});

describe("key control: a key cannot make a stronger key", () => {
  const source = read(join(root, "packages/core/src/key-control.ts"));
  const make = body(source, "export async function createKeyAs");

  it("checks the scope, then the limit, before it makes the key", () => {
    expect(make.indexOf('"keys:write"')).toBeGreaterThan(0);
    expect(make.indexOf('"keys:write"')).toBeLessThan(make.indexOf("createApiKey("));
    expect(make.indexOf("checkWriteLimit(")).toBeLessThan(make.indexOf("createApiKey("));
  });

  it("refuses keys:write and scopes that the caller lacks", () => {
    expect(make).toContain('asked.includes("keys:write")');
    expect(make).toContain("caller.scopes.includes");
  });

  it("gives no more freedom than the caller has", () => {
    expect(make).toContain('caller.approvalMode === "blocked"');
    expect(make).toContain("caller.dailyWriteLimit");
  });
});

describe("key control: the kill switch and the limit", () => {
  it("refuses a paused key in the one place that every route authenticates", () => {
    const keys = read(join(root, "packages/core/src/api-keys.ts"));
    const auth = body(keys, "export async function authenticateApiKey");
    expect(auth).toContain("pausedAt");
    expect(auth).toContain('"key_paused"');
  });

  it("does not count or stop a send of mail, so a limit never holds transactional mail", () => {
    for (const file of ["send-transactional.ts", "send-transactional-as.ts"]) {
      expect(read(join(root, "packages/core/src", file))).not.toMatch(
        /checkWriteLimit\(|\.dailyWriteLimit|code: "key_limit_reached"/,
      );
    }
    const source = read(join(root, "packages/core/src/key-control.ts"));
    expect(source).toContain("message.%");
  });

  it("does not stop the two ways to make a key safer", () => {
    const source = read(join(root, "packages/core/src/key-control.ts"));
    expect(body(source, "export async function revokeKeyAs")).not.toContain("checkWriteLimit(");
    expect(body(source, "export async function pauseKeyAs")).not.toContain("checkWriteLimit(");
    expect(source).toContain("'api_key.revoked', 'api_key.paused'");
  });

  it("stops a key that cannot ask for approval before a request is saved", () => {
    const source = read(join(root, "packages/core/src/domain-setup.ts"));
    const text = body(source, "export async function removeDomainAs");
    expect(text).toContain("mayAskApproval(caller)");
    expect(text.indexOf("mayAskApproval(caller)")).toBeLessThan(text.indexOf("openApproval("));
  });
});

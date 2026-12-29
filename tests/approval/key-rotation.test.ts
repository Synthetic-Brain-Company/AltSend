import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Swapping a key for a new one must never give a stronger key, free a paused key or leave a secret
// in a log (D-117, CLAUDE.md, rules 2 and 5). These tests read the source as text. They need no
// database. The behavior is tested in packages/core/src/key-rotation.db.test.ts.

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
const code = (path: string) => read(path).replace(/\/\/.*$/gm, "");
const rel = (path: string) => path.slice(root.length + 1).replaceAll("\\", "/");
const where = (pattern: RegExp) => files.filter((file) => pattern.test(code(file))).map(rel);
const KEY_CONTROL = join(root, "packages/core/src/key-control.ts");
const rotateBody = () => {
  const source = code(KEY_CONTROL);
  const from = source.indexOf("export async function rotateKeyAs");
  expect(from).toBeGreaterThan(0);
  const next = source.indexOf("\nexport ", from + 10);
  return source.slice(from, next === -1 ? undefined : next);
};

describe("a key swap gives no stronger key", () => {
  it("makes the new key through createKeyAs, so the same rules apply, and never inserts a key itself", () => {
    const rotate = rotateBody();
    expect(rotate).toContain("createKeyAs(db, caller, {");
    expect(rotate).not.toMatch(/createApiKey\(|\.insert\(apiKeys\)/);
    // The new key gets the scopes and controls of the old one, and nothing the caller adds.
    expect(rotate).toContain("name: old.name");
    expect(rotate).toContain("approvalMode: old.approvalMode");
    expect(rotate).toContain("dailyWriteLimit: old.dailyWriteLimit");
    expect(rotate).toContain("old.scopes.filter(");
  });

  it("checks the scope, the ID shape, the time and the state of the old key before it makes a key", () => {
    const rotate = rotateBody();
    const made = rotate.indexOf("createKeyAs(db, caller, {");
    for (const needle of [
      'includes("keys:write")',
      "KEY_ID.test(",
      "until.getTime() <= now.getTime()",
      "old.revokedAt !== null",
      "old.pausedAt !== null",
    ]) {
      expect(rotate.indexOf(needle), needle).toBeGreaterThan(-1);
      expect(rotate.indexOf(needle), needle).toBeLessThan(made);
    }
    expect(rotate.indexOf('includes("keys:write")')).toBeLessThan(rotate.indexOf("KEY_ID.test("));
  });

  it("reads the old key inside the account, and changes it inside the account", () => {
    const rotate = rotateBody();
    expect(rotate.match(/eq\(apiKeys\.accountId, accountId\)/g)?.length).toBeGreaterThanOrEqual(2);
    expect(rotate).toContain("eq(apiKeys.id, old.id)");
  });

  it("stops the old key by revoking it, or by setting a time that only moves closer", () => {
    const rotate = rotateBody();
    expect(rotate).toContain("revokeApiKey(db, {");
    expect(rotate).toContain("old.expiresAt < until ? old.expiresAt : until");
    expect(rotate.match(/\.update\(apiKeys\)/g)).toHaveLength(1);
    expect(rotate).toMatch(/\.set\(\{ expiresAt: stopAt \}\)/);
    // It sets nothing else on a key: not the pause, the scopes, the mode or the limit.
    expect([...rotate.matchAll(/\.set\(\{[^}]*\}\)/g)].map((match) => match[0])).toEqual([
      ".set({ expiresAt: stopAt })",
    ]);
  });

  it("sets an expiry in one place only, and logs it by key ID with no secret", () => {
    expect(where(/\.set\(\{[^}]*expiresAt/)).toEqual(["packages/core/src/key-control.ts"]);
    const rotate = rotateBody();
    const log = rotate.slice(rotate.indexOf(".insert(activityLogEntries)"));
    expect(log).toContain('action: "api_key.expiry_set"');
    expect(log).toContain('actorType: "key"');
    expect(log).toContain("targetId: old.id");
    expect(log).not.toMatch(/secret|keyHash|last4/);
  });

  it("is called from the API door only, and by no Worker", () => {
    expect(where(/\brotateKeyAs\(/)).toEqual([
      "apps/api/src/index.ts",
      "packages/core/src/key-control.ts",
    ]);
    for (const file of ["apps/pipeline/src/index.ts", "apps/edge/src/index.ts"]) {
      expect(code(join(root, file)), file).not.toMatch(/rotateKey/);
    }
  });

  it("has a route that needs keys:write, reads no Idempotency-Key, and shows the secret once", () => {
    const app = code(join(root, "apps/api/src/app.ts"));
    const start = app.indexOf('app.post("/v1/keys/:id/rotate"');
    expect(start).toBeGreaterThan(-1);
    const route = app.slice(start, app.indexOf("\n  });\n", start));
    expect(route).toContain('includes("keys:write")');
    expect(route).toContain("deps.rotateKey(");
    expect(route).not.toMatch(/idempotency/i);
    expect(route).toContain("key: rotated.key,");
    expect(route).toContain("201");
  });
});

describe("a key that has expired is refused", () => {
  it("is refused before the caller is built, on every route", () => {
    const source = code(join(root, "packages/core/src/api-keys.ts"));
    const from = source.indexOf("export async function authenticateApiKey");
    const text = source.slice(from);
    expect(text).toContain("expiresAt: apiKeys.expiresAt");
    const expired = text.indexOf('"key_expired"');
    expect(expired).toBeGreaterThan(-1);
    expect(expired).toBeLessThan(text.indexOf("ok: true"));
    expect(text).toMatch(/row\.expiresAt\.getTime\(\) <= Date\.now\(\)/);
  });

  it("has the column, and the error code with its status", () => {
    expect(code(join(root, "packages/db/src/schema.ts"))).toContain(
      'expiresAt: timestamp("expires_at", { withTimezone: true })',
    );
    expect(code(join(root, "apps/api/src/errors.ts"))).toContain("key_expired: 401");
  });
});

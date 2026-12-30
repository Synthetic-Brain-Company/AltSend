import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A key can rename a key and move its stop time closer, and nothing more (D-118, CLAUDE.md, rule
// 2). It must never loosen a limit, resume a key or give a key a longer life. These tests read the
// source as text. They need no database. The behavior is tested in
// packages/core/src/key-settings.db.test.ts.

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
const API_KEYS = join(root, "packages/core/src/api-keys.ts");
const APP = join(root, "apps/api/src/app.ts");

const bodyOf = (path: string, start: string) => {
  const source = code(path);
  const from = source.indexOf(start);
  expect(from, start).toBeGreaterThan(0);
  const next = source.indexOf("\nexport ", from + 10);
  return source.slice(from, next === -1 ? undefined : next);
};
const changeBody = () => bodyOf(KEY_CONTROL, "export async function changeKeyAs");
const createBody = () => bodyOf(KEY_CONTROL, "export async function createKeyAs");

describe("a key that changes a key can only make it safer", () => {
  it("checks the scope, the ID shape and the daily limit before it writes anything", () => {
    const change = changeBody();
    const write = change.indexOf("db.transaction(");
    expect(write).toBeGreaterThan(0);
    for (const needle of [
      'includes("keys:write")',
      "KEY_ID.test(",
      "checkWriteLimit(db, caller)",
      "NAME_MAX_LENGTH",
      "until.getTime() <= now.getTime()",
      "before.revokedAt !== null",
    ]) {
      expect(change.indexOf(needle), needle).toBeGreaterThan(-1);
      expect(change.indexOf(needle), needle).toBeLessThan(write);
    }
  });

  it("writes only the name and the stop time, and never a scope, a limit, a mode, a pause or a hash", () => {
    const change = changeBody();
    const sets = [...change.matchAll(/\.set\(\{([^}]*)\}\)/g)].map((match) => match[1]?.trim());
    expect(sets).toEqual(["name", "expiresAt: until"]);
  });

  it("moves the stop time only closer, in the check and again in the update", () => {
    const change = changeBody();
    expect(change).toContain("until > before.expiresAt");
    expect(change).toContain('"invalid_key_expiry"');
    expect(change).toMatch(/\$\{apiKeys\.expiresAt\} > \$\{until\.toISOString\(\)\}::timestamptz/);
    // Every update is for a key that works: a revoked key is never changed.
    const updates = change.split(".update(apiKeys)").slice(1);
    expect(updates).toHaveLength(2);
    for (const update of updates) {
      expect(update.slice(0, update.indexOf(".returning("))).toContain("isNull(apiKeys.revokedAt)");
    }
  });

  it("scopes every read and write by the account of the caller", () => {
    const change = changeBody();
    expect(change).toContain("readKey(db, accountId, input.keyId)");
    for (const update of change.split(".update(apiKeys)").slice(1)) {
      expect(update.slice(0, update.indexOf(".returning("))).toContain(
        "eq(apiKeys.accountId, accountId)",
      );
    }
  });

  it("logs each change by the key that made it, in the same transaction", () => {
    const change = changeBody();
    const inserts = change.split(".insert(activityLogEntries)").slice(1);
    expect(inserts).toHaveLength(2);
    expect(change).toContain('action: "api_key.renamed"');
    expect(change).toContain('action: "api_key.expiry_set"');
    for (const insert of inserts) {
      expect(insert.slice(0, 300)).toContain('actorType: "key"');
      expect(insert.slice(0, 300)).toContain("actorId: caller.keyId");
    }
    const transaction = change.slice(change.indexOf("db.transaction("));
    expect(transaction.indexOf(".insert(activityLogEntries)")).toBeGreaterThan(0);
  });

  it("is a person's job to change a limit: no key route and no key function sets one", () => {
    expect(where(/\.set\(\{[^}]*approvalMode/)).toEqual(["packages/core/src/key-control.ts"]);
    expect(where(/\.set\(\{[^}]*dailyWriteLimit/)).toEqual(["packages/core/src/key-control.ts"]);
    const source = code(KEY_CONTROL);
    const person = source.slice(source.indexOf("export async function updateKeyControlsAs"));
    expect(person).toContain('caller.kind !== "person"');
    // Only the two functions that were made for it write a stop time.
    expect(where(/\.set\(\{[^}]*expiresAt/)).toEqual(["packages/core/src/key-control.ts"]);
    expect([...code(KEY_CONTROL).matchAll(/\.set\(\{[^}]*expiresAt/g)]).toHaveLength(2);
  });
});

describe("a key cannot make a key that lives longer than itself", () => {
  it("refuses a stop time that has passed, and a missing or later time from a caller that stops", () => {
    const make = createBody();
    const made = make.indexOf("createApiKey(db,");
    expect(make.indexOf("expiresAt.getTime() <= Date.now()")).toBeGreaterThan(0);
    expect(make.indexOf("expiresAt.getTime() <= Date.now()")).toBeLessThan(made);
    expect(make).toContain("caller.expiresAt");
    expect(make).toContain("expiresAt === undefined");
    expect(make).toContain("expiresAt.getTime() > callerStops.getTime()");
    expect(make.indexOf("callerStops")).toBeLessThan(made);
    expect(make).toContain('"invalid_key_expiry"');
  });

  it("passes the stop time on, and gives a swapped key the stop time of the caller", () => {
    expect(createBody()).toMatch(/createApiKey\(db, \{[\s\S]*?expiresAt,\s*\}\)/);
    const rotate = bodyOf(KEY_CONTROL, "export async function rotateKeyAs");
    expect(rotate).toContain("expiresAt: caller.expiresAt ?? undefined");
  });

  it("hands the stop time of a key to its caller in the one place that every route authenticates", () => {
    const auth = bodyOf(API_KEYS, "export async function authenticateApiKey");
    expect(auth).toContain("expiresAt: row.expiresAt,");
    expect(auth.indexOf('"key_expired"')).toBeGreaterThan(0);
  });

  it("saves the stop time of a new key in one place", () => {
    expect(where(/\.insert\(apiKeys\)/)).toEqual(["packages/core/src/api-keys.ts"]);
    expect(bodyOf(API_KEYS, "export async function createApiKey")).toContain("expiresAt,");
  });
});

describe("the key routes", () => {
  const app = code(APP);
  const routeBody = (path: string) => {
    const from = app.indexOf(path);
    expect(from, path).toBeGreaterThan(0);
    const next = app.indexOf("\n  app.", from + 10);
    return app.slice(from, next === -1 ? undefined : next);
  };

  it("checks the scope and the ID before it reads the body of PATCH /v1/keys/{id}", () => {
    const route = routeBody('app.patch("/v1/keys/:id"');
    expect(route.indexOf('"keys:write"')).toBeGreaterThan(0);
    expect(route.indexOf('"keys:write"')).toBeLessThan(route.indexOf("readJsonBody("));
    expect(route.indexOf("KEY_ID.test(id)")).toBeLessThan(route.indexOf("readJsonBody("));
    expect(route).toContain("changeKeySchema");
    expect(route).toContain("deps.changeKey(auth.caller");
  });

  it("takes only a name and a stop time, and no null stop time", () => {
    const schema = app.slice(app.indexOf("const changeKeySchema"));
    const end = schema.indexOf("});");
    const text = schema.slice(0, end);
    expect(text).toContain(
      "z\n  .strictObject({ name: z.string().optional(), expiresAt: queryTime.optional() })",
    );
    expect(text).not.toMatch(/nullable|approvalMode|dailyWriteLimit|scopes/);
  });

  it("takes the stop time of a new key as a UTC time, not null", () => {
    const create = app.slice(
      app.indexOf("const createKeySchema"),
      app.indexOf("const changeKeySchema"),
    );
    expect(create).toContain("expiresAt: queryTime.optional()");
    expect(create).not.toMatch(/expiresAt[^\n]*nullable/);
  });

  it("is called from nowhere but the route, the Worker and core", () => {
    expect(where(/changeKeyAs/)).toEqual([
      "apps/api/src/index.ts",
      "packages/core/src/index.ts",
      "packages/core/src/key-control.ts",
    ]);
    expect(where(/deps\.changeKey\(/)).toEqual(["apps/api/src/app.ts"]);
  });
});

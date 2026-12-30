import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The details of a contact (D-124): first name, last name and custom fields. Only three places
// write them, and no log line or activity entry holds a value. These tests read the source as
// text. They need no database. The behavior is tested in
// packages/core/src/contact-details.db.test.ts.

const root = join(import.meta.dirname, "..", "..");

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === ".wrangler") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path));
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith(".d.ts")) {
      files.push(path);
    }
  }
  return files;
}

const files = [...sourceFiles(join(root, "apps")), ...sourceFiles(join(root, "packages"))];
// The comments are cut out, so a sentence cannot make a check pass or fail.
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
const read = (path: string) => strip(readFileSync(path, "utf8"));
const rel = (path: string) => path.slice(root.length + 1).replaceAll("\\", "/");
const where = (pattern: RegExp) => files.filter((file) => pattern.test(read(file))).map(rel);
const text = (path: string) => strip(readFileSync(join(root, path), "utf8"));

describe("the details of a contact are written in three places", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain("packages/core/src/contact-update.ts");
  });

  it("changes a detail of a contact that exists only in contact-update.ts", () => {
    expect(where(/\.set\(\{[^}]*\b(firstName|lastName|attributes)\b/)).toEqual([
      "packages/core/src/contact-update.ts",
    ]);
  });

  it("makes a contact with details only in the upsert and the import", () => {
    expect(where(/newContactColumns\(/)).toEqual([
      "packages/core/src/contact-changes.ts",
      "packages/core/src/contact-details.ts",
      "packages/core/src/upsert-contact.ts",
    ]);
  });

  it("checks the details before it writes them, in all three places", () => {
    expect(where(/checkContactDetails\(/)).toEqual([
      "packages/core/src/contact-changes.ts",
      "packages/core/src/contact-details.ts",
      "packages/core/src/contact-update.ts",
      "packages/core/src/upsert-contact.ts",
    ]);
  });

  it("changes a contact only inside its account, with a lock, so two calls cannot lose a field", () => {
    const update = text("packages/core/src/contact-update.ts");
    expect(update).toMatch(/\.for\("update"\)/);
    expect(update).toMatch(/eq\(contacts\.accountId, accountId\)/);
  });
});

describe("a detail is never in a log", () => {
  const writers = [
    "packages/core/src/contact-update.ts",
    "packages/core/src/upsert-contact.ts",
    "packages/core/src/contact-changes.ts",
    "packages/core/src/contact-details.ts",
  ];

  it("writes the activity entry with the contact ID only", () => {
    const update = text("packages/core/src/contact-update.ts");
    const entry = update.slice(
      update.indexOf("contact.updated") - 200,
      update.indexOf("contact.updated") + 300,
    );
    expect(entry).toContain("targetId");
    expect(entry).not.toMatch(/firstName|lastName|attributes|details|metadata/);
  });

  it("does not print anything", () => {
    for (const path of writers) expect(text(path), path).not.toMatch(/console\./);
  });

  it("does not put a value in an error message", () => {
    const checks = text("packages/core/src/contact-details.ts");
    // The messages are plain text. A template may hold a limit, and the name of a field that
    // passed its check, in the `field` of an error.
    expect(checks.match(/\bbad\(/g)?.length).toBeGreaterThanOrEqual(4);
    const holes = checks.match(/\$\{[^}]*\}/g) ?? [];
    expect(holes.length).toBeGreaterThan(0);
    for (const hole of holes) expect(hole).toMatch(/^\$\{(MAX_[A-Z_]+|key)\}$/);
  });
});

describe("the routes", () => {
  it("has one route for a change, behind the contacts:write scope", () => {
    const app = text("apps/api/src/app.ts");
    const start = app.indexOf('app.patch("/v1/contacts/:id"');
    expect(start).toBeGreaterThan(0);
    const route = app.slice(start, app.indexOf("\n  });", start));
    expect(route).toContain('"contacts:write"');
    expect(route).toContain("deps.changeContactDetails(");
    expect(route).toContain("CONTACT_ID.test(id)");
    expect(app.match(/app\.patch\("\/v1\/contacts\/:id"/g)).toHaveLength(1);
  });

  it("does not let a change of details touch the address or the consent", () => {
    const app = text("apps/api/src/app.ts");
    const schema = app.slice(
      app.indexOf("export const changeContactSchema"),
      app.indexOf("// A time in a query"),
    );
    expect(schema).toContain("strictObject(contactDetailsShape)");
    const shape = app.slice(
      app.indexOf("const contactDetailsShape"),
      app.indexOf("export const importContactsSchema"),
    );
    expect(shape).not.toMatch(/email|subscribe|consent|status/i);
  });
});

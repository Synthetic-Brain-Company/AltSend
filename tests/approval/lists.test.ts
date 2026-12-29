import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A list must not be deleted without a person (D-103, CLAUDE.md, rule 2). A list holds no consent,
// so putting a contact on one must not change a status. These tests read the source as text. They
// need no database. The behavior is tested in packages/core/src/lists.db.test.ts.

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
const LISTS = "packages/core/src/lists.ts";
const source = () => read(join(root, LISTS));
const part = (name: string) => {
  const text = source();
  return text.slice(text.indexOf(`export async function ${name}`));
};

describe("a list is deleted only after a person approved", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain(LISTS);
  });

  it("deletes a list in one place only, and only after it used an approval", () => {
    expect(where(/\.delete\(lists\)/)).toEqual([LISTS]);
    const text = part("deleteListAs");
    expect(text.indexOf("useApproval(")).toBeGreaterThan(0);
    expect(text.indexOf("useApproval(")).toBeLessThan(text.indexOf(".delete(lists)"));
    // The links go first, in the same step, so no link points at a list that is gone.
    expect(text.indexOf(".delete(listMembers)")).toBeGreaterThan(0);
    expect(text.indexOf(".delete(listMembers)")).toBeLessThan(text.indexOf(".delete(lists)"));
  });

  it("opens the request in one place, for the kind delete_data, and a key in the mode blocked cannot ask", () => {
    expect(where(/subjectType:\s*"list"/)).toEqual([LISTS]);
    const text = part("deleteListAs");
    expect(text).toMatch(/kind:\s*"delete_data"/);
    expect(text.indexOf("mayAskApproval(caller)")).toBeGreaterThan(0);
    expect(text.indexOf("mayAskApproval(caller)")).toBeLessThan(text.indexOf("openApproval("));
    expect(text.indexOf("checkWriteLimit(")).toBeLessThan(text.indexOf("openApproval("));
  });

  it("has no route that deletes a list or decides an approval around the gate", () => {
    const app = read(join(root, "apps/api/src/app.ts"));
    const deletes = app.match(/app\.delete\("\/v1\/lists[^"]*"/g) ?? [];
    expect(deletes).toEqual([
      'app.delete("/v1/lists/:id"',
      'app.delete("/v1/lists/:id/contacts/:contactId"',
    ]);
    const route = app.slice(app.indexOf('app.delete("/v1/lists/:id"'));
    const end = route.indexOf('app.post("/v1/lists/:id/contacts"');
    expect(route.slice(0, end)).toContain("deps.deleteList(");
    expect(route.slice(0, end)).not.toMatch(/decideApproval|useApproval|\.delete\(lists\)/);
  });
});

describe("a list holds no consent", () => {
  it("does not change a contact status or write a consent when it adds or removes a contact", () => {
    const text = source();
    expect(text).not.toMatch(/\.set\([^)]*subscriptionStatus/s);
    expect(text).not.toMatch(/\.values\([^)]*subscriptionStatus/s);
    expect(text).not.toMatch(/\.insert\(consents\)/);
    expect(text).not.toMatch(/\.update\(contacts\)/);
    expect(text).not.toMatch(/\.insert\(suppressions\)|\.delete\(suppressions\)/);
  });

  it("is never read by the send code, which still checks the opt-in on its own", () => {
    // Only the broadcast draft code, the import and the contact list read list members, and none of
    // them sends. The contact list only narrows a read, with the list filter (D-112).
    const readers = where(/listMembers/).filter(
      (file) => !file.startsWith("packages/db/") && !file.endsWith("index.ts"),
    );
    expect(readers.sort()).toEqual([
      "packages/core/src/broadcasts.ts",
      "packages/core/src/contact-changes.ts",
      LISTS,
      "packages/core/src/read-contacts.ts",
    ]);
  });
});

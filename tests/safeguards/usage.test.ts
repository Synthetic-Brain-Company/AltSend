import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Usage is a number to show. It must never hold, delay or block an email (D-104, CLAUDE.md, rule
// 3: a transactional email is never held by a limit). These tests read the source as text. They
// need no database. The numbers are tested in packages/core/src/usage.db.test.ts.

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

describe("usage never holds an email", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain("packages/core/src/usage.ts");
  });

  it("is read only by the usage route, and by no code that sends", () => {
    // `usage.ts` is imported by the core index (a re-export) and by nothing else in core.
    expect(where(/from "\.\/usage\.js"/).sort()).toEqual(["packages/core/src/index.ts"]);
    // The settings reader is used by the Worker entry file only, and the number never leaves it.
    expect(where(/ACTIVE_CONTACTS_LIMIT/).sort()).toEqual([
      "apps/api/src/index.ts",
      "apps/api/src/usage-settings.ts",
    ]);
    // The queue Worker and the SES event Worker never read usage or its limit.
    for (const file of files.map(rel)) {
      if (file.startsWith("apps/pipeline/") || file.startsWith("apps/edge/")) {
        expect(read(join(root, file)), file).not.toMatch(
          /getUsageAs|activeContactsLimit|usage\.js/,
        );
      }
    }
  });

  it("does not write anything: the usage code only reads", () => {
    const text = read(join(root, "packages/core/src/usage.ts"));
    expect(text).not.toMatch(/\.(insert|update|delete)\(/);
    expect(text).not.toMatch(/\.transaction\(/);
    expect(text).not.toMatch(/openApproval|useApproval|checkWriteLimit/);
  });

  it("sends nothing and checks no limit when it sends: the send code does not know about usage", () => {
    for (const name of [
      "packages/core/src/send-transactional.ts",
      "packages/core/src/broadcasts.ts",
      "packages/core/src/key-control.ts",
    ]) {
      expect(read(join(root, name)), name).not.toMatch(/usage|activeContacts|overLimit/i);
    }
  });
});

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Address control (D-108). A key can block an address and unsubscribe a contact. It can never
// remove a block: nothing re-adds a suppressed address (CLAUDE.md, rule 4). These tests read the
// source as text. They need no database. The behavior is tested in
// packages/core/src/address-control.db.test.ts.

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
const read = (path: string) => readFileSync(path, "utf8");
const rel = (path: string) => path.slice(root.length + 1).replaceAll("\\", "/");
const where = (pattern: RegExp) => files.filter((file) => pattern.test(read(file))).map(rel);
const text = (path: string) => read(join(root, path));

describe("address control only adds blocks", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain("packages/core/src/address-control.ts");
  });

  it("has no code anywhere that deletes a suppression", () => {
    expect(where(/\.delete\(\s*suppressions\s*\)/)).toEqual([]);
  });

  it("has no route that removes a suppression", () => {
    const app = text("apps/api/src/app.ts");
    const routes = [...app.matchAll(/app\.(get|post|put|patch|delete|all)\(\s*"([^"]+)"/g)].map(
      (match) => `${match[1]?.toUpperCase()} ${match[2]}`,
    );
    expect(routes.filter((route) => /suppression/.test(route)).sort()).toEqual([
      "ALL /v1/suppressions",
      "GET /v1/suppressions",
      "GET /v1/suppressions/:id",
      "POST /v1/suppressions",
      "POST /v1/suppressions/import",
    ]);
    expect(routes.filter((route) => /unsubscribe/.test(route)).sort()).toEqual([
      "POST /v1/contacts/:id/unsubscribe",
      "POST /v1/contacts/unsubscribe",
    ]);
  });

  it("blocks with the reason manual, and unsubscribes with the reason unsubscribe", () => {
    const source = text("packages/core/src/address-control.ts");
    const block = source.slice(
      source.indexOf("export async function blockAddressAs"),
      source.indexOf("export type UnsubscribeContactResult"),
    );
    const unsubscribe = source.slice(source.indexOf("export async function unsubscribeContactAs"));
    expect(block).toContain('reason: "manual"');
    expect(block).not.toContain('"unsubscribe"');
    expect(unsubscribe).toContain('reason: "unsubscribe"');
    expect(unsubscribe).not.toContain('"manual"');
  });

  it("goes through suppressAddress, and writes to no table itself", () => {
    const source = text("packages/core/src/address-control.ts");
    expect(source.match(/suppressAddress\(/g)).toHaveLength(2);
    expect(source).not.toMatch(/\.(insert|update|delete)\(/);
    expect(source).not.toMatch(/\.transaction\(/);
  });

  it("checks the scope first and the write limit second, in both functions", () => {
    const source = text("packages/core/src/address-control.ts");
    for (const name of ["blockAddressAs", "unsubscribeContactAs"]) {
      const body = source.slice(source.indexOf(`export async function ${name}`));
      const end = body.indexOf("suppressAddress(");
      const head = body.slice(0, end);
      expect(head.indexOf('"contacts:write"')).toBeGreaterThan(-1);
      expect(head.indexOf('"contacts:write"')).toBeLessThan(head.indexOf("checkWriteLimit"));
    }
  });

  it("scopes the contact lookup to the account of the key", () => {
    const source = text("packages/core/src/address-control.ts");
    const unsubscribe = source.slice(source.indexOf("export async function unsubscribeContactAs"));
    expect(unsubscribe).toMatch(/eq\(contacts\.accountId, caller\.accountId\)/);
  });

  it("never sends, queues or approves anything", () => {
    const source = text("packages/core/src/address-control.ts");
    expect(source).not.toMatch(/enqueue|sendTransactional|openApproval|useApproval|deliver/i);
  });

  it("calls the two functions from the API door only", () => {
    const callers = where(/\b(blockAddressAs|unsubscribeContactAs)\b/).filter(
      (file) => !file.startsWith("packages/core/src/address-control"),
    );
    expect(callers.sort()).toEqual(["apps/api/src/index.ts", "packages/core/src/index.ts"]);
  });
});

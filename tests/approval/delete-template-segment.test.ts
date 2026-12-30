import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A template or a segment must not be deleted without a person (D-129, CLAUDE.md, rule 2). These
// tests read the source as text. They need no database. The behavior is tested in
// packages/core/src/delete-template-segment.db.test.ts.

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
// The comments are cut out, so a sentence cannot make a check pass or fail.
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
const read = (path: string) => strip(readFileSync(path, "utf8"));
const rel = (path: string) => path.slice(root.length + 1).replaceAll("\\", "/");
const where = (pattern: RegExp) => files.filter((file) => pattern.test(read(file))).map(rel);
const FILE = "packages/core/src/delete-template-segment.ts";
const source = () => strip(readFileSync(join(root, FILE), "utf8"));
const part = (name: string) => {
  const text = source();
  const start = text.indexOf(`export async function ${name}`);
  const next = text.indexOf("\nexport async function ", start + 1);
  return text.slice(start, next === -1 ? undefined : next);
};
const app = () => strip(readFileSync(join(root, "apps/api/src/app.ts"), "utf8"));

describe.each([
  ["template", "deleteTemplateAs", "templates", "tpl"],
  ["segment", "deleteSegmentAs", "segments", "seg"],
] as const)("a %s is deleted only after a person approved", (name, fn, table, _prefix) => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain(FILE);
  });

  it(`deletes ${table} in one place only, and only after it used an approval`, () => {
    expect(where(new RegExp(`\\.delete\\(${table}\\)`))).toEqual([FILE]);
    const text = part(fn);
    expect(text.indexOf("useApproval(")).toBeGreaterThan(0);
    expect(text.indexOf("useApproval(")).toBeLessThan(text.indexOf(`.delete(${table})`));
    // The delete and its log entry are in the same transaction as the approval.
    expect(text.indexOf("db.transaction(")).toBeLessThan(text.indexOf("useApproval("));
    expect(text.indexOf(`.delete(${table})`)).toBeLessThan(text.indexOf("activityLogEntries"));
  });

  it("opens the request in one place, for the kind delete_data, and a key in the mode blocked cannot ask", () => {
    expect(where(new RegExp(`subjectType:\\s*"${name}"`))).toEqual([FILE]);
    const text = part(fn);
    expect(text).toMatch(/kind:\s*"delete_data"/);
    expect(text.indexOf("mayAskApproval(caller)")).toBeGreaterThan(0);
    expect(text.indexOf("mayAskApproval(caller)")).toBeLessThan(text.indexOf("openApproval("));
    expect(text.indexOf("checkWriteLimit(")).toBeLessThan(text.indexOf("openApproval("));
    expect(text.indexOf("checkWriteLimit(")).toBeLessThan(text.indexOf("useApproval("));
  });

  it("checks the scope before anything else, and the account in every query", () => {
    const text = part(fn);
    expect(text.indexOf(`caller.scopes.includes("${table}:write")`)).toBeGreaterThan(0);
    expect(text.indexOf(`caller.scopes.includes("${table}:write")`)).toBeLessThan(
      text.indexOf("checkWriteLimit("),
    );
    // Every read and delete of the table in this file names the account.
    const queries =
      source().match(new RegExp(`\\.(from|delete)\\(${table}\\)[\\s\\S]*?\\)\\)`, "g")) ?? [];
    expect(queries.length).toBeGreaterThanOrEqual(2);
    for (const query of queries) {
      expect(query).toContain(`eq(${table}.accountId, accountId)`);
    }
  });

  it("logs the delete by ID, and writes no name, no words and no address", () => {
    const text = part(fn);
    expect(text).toMatch(new RegExp(`action:\\s*"${name}\\.deleted"`));
    expect(text).not.toMatch(/console\./);
    const log = text.slice(text.indexOf(".insert(activityLogEntries)"));
    expect(log.slice(0, log.indexOf("});"))).not.toMatch(/name|subject|bodyText|bodyHtml|email/i);
  });

  it("has one delete route, which only calls core", () => {
    const routes = app();
    expect(routes.match(new RegExp(`app\\.delete\\("/v1/${table}[^"]*"`, "g"))).toEqual([
      `app.delete("/v1/${table}/:id"`,
    ]);
    const start = routes.indexOf(`app.delete("/v1/${table}/:id"`);
    const route = routes.slice(start + 10, routes.indexOf("\n  });", start));
    expect(route).toContain(`deps.${fn.replace("As", "")}(`);
    expect(route).not.toMatch(/decideApproval|useApproval|openApproval|\.delete\(/);
  });
});

describe("a segment that a broadcast uses is kept", () => {
  it("checks before the person is asked, and again inside the transaction", () => {
    const text = part("deleteSegmentAs");
    const first = text.indexOf("usedByBroadcast(db,");
    const again = text.indexOf("usedByBroadcast(tx,");
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(text.indexOf("openApproval("));
    expect(again).toBeGreaterThan(text.indexOf("useApproval("));
    expect(again).toBeLessThan(text.indexOf(".delete(segments)"));
  });
});

describe("a delete here never touches a send", () => {
  it("does not touch the send queue, SES, the pause check or a contact", () => {
    expect(source()).not.toMatch(
      /enqueue|sendRawEmail|takeSlot|streamPauses|messages\b|contacts\b|suppressions|decideApproval/,
    );
  });

  it("is used only by the API door and its facts file, and by no send code", () => {
    const readers = where(/delete-template-segment|deleteTemplateAs|deleteSegmentAs/);
    expect(readers.sort()).toEqual(["apps/api/src/index.ts", FILE, "packages/core/src/index.ts"]);
    const names = where(/\bdeleteTemplate\b|\bdeleteSegment\b/);
    expect(names.sort()).toEqual([
      "apps/api/src/app.ts",
      "apps/api/src/contract/routes.ts",
      "apps/api/src/index.ts",
    ]);
  });
});

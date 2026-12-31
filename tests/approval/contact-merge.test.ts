import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A merge of two contacts must not happen without a person (D-133, CLAUDE.md, rule 2), and it
// must never move an opt-in to another address (rule 4). These tests read the source as text.
// They need no database. The behavior is tested in packages/core/src/contact-merge.db.test.ts.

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
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
const read = (path: string) => strip(readFileSync(path, "utf8"));
const rel = (path: string) => path.slice(root.length + 1).replaceAll("\\", "/");
const where = (pattern: RegExp) => files.filter((file) => pattern.test(read(file))).map(rel);
const CHANGES = "packages/core/src/contact-changes.ts";
const merge = () => {
  const text = read(join(root, CHANGES));
  return text.slice(text.indexOf("export async function mergeContactsAs"));
};

describe("a merge of two contacts needs a person", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain(CHANGES);
    expect(merge().length).toBeGreaterThan(500);
  });

  it("opens the request of a merge in one place, and calls the function from the API door only", () => {
    expect(where(/kind:\s*"merge_data"/)).toEqual([CHANGES]);
    expect(where(/mergeContactsAs\(/).sort()).toEqual([CHANGES, "apps/api/src/index.ts"].sort());
    expect(where(/\.mergeContacts\(|mergeContacts:/).sort()).toEqual(
      ["apps/api/src/app.ts", "apps/api/src/index.ts"].sort(),
    );
    expect(where(/mergeContacts/).filter((file) => /^apps\/(pipeline|edge)\//.test(file))).toEqual(
      [],
    );
  });

  it("changes nothing before it used an approval, and uses it in the same transaction", () => {
    const text = merge();
    const used = text.indexOf("useApproval(");
    expect(used).toBeGreaterThan(0);
    expect(text.indexOf("db.transaction(")).toBeLessThan(used);
    for (const write of [
      "applyDetails(",
      ".insert(listMembers)",
      ".delete(contacts)",
      ".insert(activityLogEntries)",
    ]) {
      expect(text.indexOf(write), write).toBeGreaterThan(used);
    }
    // The first write is after the approval, and the checks are repeated after it.
    expect(text.indexOf("check(tx, true)")).toBeGreaterThan(used);
    expect(text.indexOf("check(tx, true)")).toBeLessThan(text.indexOf("applyDetails("));
  });

  it("checks both scopes and the daily limit, and a key in the mode blocked cannot ask", () => {
    const text = merge();
    expect(text).toContain('"contacts:write", "contacts:delete"');
    expect(text.indexOf('"contacts:delete"')).toBeLessThan(text.indexOf("checkWriteLimit("));
    expect(text.indexOf("mayAskApproval(caller)")).toBeGreaterThan(0);
    expect(text.indexOf("mayAskApproval(caller)")).toBeLessThan(text.indexOf("openApproval("));
    expect(text.indexOf("checkWriteLimit(")).toBeLessThan(text.indexOf("openApproval("));
  });

  it("makes the approval for one pair, so a merge into another contact needs its own", () => {
    const text = merge();
    expect(read(join(root, CHANGES))).toMatch(
      /mergeSubject\s*=\s*\(contactId: string, intoId: string\)\s*=>\s*`\$\{contactId\}\.\$\{intoId\}`/,
    );
    const subjects = text.match(/subjectId:\s*mergeSubject\(contactId, intoId\)/g) ?? [];
    expect(subjects).toHaveLength(2);
    expect(text).not.toMatch(/subjectId:\s*(contactId|intoId)\b/);
  });

  it("never moves an opt-in, an email or a suppression, and never changes the status of the kept contact", () => {
    const text = merge();
    expect(text).toContain("historyOf(");
    expect(text.indexOf("historyOf(")).toBeLessThan(text.indexOf("useApproval("));
    expect(text).not.toMatch(
      /\.(insert|update|delete)\((consents|messages|suppressions|events|approvalRequests)\)/,
    );
    expect(text).not.toMatch(/subscriptionStatus/);
    expect(text).not.toMatch(/\bemail\b/i);
  });

  it("changes the details of the kept contact only through applyDetails, which locks the row", () => {
    const text = merge();
    expect(text).not.toMatch(/\.update\(contacts\)/);
    expect(text).toContain("applyDetails(tx, accountId, { id: intoId }");
    expect(text).toContain('.for("update")');
    expect(read(join(root, "packages/core/src/contact-update.ts"))).toMatch(/\.for\("update"\)/);
  });

  it("holds no address in a request, a summary or the log", () => {
    const text = merge();
    const summary = text.slice(
      text.indexOf("summary:"),
      text.indexOf("});", text.indexOf("summary:")),
    );
    expect(summary).not.toMatch(/email/i);
    const entries = text.slice(text.indexOf(".insert(activityLogEntries)"));
    expect(entries).not.toMatch(/email|firstName|lastName|attributes/i);
  });

  it("has one route, behind both scopes, and it approves nothing", () => {
    const app = read(join(root, "apps/api/src/app.ts"));
    const start = app.indexOf('app.post("/v1/contacts/:id/merge"');
    expect(start).toBeGreaterThan(0);
    const route = app.slice(start, app.indexOf("\n  });", start));
    expect(route).toContain('"contacts:write", "contacts:delete"');
    expect(route).toContain("CONTACT_ID.test(id)");
    expect(route).toContain("deps.mergeContacts(");
    expect(route).not.toMatch(/decideApproval|approve/i);
    expect(route.indexOf('"contacts:delete"')).toBeLessThan(route.indexOf("readJsonBody("));
  });

  it("does not add a scope or a tool: a merge uses the scopes that exist, and no MCP tool", () => {
    const keys = read(join(root, "packages/core/src/api-keys.ts"));
    const list = keys.slice(keys.indexOf("API_KEY_SCOPES = ["), keys.indexOf("] as const"));
    expect(list).not.toMatch(/merge/);
    expect(
      where(/merge_contacts|mergeContacts/).filter((file) => file.startsWith("packages/mcp")),
    ).toEqual([]);
  });
});

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The three account reads only read (D-128). A limit, a plan number or a sending status must
// never hold, delay or block an email, and a transactional email is never held by one (CLAUDE.md,
// rule 3). These tests read the source as text. They need no database. The numbers are tested in
// packages/core/src/account.db.test.ts.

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
// The source without its comments, so a comment cannot hide or fake a match.
const code = (path: string) =>
  read(join(root, path))
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");

describe("the account reads never hold an email", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain("packages/core/src/account.ts");
  });

  it("only reads: no write, no transaction, no approval, no queue, no SES", () => {
    const text = code("packages/core/src/account.ts");
    expect(text).not.toMatch(/\.(insert|update|delete)\(/);
    expect(text).not.toMatch(/\.transaction\(/);
    expect(text).not.toMatch(/openApproval|useApproval|decideApproval|checkWriteLimit/);
    expect(text).not.toMatch(/enqueue|queue|sendEmail|@altsend\/email|\bses\b/i);
    expect(text).not.toMatch(/activityLogEntries/);
  });

  it("is read only by the core index and by nothing that sends", () => {
    expect(where(/from "\.\/account\.js"/).sort()).toEqual(["packages/core/src/index.ts"]);
    for (const file of files.map(rel)) {
      if (file.startsWith("apps/pipeline/") || file.startsWith("apps/edge/")) {
        expect(read(join(root, file)), file).not.toMatch(
          /getAccountAs|getLimitsAs|getSendingAs|account\.js/,
        );
      }
    }
  });

  it("is not known to the code that sends", () => {
    for (const name of [
      "packages/core/src/send-transactional.ts",
      "packages/core/src/send-transactional-as.ts",
      "packages/core/src/deliver-message.ts",
      "packages/core/src/deliver-marketing.ts",
      "packages/core/src/broadcast-send.ts",
    ]) {
      expect(read(join(root, name)), name).not.toMatch(
        /getAccountAs|getLimitsAs|getSendingAs|account\.js|account:read/,
      );
    }
  });

  it("gives the three routes one scope, and never reads the account from the request", () => {
    const app = read(join(root, "apps/api/src/app.ts"));
    for (const path of ["/v1/account", "/v1/account/limits", "/v1/account/sending"]) {
      const start = app.indexOf(`app.get("${path}"`);
      expect(start, path).toBeGreaterThan(-1);
      const slice = app.slice(start, app.indexOf("\n  });", start));
      expect(slice).toContain('scopes.includes("account:read")');
      expect(slice).not.toMatch(/req\.param|req\.query|json\(\)|readJsonBody/);
    }
  });

  it("shares the count of changes with the daily limit, so the two cannot disagree", () => {
    expect(code("packages/core/src/key-control.ts")).toMatch(
      /export async function countChangesToday/,
    );
    expect(code("packages/core/src/account.ts")).toContain("countChangesToday(db, caller");
    // The limit check uses the same count.
    const key = code("packages/core/src/key-control.ts");
    const check = key.slice(key.indexOf("export async function checkWriteLimit"));
    expect(check.slice(0, check.indexOf("export async function countChangesToday"))).toContain(
      "countChangesToday(db, caller, now)",
    );
  });
});

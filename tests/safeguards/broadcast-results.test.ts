import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Results and the end of a broadcast (D-107). The results route only reads. The status `sent` is
// set in one place, by the delivery job and the sweep, and by no route. These tests read the source
// as text. They need no database. The behavior is tested in
// packages/core/src/broadcast-results.db.test.ts.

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
const text = (path: string) => read(join(root, path));

describe("the results of a broadcast only read", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain("packages/core/src/broadcast-results.ts");
  });

  it("has a read function with no write, no approval and no limit check", () => {
    const source = text("packages/core/src/broadcast-results.ts");
    const reader = source.slice(source.indexOf("export async function getBroadcastResultsAs"));
    expect(reader).not.toMatch(/\.(insert|update|delete)\(/);
    expect(reader).not.toMatch(/\.transaction\(/);
    expect(reader).not.toMatch(/openApproval|useApproval|checkWriteLimit|activityLogEntries/);
    expect(reader).toMatch(/caller\.scopes\.includes\("broadcasts:read"\)/);
    // Every query is scoped to the account of the key.
    expect(reader.match(/eq\((broadcasts|messages)\.accountId, caller\.accountId\)/g)).toHaveLength(
      2,
    );
  });

  it("is a GET route and no other method answers on it", () => {
    const app = text("apps/api/src/app.ts");
    expect(app).toMatch(/app\.get\("\/v1\/broadcasts\/:id\/results"/);
    expect(app).not.toMatch(/app\.(post|put|patch|delete|all)\("\/v1\/broadcasts\/:id\/results"/);
    expect(app.match(/\/v1\/broadcasts\/:id\/results/g)).toHaveLength(1);
  });
});

describe("a broadcast turns sent in one place", () => {
  it("sets the status sent only in the results code", () => {
    expect(where(/\.update\(broadcasts\)\s*\.set\(\{\s*status: "sent"/)).toEqual([
      "packages/core/src/broadcast-results.ts",
    ]);
  });

  it("moves only a broadcast that is sending, and only when no email is queued", () => {
    const source = text("packages/core/src/broadcast-results.ts");
    const finish = source.slice(
      source.indexOf("export async function finishBroadcastOfMessage"),
      source.indexOf("export async function finishBroadcastsOfMessages"),
    );
    expect(finish).toMatch(/eq\(broadcasts\.status, "sending"\)/);
    expect(finish).toMatch(/q\.status = 'queued'/);
    expect(finish).toMatch(/eq\(broadcasts\.accountId, accountId\)/);
    expect(finish).toMatch(/m\.account_id = \$\{accountId\}/);
    expect(finish).not.toMatch(/openApproval|useApproval|enqueue|SES|sendRaw/);
  });

  it("is called by the marketing delivery job and the marketing sweep only", () => {
    expect(where(/finishBroadcastsOfMessages?\(|finishBroadcastOfMessage\(/).sort()).toEqual([
      "packages/core/src/broadcast-results.ts",
      "packages/core/src/deliver-marketing.ts",
      "packages/core/src/sweep-queued.ts",
    ]);
    // No route, no Worker entry file and no transactional code calls it.
    for (const file of files.map(rel)) {
      if (file.startsWith("apps/api/") || file.startsWith("apps/edge/")) {
        expect(text(file), file).not.toMatch(/finishBroadcast/);
      }
    }
    expect(text("packages/core/src/deliver-message.ts")).not.toMatch(/finishBroadcast/);
    expect(text("packages/core/src/send-transactional.ts")).not.toMatch(/finishBroadcast/);
  });

  it("finishes after a swept claim only for the marketing stream", () => {
    const sweep = text("packages/core/src/sweep-queued.ts");
    expect(sweep).toMatch(
      /if \(\(input\.stream \?\? "transactional"\) === "marketing"\) \{\s*await finishBroadcastsOfMessages\(db, failed\);/,
    );
  });

  it("never changes a held email into a finished broadcast: the delivery job finishes only an ended email", () => {
    const source = text("packages/core/src/deliver-marketing.ts");
    expect(source).toMatch(/result\.outcome === "sent"/);
    expect(source).toMatch(/result\.outcome === "failed"/);
    expect(source).toMatch(/result\.reason === "not_queued"/);
    expect(source).not.toMatch(/result\.outcome === "retry"/);
  });
});

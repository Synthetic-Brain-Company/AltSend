import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Pulling back an approved send time (D-130). It only stops a send, so it must never send, arm,
// use or ask for an approval. These tests read the source as text. They need no database. The
// behavior is tested in packages/core/src/broadcast-unschedule.db.test.ts.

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
const BROADCASTS = "packages/core/src/broadcasts.ts";
const text = (path: string) => strip(readFileSync(join(root, path), "utf8"));
const pull = () => {
  const source = text(BROADCASTS);
  const start = source.indexOf("export async function pullBackSendTimeAs");
  expect(start).toBeGreaterThan(0);
  const next = source.indexOf("\nasync function ", start + 1);
  const nextExport = source.indexOf("\nexport ", start + 1);
  const ends = [next, nextExport].filter((index) => index > 0);
  return source.slice(start, Math.min(...ends));
};

describe("pulling back a send time only stops a send", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain(BROADCASTS);
  });

  it("lives in one place, and is called by the API door only", () => {
    expect(where(/pullBackSendTimeAs/).sort()).toEqual([
      "apps/api/src/index.ts",
      BROADCASTS,
      "packages/core/src/index.ts",
    ]);
    expect(where(/deps\.pullBackSendTime\(/)).toEqual(["apps/api/src/app.ts"]);
  });

  it("never sends, arms or asks for an approval", () => {
    const code = pull();
    expect(code).not.toMatch(
      /useApproval|openApproval|decideApproval|saveMessages|insert\(messages\)|enqueue|sendRawEmail|takeSlot|status:\s*"sending"/,
    );
    // The only value that it gives to the column is null, and it never sets a time.
    const values = [...code.matchAll(/scheduleApprovalId:\s*([^\s,})]+)/g)].map((m) => m[1]);
    expect(values).toEqual(["null"]);
    expect(code).not.toMatch(/scheduledFor:/);
  });

  it("checks the scope and the limit first, and then the account in every query", () => {
    const code = pull();
    expect(code.indexOf('caller.scopes.includes("broadcasts:write")')).toBeGreaterThan(0);
    expect(code.indexOf('caller.scopes.includes("broadcasts:write")')).toBeLessThan(
      code.indexOf("checkWriteLimit("),
    );
    expect(code.indexOf("checkWriteLimit(")).toBeLessThan(code.indexOf("db.transaction("));
    const queries = code.match(/\.where\(and\([\s\S]*?\)\)\s*(\.for|\.returning)/g) ?? [];
    expect(queries.length).toBeGreaterThanOrEqual(2);
    for (const query of queries) {
      expect(query).toContain("eq(broadcasts.accountId, accountId)");
    }
  });

  it("locks the row, so the timed job and this call cannot cross", () => {
    const code = pull();
    expect(code).toContain('.for("update")');
    expect(code.indexOf('.for("update")')).toBeLessThan(code.indexOf(".update(broadcasts)"));
  });

  it("makes a new revision with the change, so the old approval can never be used again", () => {
    const code = pull();
    expect(code).toMatch(
      /scheduleApprovalId: null,\s*revision: sql`\$\{broadcasts\.revision\} \+ 1`/,
    );
  });

  it("changes only a draft that is armed, and writes nothing when it is not", () => {
    const code = pull();
    expect(code.indexOf('before.status !== "draft"')).toBeGreaterThan(0);
    expect(code.indexOf('before.status !== "draft"')).toBeLessThan(
      code.indexOf(".update(broadcasts)"),
    );
    expect(code.indexOf("!before.scheduleApproved")).toBeGreaterThan(0);
    expect(code.indexOf("!before.scheduleApproved")).toBeLessThan(
      code.indexOf(".update(broadcasts)"),
    );
    expect(code).toContain("changed: false");
  });

  it("logs the end of the schedule, by ID only", () => {
    const code = pull();
    expect(code).toContain('action: "broadcast.schedule_ended"');
    const log = code.slice(code.indexOf(".insert(activityLogEntries)"));
    expect(log.slice(0, log.indexOf("});"))).not.toMatch(/subject|bodyText|bodyHtml|name|email/i);
    expect(code).not.toMatch(/console\./);
  });

  it("has one route, which only calls core after the scope check", () => {
    const app = text("apps/api/src/app.ts");
    expect(app.match(/app\.delete\("\/v1\/broadcasts\/:id\/schedule"/g)).toHaveLength(1);
    const start = app.indexOf('app.delete("/v1/broadcasts/:id/schedule"');
    const route = app.slice(start + 10, app.indexOf("\n  });", start));
    expect(route.indexOf('includes("broadcasts:write")')).toBeGreaterThan(0);
    expect(route.indexOf('includes("broadcasts:write")')).toBeLessThan(
      route.indexOf("deps.pullBackSendTime("),
    );
    expect(route).not.toMatch(
      /enqueue|sendBroadcast|requestBroadcastSend|scheduleBroadcast|useApproval|decideApproval/,
    );
  });

  it("is not reachable from an MCP tool, the pipeline or the edge Worker", () => {
    for (const file of files.map(rel)) {
      if (
        file.startsWith("packages/mcp/") ||
        file.startsWith("apps/pipeline/") ||
        file.startsWith("apps/edge/")
      ) {
        expect(text(file), file).not.toMatch(/pullBackSendTime/);
      }
    }
  });
});

describe("the list filter schedule", () => {
  const source = () => text(BROADCASTS);

  it("only reads, in the account of the key", () => {
    const code = source();
    const start = code.indexOf("function scheduleCondition");
    expect(start).toBeGreaterThan(0);
    const condition = code.slice(start, code.indexOf("\n}\n", start));
    expect(condition).not.toMatch(/\.(insert|update|delete)\(/);
    const list = code.slice(code.indexOf("export async function listBroadcastsAs"));
    const where = list.slice(0, list.indexOf(".orderBy"));
    expect(where).toContain("eq(broadcasts.accountId, caller.accountId)");
    expect(where).toContain("scheduleCondition(input.schedule)");
  });

  it("matches armed and needs_approval only for drafts, and none for a broadcast without a time", () => {
    const code = source();
    const start = code.indexOf("function scheduleCondition");
    const condition = code.slice(start, code.indexOf("\n}\n", start));
    expect(condition).toContain('"none") return isNull(broadcasts.scheduledFor)');
    expect(condition).toContain('const draft = eq(broadcasts.status, "draft")');
    expect(condition).toContain(
      '"armed") return and(draft, isNotNull(broadcasts.scheduleApprovalId))',
    );
    expect(condition).toContain(
      "and(draft, isNotNull(broadcasts.scheduledFor), isNull(broadcasts.scheduleApprovalId))",
    );
  });

  it("is checked at the door against the three values", () => {
    const app = text("apps/api/src/app.ts");
    expect(app).toContain('schedule: z.enum(["none", "needs_approval", "armed"]).optional()');
  });
});

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Segments (D-126). These tests read the source as text. They need no database. The behavior is
// tested in packages/core/src/segments.db.test.ts and
// packages/core/src/segment-audience.db.test.ts.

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

const OWN_FILES = [
  "packages/core/src/segments.ts",
  "packages/core/src/load-segment.ts",
  "packages/core/src/segment-rule.ts",
];

describe("segments are written in one place", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain("packages/core/src/segments.ts");
  });

  it("saves and changes a segment only in segments.ts, and deletes one only in the delete file", () => {
    // D-129: a delete goes through the approval gate, so it lives in its own file. That file is
    // checked in tests/approval/delete-template-segment.test.ts.
    expect(where(/\.(insert|update)\(segments\)/)).toEqual(["packages/core/src/segments.ts"]);
    expect(where(/\.delete\(segments\)/)).toEqual(["packages/core/src/delete-template-segment.ts"]);
  });

  it("deletes a segment only after a person approved: the route only calls core", () => {
    const routes = text("apps/api/src/app.ts");
    expect(routes.match(/app\.delete\("\/v1\/segments[^"]*"/g)).toEqual([
      'app.delete("/v1/segments/:id"',
    ]);
    expect(routes).toContain("deps.deleteSegment(");
    const core = text("packages/core/src/delete-template-segment.ts");
    expect(core.indexOf("useApproval(")).toBeGreaterThan(0);
    expect(core.indexOf("useApproval(")).toBeLessThan(core.indexOf(".delete(segments)"));
  });

  it("logs a segment by ID only", () => {
    const source = text("packages/core/src/segments.ts");
    const inserts = [...source.matchAll(/insert\(activityLogEntries\)\.values\((\{[\s\S]*?\})\)/g)];
    expect(inserts).toHaveLength(2);
    for (const one of inserts) {
      const entry = one[1] ?? "";
      expect(entry).not.toMatch(/\b(name|rule|conditions|value|details)\b/);
      expect(entry).toContain("targetId");
    }
  });

  it("sets the rule of a draft only from a segment that was read for the same account", () => {
    expect(where(/audienceRule:/)).toEqual([
      "packages/core/src/broadcast-send.ts",
      "packages/core/src/broadcast-tools.ts",
      "packages/core/src/broadcasts.ts",
      "packages/db/src/schema.ts",
    ]);
    const source = text("packages/core/src/broadcasts.ts");
    expect(source).toContain("loadSegment(");
    expect(source).not.toMatch(/audienceRule: input\./);
  });
});

describe("a segment never sends, holds or approves anything", () => {
  it("does not touch the send queue, SES, approvals or the pause check", () => {
    for (const path of OWN_FILES) {
      expect(text(path), path).not.toMatch(
        /enqueue|sendRawEmail|takeSlot|approvalRequests|streamPauses|requestApproval|useApproval|broadcasts:send/,
      );
    }
  });

  it("is not used by the transactional send in any way", () => {
    for (const path of [
      "packages/core/src/send-transactional-as.ts",
      "packages/core/src/send-transactional.ts",
      "packages/core/src/deliver-message.ts",
    ]) {
      expect(text(path), path).not.toMatch(/segmentId|audienceRule|audienceCondition|loadSegment/);
    }
  });

  it("builds the audience of a broadcast in one function, used by the count and by the send", () => {
    expect(where(/\baudienceCondition\(/)).toEqual([
      "packages/core/src/broadcast-send.ts",
      "packages/core/src/broadcasts.ts",
    ]);
    const source = text("packages/core/src/broadcasts.ts");
    // The rule is one more condition next to the opt-in and suppression checks. It never replaces
    // them: audienceCondition has no rule parameter, and the rule has its own function.
    const body = source.slice(source.indexOf("export function audienceCondition"));
    expect(body.slice(0, 900)).toContain('eq(contacts.subscriptionStatus, "subscribed")');
    expect(body.slice(0, 900)).toContain("not exists");
    expect(source).toMatch(
      /export function audienceCondition\(accountId: string, listId: string \| null\)/,
    );
    expect(source).toContain("export function audienceRule(");
    // The count and the send both add the same rule function.
    expect(source).toMatch(/audienceRule\(rule\)/);
    expect(text("packages/core/src/broadcast-send.ts")).toContain("audienceRule(");
  });

  it("reads a saved rule only through savedRule, which throws when the rule is not valid", () => {
    for (const path of ["packages/core/src/broadcasts.ts", "packages/core/src/broadcast-send.ts"]) {
      expect(text(path), path).toContain("savedRule(");
    }
  });

  it("uses the rule as a SQL condition only in these places", () => {
    expect(where(/\bruleCondition\(/)).toEqual([
      "packages/core/src/broadcasts.ts",
      "packages/core/src/read-contacts.ts",
      "packages/core/src/segment-rule.ts",
      "packages/core/src/segments.ts",
    ]);
  });
});

describe("a value in a rule is never part of the SQL text", () => {
  it("has no raw SQL and no identifier built from a value in the rule file", () => {
    const source = text("packages/core/src/segment-rule.ts");
    expect(source).not.toMatch(/sql\.raw|sql\.identifier|\.append\(/);
    // The only join puts a fixed word between the parts.
    expect(source.match(/sql\.join\(/g)).toHaveLength(1);
    expect(source).toContain("sql.join(parts, sql` and `)");
  });

  it("puts the field name and the value into the SQL as parameters", () => {
    const source = text("packages/core/src/segment-rule.ts");
    expect(source).toMatch(/\$\{condition\.name\}/);
    expect(source).toMatch(/\$\{condition\.value\}/);
  });

  it("checks the field name and the value before a rule is saved", () => {
    const source = text("packages/core/src/segment-rule.ts");
    expect(source).toContain("ATTRIBUTE_KEY");
    expect(source).toContain("MAX_ATTRIBUTE_VALUE_LENGTH");
    expect(source).toContain("MAX_SEGMENT_CONDITIONS");
  });
});

describe("no log line holds a part of a rule", () => {
  it("has no console call in the segment files", () => {
    for (const path of OWN_FILES) {
      expect(text(path), path).not.toMatch(/console\./);
    }
  });

  it("does not put a part of the rule into an error message", () => {
    const source = text("packages/core/src/segment-rule.ts");
    // A message is a plain sentence. The only value in one is a fixed limit of the code.
    expect(source).not.toMatch(/message:\s*`[^`]*\$\{(?!MAX_)/);
  });
});

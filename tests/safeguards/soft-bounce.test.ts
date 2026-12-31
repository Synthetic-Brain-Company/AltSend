import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The soft-bounce rule (D-135) blocks marketing mail only, in one place, and never holds
// transactional mail (CLAUDE.md, rule 3). These tests read the source as text. They need no
// database. The behavior is tested in packages/core/src/record-email-event-soft-bounce.db.test.ts.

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
const text = (path: string) => strip(readFileSync(join(root, path), "utf8"));

const RULE = "packages/core/src/soft-bounce-rule.ts";
const RECORD = "packages/core/src/record-email-event.ts";
const SUPPRESS = "packages/core/src/suppress-address.ts";

describe("the soft-bounce rule", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain(RULE);
    expect(files.map(rel)).toContain(RECORD);
  });

  it("blocks marketing mail only: the reason `soft_bounce` has the scope `marketing`", () => {
    expect(text(SUPPRESS)).toMatch(/soft_bounce:\s*"marketing"/);
    // A hard bounce and a complaint still block all mail.
    expect(text(SUPPRESS)).toMatch(/bounce:\s*"all"/);
    expect(text(SUPPRESS)).toMatch(/complaint:\s*"all"/);
  });

  it("blocks an address in one place, and only through suppressAddress", () => {
    expect(where(/reason:\s*"soft_bounce"/)).toEqual([RECORD]);
    expect(where(/reachedSoftBounceLimit/).sort()).toEqual([RECORD, RULE].sort());
    // The rule file reads events and blocks nothing itself.
    expect(text(RULE)).not.toMatch(/suppressAddress|\.insert\(|\.update\(|\.delete\(/);
  });

  it("is checked after the event is saved, so it counts the event itself", () => {
    const source = text(RECORD);
    expect(source.indexOf("db.transaction")).toBeGreaterThan(-1);
    expect(source.indexOf("reachedSoftBounceLimit(db")).toBeGreaterThan(
      source.indexOf("db.transaction"),
    );
  });

  it("runs only for a soft bounce", () => {
    expect(text(RECORD)).toMatch(/type === "soft_bounce" && softBounceRule/);
  });

  it("is not in the send path: no send, queue or delivery code reads the rule", () => {
    const readers = where(/readSoftBounceRule|softBounceRule|SoftBounceRule/);
    for (const file of readers) {
      expect(file).not.toMatch(
        /send-transactional|deliver-message|deliver-marketing|broadcast-send|queue-handler/,
      );
    }
    expect(readers.sort()).toEqual(
      [
        "apps/pipeline/src/index.ts",
        "packages/core/src/index.ts",
        "packages/core/src/record-email-event-by-message.ts",
        RECORD,
        RULE,
      ].sort(),
    );
  });

  it("never gets its numbers from code: the limit and the days come from settings", () => {
    const pipeline = text("apps/pipeline/src/index.ts");
    expect(pipeline).toMatch(/env\.SOFT_BOUNCE_LIMIT/);
    expect(pipeline).toMatch(/env\.SOFT_BOUNCE_WINDOW_DAYS/);
  });

  it("does not hold back a hard bounce or a complaint when a setting is bad", () => {
    const pipeline = text("apps/pipeline/src/index.ts");
    const at = pipeline.indexOf("readSoftBounceRule(env");
    expect(at).toBeGreaterThan(-1);
    // The read is inside a try, and a bad value is counted and not thrown.
    expect(pipeline.slice(at - 80, at)).toMatch(/try\s*\{/);
    expect(pipeline).toMatch(/catch\s*\{\s*softBounceSettingInvalid = true;/);
  });
});

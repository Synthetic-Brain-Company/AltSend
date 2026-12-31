import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The warm-up schedule of the marketing stream (D-132) holds marketing mail only, and it never
// holds or stops transactional mail (CLAUDE.md, rule 3). These tests read the source as text. They
// need no database. The behavior is tested in packages/safeguards/src/marketing-warmup.test.ts and
// apps/pipeline/src/marketing-warmup.workers.test.ts.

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

const PURE = "packages/safeguards/src/send-limiter.ts";
const OBJECT = "apps/pipeline/src/send-limiter.ts";
const SETTINGS = "apps/pipeline/src/send-limiter-settings.ts";

describe("the marketing warm-up schedule", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain(PURE);
    expect(files.map(rel)).toContain(OBJECT);
  });

  it("is known by the limiter files only: no route, queue job, door or transactional file", () => {
    const names =
      /marketingWarmUp|MarketingWarmUp|marketingCapForDay|readMarketingWarmUp|MARKETING_WARMUP/;
    expect(where(names).sort()).toEqual(
      [PURE, "packages/safeguards/src/index.ts", OBJECT, SETTINGS].sort(),
    );
  });

  it("is read by the limiter object for a marketing send only, so it never stops transactional mail", () => {
    const code = text(OBJECT);
    const calls = code.match(/readMarketingWarmUp\(/g) ?? [];
    expect(calls).toHaveLength(1);
    const at = code.indexOf("readMarketingWarmUp(");
    // The one call is in the branch for the marketing stream.
    const before = code.slice(Math.max(0, at - 160), at);
    expect(before).toMatch(/stream === "marketing"\s*\?/);
    // The base settings are read first, and the stream name is checked before both.
    expect(code.indexOf("The stream must be transactional or marketing.")).toBeLessThan(
      code.indexOf("readSendLimiterConfig("),
    );
    expect(code.indexOf("readSendLimiterConfig(")).toBeLessThan(at);
  });

  it("has no schedule in the settings reader of the base config", () => {
    const code = text(SETTINGS);
    const start = code.indexOf("export function readSendLimiterConfig");
    const end = code.indexOf("\nexport ", start + 1);
    const body = code.slice(start, end === -1 ? undefined : end);
    expect(body).not.toMatch(/WARMUP|marketingWarmUp/);
  });

  it("is applied in the pure limiter to marketing only, and before the rate slot is taken", () => {
    const code = text(PURE);
    const start = code.indexOf("export function trySendSlot");
    const body = code.slice(start);
    expect(body).toContain("marketingCapForDay(config, refilled.day)");
    expect(body).toMatch(/stream === "marketing" && cap !== null/);
    expect(body.indexOf("marketingCapForDay(")).toBeLessThan(
      body.indexOf("refilled.tokens + EPSILON"),
    );
    // The steady cap is read in the check of the config and in the function of the day, and
    // nowhere in the decision itself, so no path skips the schedule.
    expect(body).not.toContain("config.marketingDailyCap");
    expect(code.match(/config\.marketingDailyCap/g) ?? []).toHaveLength(2);
  });

  it("takes every number from settings: no schedule is written in the code", () => {
    for (const file of [PURE, OBJECT, SETTINGS]) {
      expect(text(file), file).not.toMatch(/dailyCaps:\s*\[\s*\d/);
      expect(text(file), file).not.toMatch(/\[\s*\d+\s*,\s*\d+\s*,\s*\d+/);
    }
    expect(text(SETTINGS)).toContain("MARKETING_WARMUP_START");
    expect(text(SETTINGS)).toContain("MARKETING_WARMUP_DAILY_CAPS");
  });

  it("keeps the lower of the day and the steady cap, and a spent day waits until midnight", () => {
    const code = text(PURE);
    expect(code).toContain("Math.min(steady, step)");
    expect(code).toContain("(Math.floor(now / DAY_MS) + 1) * DAY_MS");
  });

  it("is a limit and not a way to send: no approval, no route, no queue, no message", () => {
    for (const file of [PURE, OBJECT, SETTINGS]) {
      expect(text(file), file).not.toMatch(
        /useApproval|openApproval|app\.(get|post|put|patch|delete)\(|\.insert\(|\.update\(|sendBatch|sendRawEmail/,
      );
    }
  });
});

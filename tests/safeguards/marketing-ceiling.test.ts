import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The marketing ceiling (D-131) holds marketing mail only, in one place, and never holds
// transactional mail (CLAUDE.md, rule 3). These tests read the source as text. They need no
// database. The behavior is tested in packages/core/src/marketing-ceiling.db.test.ts.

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

const SEND = "packages/core/src/broadcast-send.ts";
const CEILING = "packages/core/src/marketing-ceiling.ts";

describe("the marketing ceiling", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain(SEND);
    expect(files.map(rel)).toContain(CEILING);
  });

  it("is applied in one place: where the people of a marketing send are chosen", () => {
    expect(where(/reachedCeiling/).sort()).toEqual([CEILING, SEND].sort());
    const send = text(SEND);
    const start = send.indexOf("async function saveMessages");
    expect(start).toBeGreaterThan(0);
    const end = send.indexOf("\nexport ", start);
    const body = send.slice(start, end);
    expect(body).toContain("reachedCeiling(");
    // Everything outside of that function does not decide who is left out.
    expect(send.slice(0, start) + send.slice(end)).not.toMatch(/reachedCeiling\(/);
  });

  it("counts only the marketing stream, from the send records, and never a failed email", () => {
    const code = text(CEILING);
    expect(code).toMatch(/\$\{messages\.stream\} = 'marketing'/);
    expect(code).toMatch(/\$\{messages\.status\} <> 'failed'/);
    expect(code).toMatch(/\$\{messages\.accountId\} = \$\{contacts\.accountId\}/);
    expect(code).toMatch(/select count\(\*\) from \$\{messages\}/);
    expect(code).not.toMatch(/transactional/);
    // There is no counter column that could drift from the records.
    expect(code).not.toMatch(/\.update\(|\.insert\(/);
  });

  it("never touches transactional mail: no transactional file or queue Worker knows the ceiling", () => {
    const names =
      /MARKETING_CEILING|marketing-ceiling|reachedCeiling|marketingCeiling|readMarketingCeiling/;
    const known = where(names);
    expect(known.sort()).toEqual(
      [
        "apps/api/src/index.ts",
        "apps/pipeline/src/index.ts",
        "apps/pipeline/src/pipeline-settings.ts",
        CEILING,
        SEND,
        "packages/core/src/index.ts",
      ].sort(),
    );
    for (const file of known) {
      expect(file, file).not.toMatch(/send-transactional|queue-handler|queue-worker|send-limiter/);
    }
    for (const file of files.map(rel)) {
      if (/send-transactional|queue-handler|send-limiter|deliver/.test(file)) {
        expect(read(join(root, file)), file).not.toMatch(names);
      }
    }
  });

  it("takes its number from a setting, so no number is in the code", () => {
    const code = text(CEILING);
    // The only plain numbers in the file are 0 (a limit that is refused) and 1 (the first day of a
    // month). The ceiling itself, such as 30, is never written here.
    const numbers = [...code.matchAll(/(?<![\w.$'])\d+(?![\w.'])/g)].map((m) => m[0]);
    expect(numbers.length).toBeGreaterThan(0);
    expect(numbers.filter((n) => n !== "0" && n !== "1")).toEqual([]);
    expect(code).toContain("MARKETING_CEILING_PER_MONTH");
    expect(text("apps/api/src/index.ts")).toContain("env.MARKETING_CEILING_PER_MONTH");
    expect(text("apps/pipeline/src/index.ts")).toContain("env.MARKETING_CEILING_PER_MONTH");
  });

  it("is read in the two places that start a broadcast, before the approval or the database", () => {
    const api = text("apps/api/src/index.ts");
    const route = api.slice(api.indexOf("sendBroadcast: async"));
    expect(route.indexOf('includes("broadcasts:send")')).toBeLessThan(
      route.indexOf("readMarketingCeiling("),
    );
    expect(route.indexOf("readMarketingCeiling(")).toBeLessThan(
      route.indexOf("sendBroadcastAs(db, caller, {"),
    );
    const pipeline = text("apps/pipeline/src/index.ts");
    const job = pipeline.slice(pipeline.indexOf("async function runScheduledSendJob"));
    expect(job.indexOf("readMarketingCeiling(")).toBeGreaterThan(0);
    expect(job.indexOf("readMarketingCeiling(")).toBeLessThan(job.indexOf("createDb("));
  });

  it("keeps the same send a safe repeat: the ceiling is a filter on people, not a new send path", () => {
    const send = text(SEND);
    // One insert of marketing messages in the file, and it is in saveMessages.
    expect((send.match(/\.insert\(messages\)/g) ?? []).length).toBe(1);
    expect(where(/\.insert\(messages\)[\s\S]{0,200}stream:\s*"marketing"/)).toContain(SEND);
  });

  it("waits for another send of the same account, so two sends cannot both give the last email", () => {
    const send = text(SEND);
    expect(send).toContain("pg_advisory_xact_lock(hashtext(");
    const start = send.indexOf("async function saveMessages");
    const body = send.slice(start, send.indexOf("\nexport ", start));
    expect(body.indexOf("pg_advisory_xact_lock")).toBeLessThan(body.indexOf("reachedCeiling("));
    expect(body.indexOf("pg_advisory_xact_lock")).toBeLessThan(body.indexOf(".insert(messages)"));
  });

  it("is not a way to send: it adds no route and no MCP tool, and does not use an approval", () => {
    const code = text(CEILING);
    expect(code).not.toMatch(
      /useApproval|openApproval|enqueue|sendRawEmail|app\.(get|post|put|patch|delete)\(/,
    );
    for (const file of files.map(rel)) {
      if (file.startsWith("packages/mcp/"))
        expect(read(join(root, file)), file).not.toMatch(/ceiling/i);
    }
  });
});

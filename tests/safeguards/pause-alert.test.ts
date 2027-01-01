import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The pause alert (D-148) tells the owners and the admins of an account that a stream was paused.
// These scans keep the job in the shape that makes it safe: one place sends it, one place writes
// the mark, it is off until it is set, it reads only owners and admins, and it never holds a
// transactional send.
const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(root, dir))) {
    if (name === "node_modules" || name === "dist" || name === ".wrangler") continue;
    const path = `${dir}/${name}`;
    if (statSync(join(root, path)).isDirectory()) out.push(...sources(path));
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}
const all = [...sources("apps"), ...sources("packages")];
const where = (pattern: RegExp) => all.filter((file) => pattern.test(read(file))).sort();

const ALERT = "packages/core/src/alert-stream-pauses.ts";
const PIPELINE = "apps/pipeline/src/index.ts";

describe("the pause alert", () => {
  it("is the only place that writes or reads the mark that a pause was told", () => {
    // The column is named in the schema, and only the alert function reads or writes it.
    expect(where(/\balertedAt\b/)).toEqual([ALERT, "packages/db/src/schema.ts"].sort());
    // The column name in SQL is in the schema, and in a comment of the alert function.
    expect(where(/alerted_at/)).toEqual([ALERT, "packages/db/src/schema.ts"].sort());
  });

  it("is built and started in one place each, and no route of the API can start it", () => {
    expect(where(/alertStreamPauses\(/)).toEqual([ALERT, PIPELINE].sort());
    expect(where(/pause_alerted/)).toEqual([ALERT]);
    for (const file of all.filter((name) => name.startsWith("apps/api/"))) {
      expect(read(file), file).not.toMatch(/alertStreamPauses|PAUSE_ALERT|pause_alerted/);
    }
  });

  it("is off until the address is set, and it opens nothing before that", () => {
    const pipeline = read(PIPELINE);
    const job = pipeline.slice(pipeline.indexOf("async function runPauseAlertJob"));
    expect(job.indexOf("readPauseAlertConfig(env)")).toBeGreaterThan(0);
    expect(job.indexOf("if (config === null) return;")).toBeGreaterThan(
      job.indexOf("readPauseAlertConfig(env)"),
    );
    expect(job.indexOf("if (config === null) return;")).toBeLessThan(job.indexOf("senderFor(env)"));
    // The sender is read before the database, so a missing SES setting stops the run and claims
    // nothing.
    expect(job.indexOf("senderFor(env)")).toBeLessThan(job.indexOf("createDb("));
    const settings = read("apps/pipeline/src/pipeline-settings.ts");
    expect(settings).toMatch(/if \(from === undefined \|\| from === ""\) return null;/);
  });

  it("runs last of all, in its own loop, so no other job stops it and it stops no other job", () => {
    const pipeline = read(PIPELINE);
    expect(pipeline).toMatch(/const LAST_JOBS = \[runPauseAlertJob\];/);
    const timer = pipeline.slice(pipeline.indexOf("async scheduled("));
    const last = timer.indexOf("for (const job of LAST_JOBS)");
    expect(last).toBeGreaterThan(timer.indexOf("for (const job of LATER_JOBS)"));
    expect(timer.slice(last)).toMatch(
      /await job\(env\);\s*\} catch \(error\) \{\s*failures\.push\(error\);/,
    );
    expect(where(/runPauseAlertJob/)).toEqual([PIPELINE]);
  });

  it("tells only people who are an owner or an admin of the account of the pause", () => {
    const alert = read(ALERT);
    expect(alert).toMatch(/const ALERT_ROLES = \["owner", "admin"\] as const;/);
    expect(alert).toMatch(/eq\(members\.accountId, pause\.accountId\)/);
    expect(alert).toMatch(/inArray\(members\.role, \[\.\.\.ALERT_ROLES\]\)/);
    // It never reads the contacts, the suppressions or the messages of a customer: the tables that
    // it imports are the log, the members, the pauses and the people.
    const imports = alert.slice(0, alert.indexOf('} from "@altsend/db";'));
    expect(imports).not.toMatch(/\bcontacts\b|\bsuppressions\b|\bmessages\b/);
    expect(imports).toMatch(/\bmembers\b/);
    expect(imports).toMatch(/\buser\b/);
  });

  it("asks the limiter for a transactional slot, and builds a transactional email", () => {
    const alert = read(ALERT);
    expect(alert.match(/deps\.takeSlot\(\)/g)?.length).toBe(1);
    expect(alert).toMatch(/stream: "transactional"/);
    expect(alert).not.toMatch(/stream: "marketing"|unsubscribe/);
    const pipeline = read(PIPELINE);
    expect(pipeline).toMatch(/takeSlot: \(\) => limiter\.trySlot\("transactional"\)/);
  });

  it("claims the pause with one update that checks the mark, before it sends", () => {
    const alert = read(ALERT);
    const claim = alert.indexOf(".set({ alertedAt: now })");
    expect(claim).toBeGreaterThan(0);
    expect(alert.slice(claim, claim + 400)).toMatch(/isNull\(streamPauses\.alertedAt\)/);
    expect(claim).toBeLessThan(alert.indexOf("deps.send("));
    // The pause is given back only when nobody was told, and only by the run that took it.
    expect(alert).toMatch(/if \(sent === 0\) \{/);
    expect(alert).toMatch(/eq\(streamPauses\.alertedAt, now\)/);
  });

  it("never lifts, creates or changes the reason of a pause, and never touches a message", () => {
    const alert = read(ALERT);
    // The two updates of the pause set the mark and nothing else.
    const sets = [...alert.matchAll(/\.set\(\{([^}]*)\}\)/g)].map((match) => match[1]?.trim());
    expect(sets).toEqual(["alertedAt: now", "alertedAt: null"]);
    expect(alert).not.toMatch(/\.insert\(streamPauses\)|\.delete\(/);
    expect(alert).not.toMatch(/pauseStream|liftStreamPause/);
  });

  it("logs and returns counts only, and never an address, a name or a body", () => {
    const alert = read(ALERT);
    expect(alert).not.toMatch(/console\./);
    const summary = alert.slice(alert.indexOf("export type PauseAlertSummary"));
    const fields = summary.slice(0, summary.indexOf("};")).match(/^\s+\w+: [^;]+;/gm) ?? [];
    expect(fields.length).toBe(6);
    for (const field of fields) expect(field).toMatch(/: number;/);
    const pipeline = read(PIPELINE);
    const job = pipeline.slice(pipeline.indexOf("async function runPauseAlertJob"));
    expect(job).toMatch(/JSON\.stringify\(\{ event: "pause_alert", \.\.\.summary \}\)/);
  });

  it("does not let the transactional send path know of the alert", () => {
    for (const file of [
      "packages/core/src/send-transactional.ts",
      "packages/core/src/deliver-message.ts",
      "packages/core/src/send-transactional-as.ts",
    ]) {
      expect(read(file), file).not.toMatch(/alertStreamPauses|PAUSE_ALERT|alertedAt/);
    }
  });
});

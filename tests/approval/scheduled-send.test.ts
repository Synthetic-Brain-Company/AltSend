import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A broadcast with a send time (D-127). A person approves the draft for one revision and one
// time. A key arms it with that approval. A timed job starts it. These tests read the source as
// text and need no database. The behavior is in packages/core/src/broadcast-schedule.db.test.ts
// and apps/pipeline/src/scheduled-send.workers.test.ts.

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
const text = (path: string) => readFileSync(join(root, path), "utf8");
// The source of a file without its comments.
const code = (path: string) => text(path).replace(/\/\/.*$/gm, "");
const SEND = "packages/core/src/broadcast-send.ts";
// Every value that is given to `scheduleApprovalId:` in a piece of code.
const valuesOf = (source: string) =>
  [...source.matchAll(/scheduleApprovalId:\s*([^\s,})]+)/g)].map((match) => match[1] ?? "");

// The part of the send file from one function to the next one.
function part(source: string, start: string, end?: string): string {
  const from = source.indexOf(start);
  expect(from, start).toBeGreaterThan(-1);
  const to = end === undefined ? source.length : source.indexOf(end, from + start.length);
  expect(to, end ?? "end").toBeGreaterThan(from);
  return source.slice(from, to);
}
const scheduleCode = () =>
  part(code(SEND), "export async function scheduleBroadcastAs", "export type ReleaseDueInput");
const releaseCode = () => part(code(SEND), "export async function releaseDueBroadcasts");

describe("a send time never lets a key send without a person", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain(SEND);
  });

  it("arms a draft in one place only, with the ID of the approval that the gate gave back", () => {
    expect(where(/scheduleApprovalId:\s*used\.approvalId/)).toEqual([SEND]);
    // Every other mention is a read, a column, or the act of taking the approval away.
    expect(where(/scheduleApprovalId/).sort()).toEqual([
      SEND,
      "packages/core/src/broadcasts.ts",
      "packages/db/src/schema.ts",
    ]);
    const others = [
      "packages/core/src/broadcasts.ts",
      "packages/core/src/broadcast-tools.ts",
      "packages/core/src/broadcast-cancel.ts",
    ];
    for (const path of others) {
      const source = code(path);
      expect(valuesOf(source), path).not.toContainEqual(expect.not.stringMatching(/^null$/));
    }
  });

  it("uses the approval gate before it arms, in the same transaction, and checks first", () => {
    const source = scheduleCode();
    const use = source.indexOf("useApproval(tx,");
    expect(use).toBeGreaterThan(0);
    expect(source).toContain('kind: "broadcast_send"');
    expect(source).toMatch(/subjectId: `\$\{row\.id\}\.r\$\{row\.revision\}`/);
    expect(source).toMatch(/if \(!used\.ok\) return used;/);
    expect(source.indexOf("scheduleApprovalId: used.approvalId")).toBeGreaterThan(use);
    expect(source.indexOf("db.transaction(")).toBeLessThan(use);
    for (const check of [
      '"broadcasts:send"',
      "checkWriteLimit(db, caller)",
      "mayAskApproval(caller)",
      '.for("update")',
      'row.status !== "draft"',
      "row.scheduledFor === null",
      "row.scheduledFor.getTime() <= Date.now()",
      'sender?.domainStatus !== "verified"',
    ]) {
      const at = source.indexOf(check);
      expect(at, check).toBeGreaterThan(-1);
      expect(at, check).toBeLessThan(use);
    }
    expect(source.indexOf('"broadcasts:send"')).toBeLessThan(
      source.indexOf("checkWriteLimit(db, caller)"),
    );
    expect(source.indexOf("mayAskApproval(caller)")).toBeLessThan(
      source.indexOf("db.transaction("),
    );
  });

  it("saves no email, uses no queue and no SES when it arms", () => {
    const source = scheduleCode();
    expect(source).not.toMatch(/\.insert\(messages\)|saveMessages|enqueue|queue|\.send\(|\bses\b/i);
    expect(source).not.toMatch(/status: "sending"/);
  });

  it("refuses a call that sends now for a draft that has a time, before the approval is used", () => {
    const source = part(code(SEND), "export async function sendBroadcastAs", "type SendTx");
    const refuse = source.indexOf("row.scheduledFor !== null");
    expect(refuse).toBeGreaterThan(0);
    expect(refuse).toBeLessThan(source.indexOf("useApproval(tx,"));
    expect(source).toContain('"broadcast_scheduled"');
  });

  it("ends the arming of every edit, and never arms by an edit", () => {
    const source = code("packages/core/src/broadcasts.ts");
    const update = source.slice(source.indexOf("export async function updateBroadcastDraftAs"));
    expect(update).toMatch(/scheduleApprovalId: null,\s*revision: sql`/);
    expect(update).toContain('action: "broadcast.schedule_ended"');
    // The ask for a new approval is refused while the draft waits.
    const request = source.slice(source.indexOf("export async function requestBroadcastSendAs"));
    expect(request).toContain("if (row.scheduleApproved) return alreadyScheduled();");
  });

  it("has one route that arms, with the send scope, that calls core and nothing else", () => {
    const app = code("apps/api/src/app.ts");
    const start = app.indexOf('app.post("/v1/broadcasts/:id/schedule"');
    expect(start).toBeGreaterThan(-1);
    const route = app.slice(start, app.indexOf('app.post("/v1/broadcasts/:id/cancel"', start));
    expect(route.indexOf('includes("broadcasts:send")')).toBeGreaterThan(0);
    expect(route.indexOf('includes("broadcasts:send")')).toBeLessThan(
      route.indexOf("deps.scheduleBroadcast("),
    );
    expect(route).not.toMatch(/enqueue|sendBroadcast|requestBroadcastSend|useApproval/);
    expect(where(/deps\.scheduleBroadcast\(/)).toEqual(["apps/api/src/app.ts"]);
    expect(where(/scheduleBroadcastAs/).sort()).toEqual([
      "apps/api/src/index.ts",
      SEND,
      "packages/core/src/index.ts",
    ]);
  });

  it("is not reachable from an MCP tool or from a Worker other than the timed job", () => {
    for (const file of files.map(rel).filter((name) => name.startsWith("packages/mcp/"))) {
      expect(text(file), file).not.toMatch(
        /scheduleBroadcast|releaseDueBroadcasts|scheduleApprovalId|scheduledFor/,
      );
    }
    expect(where(/releaseDueBroadcasts/).sort()).toEqual([
      "apps/pipeline/src/index.ts",
      SEND,
      "packages/core/src/index.ts",
    ]);
    expect(code("apps/edge/src/index.ts")).not.toMatch(/releaseDue|scheduleBroadcast/);
  });
});

describe("the timed job starts only what a person approved, and only on time", () => {
  it("looks only at drafts that are armed, due and still drafts, and checks again with the row locked", () => {
    const source = releaseCode();
    expect(source).toContain('eq(broadcasts.status, "draft")');
    expect(source).toContain("isNotNull(broadcasts.scheduleApprovalId)");
    expect(source).toContain("lte(broadcasts.scheduledFor, input.now)");
    expect(source).toContain('.for("update")');
    expect(source).toContain('row?.status !== "draft"');
    expect(source).toContain("!row.armed");
    expect(source).toContain("row.scheduledFor.getTime() > input.now.getTime()");
    expect(source).toContain(".limit(input.limit)");
  });

  it("never uses an approval itself, so it can start only what a key armed with one", () => {
    const source = releaseCode();
    expect(source).not.toMatch(/useApproval|openApproval|decideApproval|approvalRequests/);
    // It never sets the arming. It can only take it away, when a draft is too late.
    expect(valuesOf(source)).not.toContainEqual(expect.not.stringMatching(/^null$/));
  });

  it("checks the domain and the marketing pause before it saves any email, the same as a send", () => {
    const source = releaseCode();
    const save = source.indexOf("saveMessages(");
    expect(save).toBeGreaterThan(0);
    for (const check of [
      'domainStatus !== "verified"',
      'eq(streamPauses.stream, "marketing")',
      "isNull(streamPauses.liftedAt)",
      "input.maxLateMs",
    ]) {
      const at = source.indexOf(check);
      expect(at, check).toBeGreaterThan(-1);
      expect(at, check).toBeLessThan(save);
    }
    // The pause of transactional mail is not looked at.
    expect(source).not.toContain('"transactional"');
  });

  it("makes the emails in the one function that a send also uses, with the same audience", () => {
    const all = code(SEND);
    expect(all.match(/async function saveMessages\(/g)).toHaveLength(1);
    expect(all.match(/\.insert\(messages\)/g)).toHaveLength(1);
    expect(all.match(/stream: "marketing" as const/g)).toHaveLength(1);
    expect(all).toContain("audienceCondition(accountId, row.listId)");
    expect(all).toContain(
      "audienceRule(row.audienceRule == null ? null : savedRule(row.audienceRule))",
    );
    // D-131: both calls also pass the marketing ceiling and the time of the run, as a fifth
    // argument. Both still call the one function with the same audience.
    expect(releaseCode()).toContain("saveMessages(tx, accountId, row, sender, {");
    expect(all.match(/saveMessages\(tx, accountId, row, sender, \{/g)).toHaveLength(2);
  });

  it("is too late after the limit: the arming ends, nothing is sent, and a new approval is needed", () => {
    const source = releaseCode();
    const late = source.indexOf(
      "input.now.getTime() - row.scheduledFor.getTime() > input.maxLateMs",
    );
    expect(late).toBeGreaterThan(0);
    const block = source.slice(late, source.indexOf("const [sender]", late));
    expect(block).toMatch(
      /scheduleApprovalId: null,\s*revision: sql`\$\{broadcasts\.revision\} \+ 1`/,
    );
    expect(block).toContain('action: "broadcast.schedule_lapsed"');
    expect(block).not.toMatch(/saveMessages|\.insert\(messages\)|status: "sending"/);
  });

  it("logs by the system, with the ID of the broadcast only", () => {
    const source = releaseCode();
    const logs = source.match(/activityLogEntries\)\.values\(\{[^}]*\}\)/g) ?? [];
    expect(logs).toHaveLength(2);
    for (const entry of logs) {
      expect(entry).toContain('actorType: "system"');
      expect(entry).toContain("targetId: row.id");
      expect(entry).not.toMatch(/email|subject|name|summary|body/i);
    }
    for (const entry of scheduleCode().match(/activityLogEntries\)\.values\(\{[^}]*\}\)/g) ?? []) {
      expect(entry).toContain("targetId: row.id");
      expect(entry).not.toMatch(/email|subject|name|summary|body/i);
    }
  });

  it("never calls SES or the queue from core: the Worker puts the jobs on the line afterward", () => {
    expect(releaseCode()).not.toMatch(/enqueue|queue|\.send\(|sendEmail|@altsend\/email|\bses\b/i);
    const pipeline = code("apps/pipeline/src/index.ts");
    const job = part(pipeline, "async function runScheduledSendJob");
    expect(job).toContain("env.MARKETING_QUEUE.sendBatch(");
    expect(job).not.toContain("TRANSACTIONAL_QUEUE");
    expect(job.indexOf("releaseDueBroadcasts(")).toBeLessThan(job.indexOf("sendBatch("));
    expect(job.indexOf("sendBatch(")).toBeLessThan(job.indexOf("markMessagesQueued("));
  });

  it("is off until the setting is set, and the timer runs it after the other jobs", () => {
    const settings = code("apps/pipeline/src/pipeline-settings.ts");
    expect(settings).toMatch(
      /if \(hours === undefined \|\| hours === ""\) return null;[\s\S]*SCHEDULED_SEND_MAX_LATE_HOURS/,
    );
    const pipeline = code("apps/pipeline/src/index.ts");
    const job = part(pipeline, "async function runScheduledSendJob");
    expect(job.indexOf("if (config === null) return;")).toBeLessThan(job.indexOf("createDb("));
    // It runs after the other jobs, in a loop with its own try block for each job, so a failure of
    // an earlier job does not stop it and a failure of it does not stop the others.
    const timer = pipeline.slice(pipeline.indexOf("async scheduled("));
    const later = timer.indexOf("for (const job of LATER_JOBS)");
    expect(later).toBeGreaterThan(timer.indexOf("[...EARLIER_JOBS, runDomainCheckJob]"));
    expect(timer.slice(later)).toMatch(
      /await job\(env\);\s*\} catch \(error\) \{\s*failures\.push\(error\);/,
    );
    expect(pipeline).toMatch(/const LATER_JOBS = \[runScheduledSendJob, /);
    expect(pipeline).toContain("for (const job of [...EARLIER_JOBS, runDomainCheckJob])");
  });

  it("does not use the approval gate, a key or a scope in the Worker", () => {
    const pipeline = code("apps/pipeline/src/index.ts");
    expect(pipeline).not.toMatch(
      /useApproval|openApproval|scheduleBroadcastAs|sendBroadcastAs|broadcasts:send|authenticateApiKey/,
    );
  });
});

describe("a send time never holds transactional mail", () => {
  it("is not read or written by the code of transactional mail", () => {
    for (const path of [
      "packages/core/src/send-transactional-as.ts",
      "packages/core/src/send-transactional.ts",
      "packages/core/src/deliver-message.ts",
    ]) {
      expect(text(path), path).not.toMatch(
        /scheduledFor|scheduleApprov|releaseDue|scheduleBroadcast|broadcast_scheduled\b(?!")/,
      );
    }
  });

  it("is not read by the delivery of marketing mail either: the time has gone by when an email exists", () => {
    expect(text("packages/core/src/deliver-marketing.ts")).not.toMatch(
      /scheduledFor|scheduleApprov/,
    );
  });
});

describe("the new column and the status stay safe", () => {
  it("keeps the list of broadcast statuses as it was: a scheduled draft is still a draft", () => {
    const schema = code("packages/db/src/schema.ts");
    const start = schema.indexOf('pgEnum("broadcast_status"');
    const list = schema.slice(start, schema.indexOf("]);", start));
    expect([...list.matchAll(/"([a-z_]+)"/g)].map((m) => m[1])).toEqual([
      "broadcast_status",
      "draft",
      "discarded",
      "sending",
      "sent",
      "cancelled",
    ]);
  });

  it("has the schedule columns in the schema, with a check that an approval needs a time", () => {
    const schema = code("packages/db/src/schema.ts");
    expect(schema).toContain('scheduledFor: timestamp("scheduled_for", { withTimezone: true })');
    expect(schema).toContain('scheduleApprovalId: text("schedule_approval_id")');
    expect(schema).toContain('"broadcasts_schedule_needs_time"');
  });

  it("makes a copy of a broadcast with no time and no approval", () => {
    const source = code("packages/core/src/broadcast-tools.ts");
    const values = source.slice(
      source.indexOf(".insert(broadcasts)"),
      source.indexOf(".returning(readColumns)"),
    );
    expect(values).not.toMatch(/scheduledFor|scheduleApprovalId/);
  });
});

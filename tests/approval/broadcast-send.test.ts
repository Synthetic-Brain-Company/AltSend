import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A broadcast goes out only after a person approved this draft and this revision (D-105, CLAUDE.md,
// rule 2). These tests read the source as text and need no database. The behavior is tested in
// packages/core/src/broadcast-send.db.test.ts.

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

const SEND = "packages/core/src/broadcast-send.ts";
const sendSource = () => read(join(root, SEND));
// The send function, without its comments.
const sendCode = () => {
  const text = sendSource();
  return text
    .slice(text.indexOf("export async function sendBroadcastAs"))
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
};

describe("a broadcast is sent only with a person's approval", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain(SEND);
  });

  it("makes the emails of a broadcast in one place only", () => {
    expect(where(/broadcastId:\s*row\.id/)).toEqual([SEND]);
    expect(where(/stream:\s*"marketing"\s+as const/)).toEqual([SEND]);
  });

  it("uses the approval gate before it saves anything, in the same transaction", () => {
    const code = sendCode();
    const use = code.indexOf("useApproval(tx,");
    expect(use).toBeGreaterThan(0);
    expect(code).toContain('kind: "broadcast_send"');
    expect(code).toMatch(/subjectId: `\$\{row\.id\}\.r\$\{row\.revision\}`/);
    expect(code.indexOf(".insert(messages)")).toBeGreaterThan(use);
    expect(code.indexOf('.set({ status: "sending"')).toBeGreaterThan(use);
    expect(code).toContain("db.transaction(");
    expect(code.indexOf("db.transaction(")).toBeLessThan(use);
  });

  it("stops when the approval is not ok, and does not look at the result in any other way", () => {
    const code = sendCode();
    expect(code).toMatch(/if \(!used\.ok\) return used;/);
  });

  it("checks the scope, the key and the draft before it uses the approval", () => {
    const code = sendCode();
    const use = code.indexOf("useApproval(tx,");
    for (const check of [
      '"broadcasts:send"',
      "checkWriteLimit(db, caller)",
      "mayAskApproval(caller)",
      '.for("update")',
      'row.status !== "draft"',
      'sender?.domainStatus !== "verified"',
      "streamPauses.liftedAt",
    ]) {
      const at = code.indexOf(check);
      expect(at, check).toBeGreaterThan(-1);
      expect(at, check).toBeLessThan(use);
    }
    // The scope comes first of all.
    expect(code.indexOf('"broadcasts:send"')).toBeLessThan(
      code.indexOf("checkWriteLimit(db, caller)"),
    );
    expect(code.indexOf("mayAskApproval(caller)")).toBeLessThan(code.indexOf("db.transaction("));
  });

  it("gives the approval back when nobody is left, by rolling the transaction back", () => {
    const code = sendCode();
    expect(code).toMatch(/if \(messageIds\.length === 0\) \{\s*throw new Rollback\(/);
    expect(code).toContain("error instanceof Rollback");
  });

  it("does not call the queue, SES or the mail builder: it only saves", () => {
    const code = read(join(root, SEND))
      .split("\n")
      .filter((line) => !/^\s*\/\//.test(line))
      .join("\n");
    expect(code).not.toMatch(/enqueue|queue|\.send\(|sendEmail|@altsend\/email|\bses\b/i);
  });

  it("is called by one route only, and the route checks the scope before it calls", () => {
    expect(where(/sendBroadcastAs/).sort()).toEqual([
      "apps/api/src/index.ts",
      SEND,
      "packages/core/src/index.ts",
    ]);
    expect(where(/deps\.sendBroadcast\(/)).toEqual(["apps/api/src/app.ts"]);
    const app = read(join(root, "apps/api/src/app.ts"));
    const route = app.slice(app.indexOf('app.post("/v1/broadcasts/:id/send"'));
    expect(route.indexOf('"broadcasts:send"')).toBeGreaterThan(0);
    expect(route.indexOf('"broadcasts:send"')).toBeLessThan(route.indexOf("deps.sendBroadcast("));
  });

  it("queues marketing mail only after the emails are saved, in one place", () => {
    expect(where(/deps\.enqueueMarketing\(/)).toEqual(["apps/api/src/app.ts"]);
    // The API Worker fills the queue. The pipeline Worker reads it, and puts a held job back on it
    // with a delay (D-106). No other code touches it.
    expect(where(/MARKETING_QUEUE/).filter((file) => !file.endsWith(".d.ts"))).toEqual([
      "apps/api/src/index.ts",
      "apps/pipeline/src/index.ts",
    ]);
    const app = read(join(root, "apps/api/src/app.ts"));
    expect(app.match(/deps\.enqueueMarketing\(/g)).toHaveLength(1);
    expect(app.indexOf("deps.sendBroadcast(")).toBeLessThan(app.indexOf("deps.enqueueMarketing("));
  });

  it("sends to the same people that the approval screen counted", () => {
    const broadcasts = read(join(root, "packages/core/src/broadcasts.ts"));
    const rule = broadcasts.slice(broadcasts.indexOf("export function audienceCondition"));
    expect(rule).toContain('eq(contacts.subscriptionStatus, "subscribed")');
    expect(rule).toContain("from suppressions");
    expect(broadcasts).toMatch(/\.where\(audienceCondition\(accountId, listId\)\)/);
    expect(sendCode()).toContain("audienceCondition(accountId, row.listId)");
  });

  it("has no scope that approves or releases, and no tool that sends a broadcast", () => {
    const keys = read(join(root, "packages/core/src/api-keys.ts"));
    const list = keys.slice(keys.indexOf("API_KEY_SCOPES = ["), keys.indexOf("] as const"));
    expect(list).not.toMatch(
      /approv\w*:(write|decide|approve|reject)|broadcasts:(approve|release)/,
    );
    // The MCP tools never send a broadcast (CLAUDE.md, rule 2). Nothing in that package may reach
    // the send, the scope or the approval kind.
    for (const file of files.map(rel).filter((name) => name.startsWith("packages/mcp/"))) {
      expect(read(join(root, file)), file).not.toMatch(
        /sendBroadcast|broadcasts:send|broadcast_send|enqueueMarketing/,
      );
    }
  });

  it("keeps the approval out of reach of a key: only a person decides", () => {
    expect(
      where(/decideApprovalAs/).filter((file) => !file.startsWith("packages/core/src/")),
    ).toEqual([]);
  });
});

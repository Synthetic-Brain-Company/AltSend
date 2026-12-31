import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A broadcast must not go out without a person (D-101, CLAUDE.md, rule 2). These tests read the
// source as text. They need no database. The behavior is tested in
// packages/core/src/broadcasts.db.test.ts.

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

describe("a broadcast draft cannot send mail", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain("packages/core/src/broadcasts.ts");
  });

  it("does not touch the send queue, SES or the mail builder", () => {
    // Comments are taken out, so a sentence that says "does not send" is not mistaken for code.
    const code = read(join(root, "packages/core/src/broadcasts.ts"))
      .split("\n")
      .filter((line) => !/^\s*\/\//.test(line))
      .join("\n");
    expect(code).not.toMatch(/enqueue|queue|\.send\(|sendEmail|@altsend\/email|\bses\b/i);
  });

  it("opens an approval request of the kind broadcast_send in one place, and uses it in one other", () => {
    // The draft code opens the request. The send code (D-105) uses it. No other code does either.
    expect(where(/kind:\s*"broadcast_send"/).sort()).toEqual([
      "packages/core/src/broadcast-send.ts",
      "packages/core/src/broadcasts.ts",
    ]);
    expect(
      where(/useApproval\(/).filter((file) => read(join(root, file)).includes("broadcast_send")),
    ).toEqual(["packages/core/src/broadcast-send.ts"]);
    expect(
      where(/decideApprovalAs/).filter((file) => !file.startsWith("packages/core/src/")),
    ).toEqual([]);
  });

  it("names the revision in the approval, so an edit needs a new approval", () => {
    const source = read(join(root, "packages/core/src/broadcasts.ts"));
    expect(source).toMatch(/subjectId: `\$\{row\.id\}\.r\$\{row\.revision\}`/);
    const update = source.slice(source.indexOf("export async function updateBroadcastDraftAs"));
    expect(update).toMatch(/revision: sql`\$\{broadcasts\.revision\} \+ 1`/);
  });

  it("asks only after the checks, and a key in the mode blocked cannot ask", () => {
    const source = read(join(root, "packages/core/src/broadcasts.ts"));
    const text = source.slice(source.indexOf("export async function requestBroadcastSendAs"));
    expect(text.indexOf('"broadcasts:write"')).toBeLessThan(text.indexOf("openApproval("));
    expect(text.indexOf("mayAskApproval(caller)")).toBeGreaterThan(0);
    expect(text.indexOf("mayAskApproval(caller)")).toBeLessThan(text.indexOf("openApproval("));
    expect(text.indexOf('domain?.status !== "verified"')).toBeLessThan(
      text.indexOf("openApproval("),
    );
    expect(text.indexOf("recipients === 0")).toBeLessThan(text.indexOf("openApproval("));
  });

  it("counts only stored opt-ins that are not suppressed", () => {
    const source = read(join(root, "packages/core/src/broadcasts.ts"));
    const count = source.slice(source.indexOf("async function countAudience"));
    expect(count).toContain('eq(contacts.subscriptionStatus, "subscribed")');
    expect(count).toContain("not exists");
    expect(count).toContain("from suppressions");
  });

  it("has these broadcast routes, one route that sends an approved draft, one read route for results, and none that approves or releases", () => {
    const app = read(join(root, "apps/api/src/app.ts"));
    const routes = [...app.matchAll(/app\.(get|post|put|patch|delete|all)\(\s*"([^"]+)"/g)].map(
      (match) => `${match[1]?.toUpperCase()} ${match[2]}`,
    );
    expect(routes.filter((route) => route.includes("/broadcasts")).sort()).toEqual([
      "ALL /v1/broadcasts",
      "DELETE /v1/broadcasts/:id",
      // D-130: pulls back an approved send time. It sends nothing and uses no approval.
      "DELETE /v1/broadcasts/:id/schedule",
      "GET /v1/broadcasts",
      "GET /v1/broadcasts/:id",
      // D-116: a read that shows how a broadcast will read. It sends nothing.
      "GET /v1/broadcasts/:id/preview",
      "GET /v1/broadcasts/:id/results",
      "PATCH /v1/broadcasts/:id",
      "POST /v1/broadcasts",
      // D-115: a key stops a broadcast that is sending. It sends and approves nothing.
      "POST /v1/broadcasts/:id/cancel",
      // D-116: a copy is a new draft. It needs its own approval, like any draft.
      "POST /v1/broadcasts/:id/duplicate",
      "POST /v1/broadcasts/:id/request-send",
      // D-127: arms a draft that has a send time. It uses the approval of a person, as a send
      // does, and queues nothing.
      "POST /v1/broadcasts/:id/schedule",
      "POST /v1/broadcasts/:id/send",
    ]);
  });

  it("has scopes to read, write and send, and no scope that approves or releases", () => {
    const keys = read(join(root, "packages/core/src/api-keys.ts"));
    const list = keys.slice(keys.indexOf("API_KEY_SCOPES = ["), keys.indexOf("] as const"));
    expect(list).toContain('"broadcasts:read"');
    expect(list).toContain('"broadcasts:write"');
    expect(list).toContain('"broadcasts:send"');
    expect(list).not.toMatch(/broadcasts:(approve|release)/);
    expect(list).not.toMatch(/approv\w*:(write|decide|approve|reject)/);
  });

  it("does not deliver to a contact from broadcast code: the delivery Workers know no broadcast yet", () => {
    const mentions = where(/\bbroadcasts?\b/i).filter((file) => !file.endsWith(".d.ts"));
    expect(mentions.filter((file) => file.startsWith("apps/pipeline/"))).toEqual([]);
    expect(mentions.filter((file) => file.startsWith("apps/edge/"))).toEqual([]);
  });
});

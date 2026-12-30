import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The words cleanup of marketing sends (D-128). It deletes private text, so these tests check that
// only one function does it, that only an ended send is touched, that a send with an email still
// waiting keeps its words, and that nothing but the timer can start it. They read the source as
// text and need no database. The behavior is tested in packages/core/src/delete-old-words.db.test.ts.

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
// The source without its comments, so a comment cannot hide or fake a match.
const code = (path: string) =>
  read(join(root, path))
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");

const CLEANUP = "packages/core/src/delete-old-words.ts";

describe("the words cleanup deletes only what it should", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain(CLEANUP);
  });

  it("is the only code that sets the time the words were deleted", () => {
    expect(where(/wordsDeletedAt:\s/).sort()).toEqual([CLEANUP, "packages/db/src/schema.ts"]);
    // Nobody else empties the text of a broadcast.
    expect(where(/bodyText:\s*""/)).toEqual([CLEANUP]);
  });

  it("touches only a broadcast that is over, never a draft or one that is sending", () => {
    const text = code(CLEANUP);
    expect(text).toContain('const ENDED = ["sent", "cancelled", "discarded"] as const;');
    expect(text).not.toMatch(/"draft"|"sending"/);
    // Both the look and the change use the list.
    expect(text.match(/inArray\(broadcasts\.status, \[\.\.\.ENDED\]\)/g)?.length).toBe(2);
  });

  it("keeps the words while an email is queued, in the look and again in the change", () => {
    const text = code(CLEANUP);
    expect(text).toContain("m.status = 'queued'");
    expect(text).toMatch(/m\.broadcast_id = \$\{broadcasts\.id\}/);
    expect(text.match(/sql`not \$\{WAITING\}`/g)?.length).toBe(2);
  });

  it("changes one broadcast of one account at a time, and checks the account", () => {
    const text = code(CLEANUP);
    expect(text).toContain("eq(broadcasts.accountId, accountId)");
    expect(text).toContain("eq(broadcasts.id, id)");
    expect(text).toContain("isNull(broadcasts.wordsDeletedAt)");
  });

  it("does not look at a stream, a message body or a transactional email", () => {
    const text = code(CLEANUP);
    expect(text).not.toMatch(/transactional|\.insert\(messages\)|update\(messages\)/i);
    expect(text).not.toMatch(/useApproval|openApproval|enqueue|queue\.|sendEmail|@altsend\/email/);
  });

  it("writes one entry by the system, with the ID and no text", () => {
    const text = code(CLEANUP);
    expect(text).toContain('actorType: "system"');
    expect(text).toContain('action: "broadcast.words_deleted"');
    expect(text).toContain("targetId: id");
    expect(text).not.toMatch(/bodyText\s*[,}]|metadata/);
  });

  it("is started by the timer of the pipeline Worker and by nothing else", () => {
    expect(where(/deleteOldBroadcastWords/).sort()).toEqual(
      [CLEANUP, "apps/pipeline/src/index.ts", "packages/core/src/index.ts"].sort(),
    );
    // The API Worker has no way to wipe words, and no route does.
    for (const file of files.map(rel)) {
      if (file.startsWith("apps/api/")) {
        expect(read(join(root, file)), file).not.toMatch(
          /deleteOldBroadcastWords|broadcast\.words_deleted/,
        );
      }
    }
    const pipeline = code("apps/pipeline/src/index.ts");
    expect(pipeline).toMatch(/const LATER_JOBS = \[runScheduledSendJob, runWordsCleanupJob\];/);
  });

  it("is off until the days are set, and does not open the database before that", () => {
    const settings = code("apps/pipeline/src/pipeline-settings.ts");
    const reader = settings.slice(settings.indexOf("export function readWordsCleanupConfig"));
    expect(reader.slice(0, 400)).toContain('if (days === undefined || days === "") return null;');
    const pipeline = code("apps/pipeline/src/index.ts");
    const job = pipeline.slice(pipeline.indexOf("async function runWordsCleanupJob"));
    expect(job.indexOf("if (config === null) return;")).toBeGreaterThan(-1);
    expect(job.indexOf("if (config === null) return;")).toBeLessThan(job.indexOf("createDb("));
  });

  it("logs counts only", () => {
    const pipeline = code("apps/pipeline/src/index.ts");
    const job = pipeline.slice(pipeline.indexOf("async function runWordsCleanupJob"));
    expect(job).toContain('JSON.stringify({ event: "words_cleanup", ...summary })');
    expect(job).not.toMatch(/console\.log\([^)]*(accountId|broadcastId|id\b|bodyText)/);
  });

  it("is not known to the transactional code", () => {
    for (const name of [
      "packages/core/src/send-transactional.ts",
      "packages/core/src/send-transactional-as.ts",
      "packages/core/src/deliver-message.ts",
    ]) {
      expect(read(join(root, name)), name).not.toMatch(
        /wordsDeletedAt|wordsDeleted\b|delete-old-words/,
      );
    }
  });
});

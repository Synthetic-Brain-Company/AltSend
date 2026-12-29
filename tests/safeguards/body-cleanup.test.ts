import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The body cleanup (D-109). Only the cleanup job can delete a body, only an email that ended loses
// its body, and nothing is deleted until a setting turns the job on. These tests read the source
// as text. They need no database. The behavior is tested in
// packages/core/src/delete-old-bodies.db.test.ts and
// apps/pipeline/src/body-cleanup.workers.test.ts.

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
const read = (path: string) => readFileSync(path, "utf8");
const rel = (path: string) => path.slice(root.length + 1).replaceAll("\\", "/");
const where = (pattern: RegExp) => files.filter((file) => pattern.test(read(file))).map(rel);
const text = (path: string) => read(join(root, path));

describe("the body cleanup is the only way to delete a body", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain("packages/core/src/delete-old-bodies.ts");
  });

  it("makes the eraser only in the pipeline Worker, and only for the cleanup job", () => {
    expect(where(/createR2BodyEraser\(/)).toEqual([
      "apps/pipeline/src/index.ts",
      "packages/core/src/body-store.ts",
    ]);
    const index = text("apps/pipeline/src/index.ts");
    const job = index.slice(
      index.indexOf("async function runBodyCleanupJob"),
      index.indexOf("export default {"),
    );
    expect(job).toContain("createR2BodyEraser(env.BODIES)");
    expect(index.match(/createR2BodyEraser\(/g)).toHaveLength(1);
  });

  it("gives the API Worker no way to delete a body", () => {
    expect(
      where(/deleteOldBodies|BodyEraser|BODIES\.delete/).filter((f) => f.startsWith("apps/api")),
    ).toEqual([]);
  });

  it("keeps the eraser out of the code that sends, delivers and sweeps", () => {
    for (const path of [
      "packages/core/src/send-transactional.ts",
      "packages/core/src/deliver-message.ts",
      "packages/core/src/deliver-marketing.ts",
      "packages/core/src/sweep-queued.ts",
      "apps/pipeline/src/queue-handler.ts",
      "apps/pipeline/src/sweep.ts",
    ]) {
      expect(text(path), path).not.toMatch(/BodyEraser|deleteOldBodies|body_deleted/);
    }
  });

  it("calls the cleanup function from the pipeline Worker only", () => {
    expect(
      where(/\bdeleteOldBodies\b/).filter(
        (file) => !file.startsWith("packages/core/src/delete-old"),
      ),
    ).toEqual(["apps/pipeline/src/index.ts", "packages/core/src/index.ts"]);
  });

  it("leaves out an email that is queued, in the search and in the mark", () => {
    const source = text("packages/core/src/delete-old-bodies.ts");
    expect(source.match(/ne\(messages\.status, "queued"\)/g)).toHaveLength(2);
    expect(source.match(/isNull\(messages\.bodyDeletedAt\)/g)).toHaveLength(2);
  });

  it("deletes the body before it marks the email, so a failed delete is tried again", () => {
    const source = text("packages/core/src/delete-old-bodies.ts");
    expect(source.indexOf("deps.bodies.delete(")).toBeGreaterThan(-1);
    expect(source.indexOf("deps.bodies.delete(")).toBeLessThan(source.indexOf(".update(messages)"));
  });

  it("scopes the mark to the account of the email, and writes no address into the log", () => {
    const source = text("packages/core/src/delete-old-bodies.ts");
    expect(source).toMatch(/eq\(messages\.accountId, accountId\)/);
    expect(source).toContain('actorType: "system"');
    expect(source).not.toMatch(/\.email\b|subject|fromAddress|bodyText/);
  });

  it("has no retention time or batch size written in the code", () => {
    const withoutComments = (source: string) => source.replace(/\/\/.*$/gm, "");
    const core = withoutComments(text("packages/core/src/delete-old-bodies.ts"));
    expect(core).not.toMatch(/\b\d{2,}\b/);
    const index = text("apps/pipeline/src/index.ts");
    const job = withoutComments(
      index.slice(
        index.indexOf("async function runBodyCleanupJob"),
        index.indexOf("export default {"),
      ),
    );
    expect(job).not.toMatch(/\b\d{2,}\b/);
  });

  it("is off until BODY_RETENTION_DAYS is set, and the job returns before it opens the database", () => {
    const settings = text("apps/pipeline/src/pipeline-settings.ts");
    expect(settings).toMatch(/if \(days === undefined \|\| days === ""\) return null;/);
    const index = text("apps/pipeline/src/index.ts");
    const job = index.slice(
      index.indexOf("async function runBodyCleanupJob"),
      index.indexOf("export default {"),
    );
    expect(job.indexOf("if (config === null) return;")).toBeGreaterThan(-1);
    expect(job.indexOf("if (config === null) return;")).toBeLessThan(job.indexOf("createDb("));
  });

  // The approval expiry (D-114) runs after it. The body cleanup still comes after the first three.
  it("runs after the first three jobs in the timer, so they keep their place", () => {
    const index = text("apps/pipeline/src/index.ts");
    expect(index).toContain(
      "[runAutoPauseJob, runSweepJob, runBodyCleanupJob, runApprovalExpiryJob]",
    );
  });

  it("logs counts only", () => {
    const index = text("apps/pipeline/src/index.ts");
    const job = index.slice(
      index.indexOf("async function runBodyCleanupJob"),
      index.indexOf("export default {"),
    );
    expect(job).toContain('JSON.stringify({ event: "body_cleanup", ...summary })');
    expect(job).not.toMatch(/console\.log\([^)]*(accountId|messageId|error)/);
  });
});

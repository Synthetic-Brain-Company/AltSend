import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The sign-in clean-up and invite-only sign-up (D-154). These tests read the source as text, like
// the other tests in this folder. They need no database. The behavior is tested in
// packages/core/src/clean-sign-in.db.test.ts, apps/pipeline/src/sign-in-cleanup.workers.test.ts,
// packages/auth/src/sign-up-mode.db.test.ts and apps/api/src/sign-up-mode.workers.test.ts.

const root = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const code = (path: string) =>
  read(path)
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");

describe("the sign-in clean-up only deletes what has ended", () => {
  const core = code("packages/core/src/clean-sign-in.ts");
  const invites = code("packages/core/src/team-invites.ts");
  const pipeline = code("apps/pipeline/src/index.ts");

  it("deletes from three tables in the file of the clean-up, and from no other", () => {
    expect([...core.matchAll(/\.delete\((\w+)\)/g)].map((match) => match[1])).toEqual([
      "session",
      "rateLimit",
      "verification",
    ]);
    expect(core).not.toMatch(/\.update\(|\.insert\(/);
  });

  it("deletes only a row that ended before the cutoff, and never an open one", () => {
    expect(core).toContain("lt(session.expiresAt, cutoff)");
    expect(core).toContain("lt(rateLimit.lastRequest, cutoff.getTime())");
    expect(core).toContain("lt(verification.expiresAt, cutoff)");
    expect(core).toContain("const cutoff = new Date(now.getTime() - input.retentionMs);");
    // Each delete is limited to the batch, the oldest first.
    expect(core.match(/\.limit\(input\.batchSize\)/g)).toHaveLength(3);
    const from = invites.indexOf("export async function deleteFinishedInvites");
    const fn = invites.slice(from);
    expect(fn).toMatch(
      /coalesce\(\$\{memberInvites\.acceptedAt\}, \$\{memberInvites\.revokedAt\}, \$\{memberInvites\.expiresAt\}\)/,
    );
    expect(fn).toMatch(/< \$\{input\.before\.toISOString\(\)\}::timestamptz/);
    expect(fn).toContain(".limit(input.limit)");
  });

  it("never reads or logs an address, a token or a name", () => {
    expect(core).not.toMatch(/email|ipAddress|token|\.name\b|console\./i);
    expect(core).toContain("return {\n    sessions: sessions.length,");
  });

  it("is called by the timer and by nothing else", () => {
    const users = ["apps/pipeline/src/index.ts", "apps/api/src/index.ts", "apps/edge/src/index.ts"]
      .filter((file) => /\bcleanSignIn\b/.test(read(file)))
      .sort();
    expect(users).toEqual(["apps/pipeline/src/index.ts"]);
  });

  it("is off, and does not open the database, until the setting is set", () => {
    const start = pipeline.indexOf("async function runSignInCleanupJob(");
    expect(start).toBeGreaterThan(-1);
    const job = pipeline.slice(start, pipeline.indexOf("\n}\n", start));
    const config = job.indexOf("const config = readSignInCleanupConfig(env);");
    const off = job.indexOf("if (config === null) return;");
    const open = job.indexOf("createDb(connectionString)");
    expect(config).toBeGreaterThan(-1);
    expect(off).toBeGreaterThan(config);
    expect(open).toBeGreaterThan(off);
    expect(job).toContain('console.log(JSON.stringify({ event: "sign_in_cleanup", ...summary }));');
    expect(job).toContain("await close();");
  });

  it("runs after every other job, in its own loop, and a failure does not stop the others", () => {
    expect(pipeline).toContain("const HOUSEKEEPING_JOBS = [runSignInCleanupJob];");
    const timer = pipeline.slice(pipeline.indexOf("async scheduled("));
    const last = timer.indexOf("for (const job of LAST_JOBS)");
    const housekeeping = timer.indexOf("for (const job of HOUSEKEEPING_JOBS)");
    expect(housekeeping).toBeGreaterThan(last);
    const loop = timer.slice(housekeeping, timer.indexOf("\n    }\n", housekeeping));
    expect(loop).toContain("try {");
    expect(loop).toContain("failures.push(error);");
  });

  it("is not turned on by a value in the config file", () => {
    for (const file of ["apps/pipeline/wrangler.jsonc", "apps/api/wrangler.jsonc"]) {
      expect(read(file), file).not.toMatch(/^\s*"SIGN_IN_RETENTION_DAYS"/m);
    }
  });
});

describe("invite-only sign-up", () => {
  const auth = code("packages/auth/src/create-auth.ts");

  it("checks for an open invite in the one place that makes a person", () => {
    const start = auth.indexOf("before: async (person: { email: string }) => {");
    expect(start).toBeGreaterThan(-1);
    const hook = auth.slice(start, auth.indexOf("after:", start));
    expect(hook).toContain("if (config.inviteOnlySignUp !== true) return;");
    expect(hook).toContain("person.email.trim().toLowerCase()");
    expect(hook).toContain("eq(memberInvites.email, email)");
    expect(hook).toContain("isNull(memberInvites.acceptedAt)");
    expect(hook).toContain("isNull(memberInvites.revokedAt)");
    expect(hook).toContain("gt(memberInvites.expiresAt, new Date())");
    expect(hook).toContain('code: "SIGN_UP_CLOSED"');
    expect(hook).toContain("if (!open) {");
    // It changes nothing: it only reads.
    expect(hook).not.toMatch(/\.(insert|update|delete)\(/);
  });

  it("is off unless the setting says invite_only, and any other word is a setup error", () => {
    const settings = code("packages/auth/src/settings.ts");
    expect(settings).toContain('signUp === "invite_only" ? { inviteOnlySignUp: true } : {}');
    expect(settings).toContain('signUp !== "open" && signUp !== "invite_only"');
  });
});

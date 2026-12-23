import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";

// Runs the real script (`src/pending-migrations.ts`) against a migrated Postgres. Run
// `pnpm db:migrate:local`, then `pnpm test:db`. It only reads from your database. For the case of
// a database with nothing in it, it makes a new empty one and removes it again.
const fromEnvironment = process.env.DATABASE_URL;
if (!fromEnvironment) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}
const connectionString: string = fromEnvironment;

const script = fileURLToPath(new URL("./pending-migrations.ts", import.meta.url));
const realDir = fileURLToPath(new URL("../migrations", import.meta.url));
const journalLength = (
  JSON.parse(readFileSync(join(realDir, "meta", "_journal.json"), "utf8")) as {
    entries: unknown[];
  }
).entries.length;

// `url` null means: no DATABASE_URL at all.
function run(args: string[], url: string | null = connectionString) {
  const env: Record<string, string | undefined> = {
    ...process.env,
    DATABASE_URL: url ?? undefined,
  };
  const result = spawnSync(process.execPath, [script, ...args], { env, encoding: "utf8" });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

const scratch: string[] = [];

// A copy of the real migrations folder with one more migration at the end. It is newer than every
// real one, so a database that is up to date has not run it.
function folderWithExtra(sql: string | null): string {
  const dir = mkdtempSync(join(tmpdir(), "pending-"));
  scratch.push(dir);
  cpSync(realDir, dir, { recursive: true });
  const journalPath = join(dir, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
    entries: Array<Record<string, unknown>>;
  };
  journal.entries.push({
    idx: journal.entries.length,
    version: "7",
    when: 9_999_999_999_999,
    tag: "9999_extra",
    breakpoints: true,
  });
  writeFileSync(journalPath, JSON.stringify(journal, null, 2));
  if (sql !== null) writeFileSync(join(dir, "9999_extra.sql"), sql);
  return dir;
}

afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe("pending-migrations", () => {
  it("finds nothing pending in a database that is up to date", () => {
    const result = run([]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("Migrations not run yet: 0");
    expect(run(["--expect-none"]).code).toBe(0);
  });

  it("lists a new migration that only adds, and lets it through", () => {
    const dir = folderWithExtra('ALTER TABLE "accounts" ADD COLUMN "note" text;');
    const result = run(["--dir", dir]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("Migrations not run yet: 1");
    expect(result.out).toContain("9999_extra");
    expect(result.out).not.toContain("DELETES OR CHANGES DATA");
  });

  it("stops when a pending migration deletes data, and says which", () => {
    const dir = folderWithExtra('ALTER TABLE "accounts" DROP COLUMN "name";');
    const result = run(["--dir", dir]);
    expect(result.code).toBe(1);
    expect(result.out).toContain("9999_extra  DELETES OR CHANGES DATA: DROP");
    expect(result.err).toContain("start this job by hand");
  });

  it("lets a migration that deletes data through when it is allowed", () => {
    const dir = folderWithExtra('ALTER TABLE "accounts" DROP COLUMN "name";');
    const result = run(["--dir", dir, "--allow-destructive"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("DELETES OR CHANGES DATA: DROP");
  });

  it("stops after an update if something is still pending", () => {
    const dir = folderWithExtra('ALTER TABLE "accounts" ADD COLUMN "note" text;');
    const result = run(["--dir", dir, "--expect-none"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("still pending");
  });

  it("lists every migration for a database that has none", async () => {
    const empty = new URL(connectionString);
    const name = `pending_test_${Date.now()}`;
    empty.pathname = `/${name}`;
    const admin = postgres(connectionString, { max: 1 });
    try {
      await admin.unsafe(`create database ${name}`);
      const result = run([], empty.toString());
      expect(result.code).toBe(0);
      expect(result.out).toContain(`Migrations not run yet: ${journalLength}`);
      expect(run(["--expect-none"], empty.toString()).code).toBe(1);
    } finally {
      await admin.unsafe(`drop database if exists ${name}`);
      await admin.end({ timeout: 5 });
    }
  });

  it("fails with exit code 2 when there is no database address", () => {
    const result = run([], null);
    expect(result.code).toBe(2);
    expect(result.err).toContain("DATABASE_URL is not set");
  });

  it("fails with exit code 2 when it cannot connect, and never prints the address", () => {
    const result = run([], "postgres://someone:s3cr3t-pw@localhost:1/nothing");
    expect(result.code).toBe(2);
    expect(result.err).toContain("Could not read the migration table");
    for (const text of [result.out, result.err]) {
      expect(text).not.toContain("s3cr3t-pw");
      expect(text).not.toContain("someone");
    }
  });

  it("fails with exit code 2 when a pending migration is in the list but its file is missing", () => {
    const dir = folderWithExtra(null);
    const result = run(["--dir", dir]);
    expect(result.code).toBe(2);
    expect(result.err).toContain("9999_extra.sql is in the list but cannot be read");
  });

  it("fails with exit code 2 when the migration list cannot be read", () => {
    const result = run(["--dir", join(tmpdir(), "no-such-folder-for-pending")]);
    expect(result.code).toBe(2);
    expect(result.err).toContain("Could not read the migration list");
  });
});

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

// Runs the real script (`src/check-migration-label.ts`) in small git repositories that the test
// builds. No database and no network.
const script = fileURLToPath(new URL("./check-migration-label.ts", import.meta.url));
const MIGRATIONS = "packages/db/migrations";
const SAFE = 'ALTER TABLE "secret_table_xyz" ADD COLUMN "note" text;\n';
const DESTRUCTIVE = 'ALTER TABLE "secret_table_xyz" DROP COLUMN "note";\n';

const repos: string[] = [];
afterAll(() => {
  for (const dir of repos) rmSync(dir, { recursive: true, force: true });
});

function git(dir: string, ...args: string[]): string {
  const result = spawnSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.org",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { encoding: "utf8" },
  );
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function write(dir: string, path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

function remove(dir: string, path: string): void {
  rmSync(join(dir, path));
}

// A repository with one old migration. `change` edits it, and the result is the head commit.
// The base is the first commit.
function pullRequest(change: (dir: string) => void): { dir: string; base: string; head: string } {
  const dir = mkdtempSync(join(tmpdir(), "label-"));
  repos.push(dir);
  git(dir, "init", "-q", "-b", "main");
  write(dir, `${MIGRATIONS}/0000_old.sql`, 'CREATE TABLE "old_one" ("id" text);\n');
  write(dir, "README.md", "x\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  const base = git(dir, "rev-parse", "HEAD");
  change(dir);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "head");
  return { dir, base, head: git(dir, "rev-parse", "HEAD") };
}

function run(
  dir: string,
  base: string,
  head: string,
  hasLabel: string,
  extra: Partial<Record<"label" | "base" | "head", string>> = {},
) {
  const result = spawnSync(
    process.execPath,
    [
      script,
      "--base",
      extra.base ?? base,
      "--head",
      extra.head ?? head,
      "--label",
      extra.label ?? "destructive-migration",
      "--has-label",
      hasLabel,
    ],
    { cwd: dir, encoding: "utf8" },
  );
  return { code: result.status, out: result.stdout, err: result.stderr };
}

describe("check-migration-label", () => {
  it("passes when no migration changed", () => {
    const { dir, base, head } = pullRequest((d) => write(d, "README.md", "y\n"));
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(0);
    expect(result.out).toContain("added or changed in this pull request: 0");
  });

  it("passes a new migration that only adds, with no label", () => {
    const { dir, base, head } = pullRequest((d) => write(d, `${MIGRATIONS}/0001_new.sql`, SAFE));
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(0);
    expect(result.out).toContain(`${MIGRATIONS}/0001_new.sql`);
    expect(result.out).not.toContain("DELETES OR CHANGES DATA");
    expect(result.out).toContain("No label is needed.");
  });

  it("fails a new migration that deletes data, with no label, and says which file", () => {
    const { dir, base, head } = pullRequest((d) =>
      write(d, `${MIGRATIONS}/0001_new.sql`, DESTRUCTIVE),
    );
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(1);
    expect(result.out).toContain(`${MIGRATIONS}/0001_new.sql  DELETES OR CHANGES DATA: DROP`);
    expect(result.err).toContain('no "destructive-migration" label');
    expect(result.err).toContain("ask Mridu to add the label");
    expect(result.err).toContain("A migration above deletes or changes data");
  });

  it("passes the same migration when the label is there", () => {
    const { dir, base, head } = pullRequest((d) =>
      write(d, `${MIGRATIONS}/0001_new.sql`, DESTRUCTIVE),
    );
    const result = run(dir, base, head, "true");
    expect(result.code).toBe(0);
    expect(result.out).toContain("DELETES OR CHANGES DATA: DROP");
    expect(result.out).toContain('The label "destructive-migration" is on this pull request.');
  });

  it("passes with the label when no migration needs it, and says so", () => {
    const { dir, base, head } = pullRequest((d) => write(d, `${MIGRATIONS}/0001_new.sql`, SAFE));
    const result = run(dir, base, head, "true");
    expect(result.code).toBe(0);
    expect(result.out).toContain("but no migration needs it");
  });

  it("fails a change to an old migration file that now deletes data", () => {
    const { dir, base, head } = pullRequest((d) =>
      write(d, `${MIGRATIONS}/0000_old.sql`, DESTRUCTIVE),
    );
    expect(run(dir, base, head, "false").code).toBe(1);
  });

  it("names only the files that need the label, and says so in the plural", () => {
    const { dir, base, head } = pullRequest((d) => {
      write(d, `${MIGRATIONS}/0001_safe.sql`, SAFE);
      write(d, `${MIGRATIONS}/0002_bad.sql`, "TRUNCATE TABLE old_one;\n");
      write(d, `${MIGRATIONS}/0003_bad.sql`, "DELETE FROM old_one;\n");
    });
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(1);
    expect(result.out).toContain(`${MIGRATIONS}/0002_bad.sql  DELETES OR CHANGES DATA: TRUNCATE`);
    expect(result.out).toContain(
      `${MIGRATIONS}/0003_bad.sql  DELETES OR CHANGES DATA: DELETE FROM`,
    );
    expect(result.out).not.toContain("0001_safe.sql  DELETES");
    expect(result.err).toContain("Migrations above delete or change data");
  });

  it("does not check a migration file that was deleted", () => {
    const { dir, base, head } = pullRequest((d) => remove(d, `${MIGRATIONS}/0000_old.sql`));
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(0);
    expect(result.out).toContain("added or changed in this pull request: 0");
  });

  it("does not check SQL outside the migrations folder", () => {
    const { dir, base, head } = pullRequest((d) => {
      write(d, "docs/example.sql", DESTRUCTIVE);
      write(d, "packages/db/other.sql", DESTRUCTIVE);
      write(d, `${MIGRATIONS}/meta/0001_snapshot.json`, '{"note":"DROP TABLE x"}\n');
      // A file in the migrations folder that is not SQL is never run, so it is never read.
      write(d, `${MIGRATIONS}/notes.txt`, "DROP TABLE x;\n");
    });
    expect(run(dir, base, head, "false").code).toBe(0);
  });

  it("finds a file with spaces in its name", () => {
    const { dir, base, head } = pullRequest((d) =>
      write(d, `${MIGRATIONS}/0001 odd name.sql`, DESTRUCTIVE),
    );
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(1);
    expect(result.out).toContain("0001 odd name.sql  DELETES OR CHANGES DATA");
  });

  it("shows a name with a new line in quotes, so a log cannot get fake lines", () => {
    const odd = `${MIGRATIONS}/0001_x\n::error::fake.sql`;
    const { dir, base, head } = pullRequest((d) => write(d, odd, DESTRUCTIVE));
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(1);
    expect(result.out).toContain(
      `"${MIGRATIONS}/0001_x\\n::error::fake.sql"  DELETES OR CHANGES DATA`,
    );
    // No line of the output starts with the fake command.
    expect(result.out.split("\n").some((line) => line.startsWith("::"))).toBe(false);
  });

  it("shows a safe file with an odd name in quotes too", () => {
    const odd = `${MIGRATIONS}/0002 caf\u00e9.sql`;
    const { dir, base, head } = pullRequest((d) => write(d, odd, SAFE));
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(0);
    expect(result.out).toContain(`  "${MIGRATIONS}/0002 caf\\u00e9.sql"\n`);
  });

  it("blames only what the pull request changed, not what main got in the meantime", () => {
    // main: base commit A, then a commit M with a data-deleting migration.
    // pull request: branched from A, adds only a safe migration.
    const { dir, base: a } = pullRequest(() => undefined);
    git(dir, "checkout", "-q", "-b", "feature", a);
    write(dir, `${MIGRATIONS}/0001_safe.sql`, SAFE);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "feature");
    const head = git(dir, "rev-parse", "HEAD");
    git(dir, "checkout", "-q", "main");
    write(dir, `${MIGRATIONS}/0009_on_main.sql`, DESTRUCTIVE);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "main moved");
    const mainTip = git(dir, "rev-parse", "HEAD");
    const result = run(dir, mainTip, head, "false");
    expect(result.code).toBe(0);
    expect(result.out).toContain("0001_safe.sql");
    expect(result.out).not.toContain("0009_on_main.sql");
  });

  it("does not blame the pull request for a file that only main changed", () => {
    // An old migration X already deletes data. The pull request branch was made while X was like
    // that and does not touch X. Meanwhile main changed X. Reading the head of the pull request
    // still shows the old X, but the pull request did not change it.
    const {
      dir,
      base: first,
      head: withX,
    } = pullRequest((d) => write(d, `${MIGRATIONS}/0005_x.sql`, DESTRUCTIVE));
    expect(first).not.toBe(withX);
    git(dir, "checkout", "-q", "-b", "feature", withX);
    write(dir, `${MIGRATIONS}/0006_safe.sql`, SAFE);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "feature");
    const head = git(dir, "rev-parse", "HEAD");
    git(dir, "checkout", "-q", "main");
    write(dir, `${MIGRATIONS}/0005_x.sql`, SAFE);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "main changed X");
    const mainTip = git(dir, "rev-parse", "HEAD");
    const result = run(dir, mainTip, head, "false");
    expect(result.code).toBe(0);
    expect(result.out).toContain("0006_safe.sql");
    expect(result.out).not.toContain("0005_x.sql");
  });

  it("never prints the SQL", () => {
    const { dir, base, head } = pullRequest((d) =>
      write(d, `${MIGRATIONS}/0001_new.sql`, DESTRUCTIVE),
    );
    for (const hasLabel of ["true", "false"]) {
      const result = run(dir, base, head, hasLabel);
      expect(result.out + result.err).not.toContain("secret_table_xyz");
    }
  });

  it("fails with exit code 2 for a value that is not a full commit id", () => {
    const { dir, base, head } = pullRequest(() => undefined);
    expect(run(dir, base, head, "false", { base: "main" }).code).toBe(2);
    expect(run(dir, base, head, "false", { head: "HEAD" }).code).toBe(2);
    expect(run(dir, base, head, "false", { base: `${base.slice(0, 39)}` }).code).toBe(2);
    expect(run(dir, base, head, "false", { head: `${head}; touch x` }).code).toBe(2);
  });

  it("fails with exit code 2 for a commit that does not exist", () => {
    const { dir, base } = pullRequest(() => undefined);
    const result = run(dir, base, "1".repeat(40), "false");
    expect(result.code).toBe(2);
    expect(result.err).toContain("Could not read the pull request with git");
  });

  it("fails with exit code 2 for a label name or a flag that is not allowed", () => {
    const { dir, base, head } = pullRequest(() => undefined);
    expect(run(dir, base, head, "yes").code).toBe(2);
    expect(run(dir, base, head, "false", { label: "bad; label" }).code).toBe(2);
    expect(run(dir, base, head, "false", { label: "" }).code).toBe(2);
    expect(run(dir, base, head, "false", { label: "x".repeat(51) }).code).toBe(2);
  });

  it("fails with exit code 2 when an option is missing", () => {
    const { dir, base } = pullRequest(() => undefined);
    const result = spawnSync(process.execPath, [script, "--base", base], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("needs a value");
  });
});

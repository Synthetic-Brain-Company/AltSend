import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

// Runs the real script (`src/check-migration-edits.ts`) in small git repositories that the test
// builds. No database and no network.
const script = fileURLToPath(new URL("./check-migration-edits.ts", import.meta.url));
const FOLDER = "packages/db/migrations";
const JOURNAL = `${FOLDER}/meta/_journal.json`;
const SECRET = "secret_table_xyz";

const entry = (idx: number, tag: string, when: number) => ({
  idx,
  version: "7",
  when,
  tag,
  breakpoints: true,
});
const journalText = (entries: unknown[], extra: Record<string, unknown> = {}) =>
  `${JSON.stringify({ version: "7", dialect: "postgresql", ...extra, entries }, null, 2)}\n`;
const BASE_ENTRIES = [entry(0, "0000_old", 1000), entry(1, "0001_old", 2000)];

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

// A repository with two old migrations, a list file and one snapshot. `change` edits it, and the
// result is the head commit. The base is the first commit.
function pullRequest(change: (dir: string) => void): { dir: string; base: string; head: string } {
  const dir = mkdtempSync(join(tmpdir(), "edit-"));
  repos.push(dir);
  git(dir, "init", "-q", "-b", "main");
  write(dir, `${FOLDER}/0000_old.sql`, `CREATE TABLE "${SECRET}" ("id" text);\n`);
  write(dir, `${FOLDER}/0001_old.sql`, `ALTER TABLE "${SECRET}" ADD COLUMN "note" text;\n`);
  write(dir, `${FOLDER}/meta/0000_snapshot.json`, '{"id":"a"}\n');
  write(dir, JOURNAL, journalText(BASE_ENTRIES));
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
      extra.label ?? "approved-migration-edit",
      "--has-label",
      hasLabel,
    ],
    { cwd: dir, encoding: "utf8" },
  );
  return { code: result.status, out: result.stdout, err: result.stderr };
}

// The usual good change: a new migration, a new snapshot, and a longer list.
function addMigration(dir: string): void {
  write(dir, `${FOLDER}/0002_new.sql`, `ALTER TABLE "${SECRET}" ADD COLUMN "more" text;\n`);
  write(dir, `${FOLDER}/meta/0002_snapshot.json`, '{"id":"c"}\n');
  write(dir, JOURNAL, journalText([...BASE_ENTRIES, entry(2, "0002_new", 3000)]));
}

describe("check-migration-edits", () => {
  it("passes when no migration file changed", () => {
    const { dir, base, head } = pullRequest((d) => write(d, "README.md", "y\n"));
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(0);
    expect(result.out).toContain("migration files that are already in main: 0");
    expect(result.out).toContain("No label is needed.");
  });

  it("passes a new migration with its snapshot and a longer list", () => {
    const { dir, base, head } = pullRequest(addMigration);
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(0);
    expect(result.out).toContain("already in main: 0");
  });

  it("fails a change to an old migration file, and says which", () => {
    const { dir, base, head } = pullRequest((d) =>
      write(d, `${FOLDER}/0001_old.sql`, `ALTER TABLE "${SECRET}" ADD COLUMN "other" text;\n`),
    );
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(1);
    expect(result.out).toContain(`${FOLDER}/0001_old.sql  was changed.`);
    expect(result.err).toContain("Make a new migration instead");
    expect(result.err).toContain('"approved-migration-edit" label');
  });

  it("fails a change to an old snapshot", () => {
    const { dir, base, head } = pullRequest((d) =>
      write(d, `${FOLDER}/meta/0000_snapshot.json`, '{"id":"z"}\n'),
    );
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(1);
    expect(result.out).toContain("meta/0000_snapshot.json  was changed.");
  });

  it("fails a deleted migration file", () => {
    const { dir, base, head } = pullRequest((d) => rmSync(join(d, `${FOLDER}/0000_old.sql`)));
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(1);
    expect(result.out).toContain(`${FOLDER}/0000_old.sql  was deleted.`);
  });

  it("fails a migration file that was replaced by a link, because its type changed", () => {
    const { dir, base, head } = pullRequest((d) => {
      rmSync(join(d, `${FOLDER}/0000_old.sql`));
      symlinkSync("0001_old.sql", join(d, `${FOLDER}/0000_old.sql`));
    });
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(1);
    expect(result.out).toContain(`${FOLDER}/0000_old.sql  changed its type.`);
  });

  it("fails a renamed migration file, as a deleted one", () => {
    const { dir, base, head } = pullRequest((d) =>
      renameSync(join(d, `${FOLDER}/0000_old.sql`), join(d, `${FOLDER}/0000_renamed.sql`)),
    );
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(1);
    expect(result.out).toContain(`${FOLDER}/0000_old.sql  was deleted.`);
    expect(result.out).not.toContain("0000_renamed.sql  ");
  });

  it("fails when an old entry in the list was changed", () => {
    const { dir, base, head } = pullRequest((d) =>
      write(d, JOURNAL, journalText([entry(0, "0000_old", 1000), entry(1, "0001_old", 2500)])),
    );
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(1);
    expect(result.out).toContain(`${JOURNAL}  Entry 1 (0001_old) was changed.`);
  });

  it("fails when an old entry was removed from the list", () => {
    const { dir, base, head } = pullRequest((d) =>
      write(d, JOURNAL, journalText([BASE_ENTRIES[0]])),
    );
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(1);
    expect(result.out).toContain(`${JOURNAL}  Entry 1 (0001_old) was removed.`);
  });

  it("fails when a setting at the top of the list changed", () => {
    const { dir, base, head } = pullRequest((d) =>
      write(d, JOURNAL, journalText(BASE_ENTRIES, { dialect: "mysql" })),
    );
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(1);
    expect(result.out).toContain("A setting at the top of the migration list was changed.");
  });

  it("fails when the list is no longer valid JSON, and does not stop on it", () => {
    const { dir, base, head } = pullRequest((d) => write(d, JOURNAL, "{ not json"));
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(1);
    expect(result.out).toContain(`${JOURNAL}  is not valid JSON now.`);
  });

  it("fails when the list was deleted", () => {
    const { dir, base, head } = pullRequest((d) => rmSync(join(d, JOURNAL)));
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(1);
    expect(result.out).toContain(`${JOURNAL}  was deleted.`);
  });

  it("lists every problem in the pull request", () => {
    const { dir, base, head } = pullRequest((d) => {
      write(d, `${FOLDER}/0000_old.sql`, "SELECT 1;\n");
      rmSync(join(d, `${FOLDER}/0001_old.sql`));
      write(d, JOURNAL, journalText([entry(0, "0000_old", 5)]));
    });
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(1);
    expect(result.out).toContain("migration files that are already in main: 4");
  });

  it("passes the same changes when the label is there, and says so", () => {
    const { dir, base, head } = pullRequest((d) =>
      write(d, `${FOLDER}/0001_old.sql`, "SELECT 1;\n"),
    );
    const result = run(dir, base, head, "true");
    expect(result.code).toBe(0);
    expect(result.out).toContain("was changed.");
    expect(result.out).toContain('The label "approved-migration-edit" is on this pull request.');
  });

  it("passes with the label when nothing needs it, and says so", () => {
    const { dir, base, head } = pullRequest(addMigration);
    const result = run(dir, base, head, "true");
    expect(result.code).toBe(0);
    expect(result.out).toContain("but nothing needs it");
  });

  it("does not check files outside the migrations folder", () => {
    const { dir, base, head } = pullRequest((d) => {
      write(d, "README.md", "changed\n");
      write(d, "packages/db/src/schema.ts", "export const x = 1;\n");
    });
    expect(run(dir, base, head, "false").code).toBe(0);
  });

  it("does not blame the pull request for a file that only main changed", () => {
    // The pull request branch is made from the base commit and adds one migration. Meanwhile main
    // changed an old migration file. Comparing with the tip of main would blame the pull request.
    const { dir, base: first } = pullRequest(() => undefined);
    git(dir, "checkout", "-q", "-b", "feature", first);
    addMigration(dir);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "feature");
    const head = git(dir, "rev-parse", "HEAD");
    git(dir, "checkout", "-q", "main");
    write(dir, `${FOLDER}/0000_old.sql`, "SELECT 2;\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "main moved");
    const mainTip = git(dir, "rev-parse", "HEAD");
    const result = run(dir, mainTip, head, "false");
    expect(result.code).toBe(0);
    expect(result.out).toContain("already in main: 0");
  });

  it("blames a pull request for a file it changed, even when main changed it too", () => {
    const { dir, base: first } = pullRequest(() => undefined);
    git(dir, "checkout", "-q", "-b", "feature", first);
    write(dir, `${FOLDER}/0000_old.sql`, "SELECT 3;\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "feature");
    const head = git(dir, "rev-parse", "HEAD");
    git(dir, "checkout", "-q", "main");
    write(dir, `${FOLDER}/0000_old.sql`, "SELECT 2;\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "main moved");
    const mainTip = git(dir, "rev-parse", "HEAD");
    expect(run(dir, mainTip, head, "false").code).toBe(1);
  });

  it("shows a file name with special characters in quotes, so a log cannot be changed", () => {
    const dir = mkdtempSync(join(tmpdir(), "edit-"));
    repos.push(dir);
    git(dir, "init", "-q", "-b", "main");
    const odd = `${FOLDER}/0009 odd\u00e9 name.sql`;
    write(dir, odd, "SELECT 1;\n");
    write(dir, JOURNAL, journalText(BASE_ENTRIES));
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    const base = git(dir, "rev-parse", "HEAD");
    write(dir, odd, "SELECT 2;\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "head");
    const head = git(dir, "rev-parse", "HEAD");
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(1);
    expect(result.out).toContain(`"${FOLDER}/0009 odd\\u00e9 name.sql"`);
  });

  it("never prints what is in a file", () => {
    const { dir, base, head } = pullRequest((d) =>
      write(d, `${FOLDER}/0000_old.sql`, `DROP TABLE "${SECRET}";\n`),
    );
    for (const hasLabel of ["true", "false"]) {
      const result = run(dir, base, head, hasLabel);
      expect(result.out + result.err).not.toContain(SECRET);
    }
  });

  it("runs git without a shell, so a file name can never be read as a command", () => {
    // No value that is passed to git can hold a shell character today (the commit ids are checked
    // and the folder is fixed), so a run cannot tell the difference. This keeps the rule when the
    // script changes.
    const source = readFileSync(script, "utf8");
    expect(source).toMatch(/spawnSync\("git", args,/);
    expect(source).not.toMatch(/shell\s*:/);
    expect(source).not.toMatch(/\bexec(Sync|File|FileSync)?\(/);
  });

  it("fails with exit code 2 for a value that is not a full commit id", () => {
    const { dir, base, head } = pullRequest(() => undefined);
    expect(run(dir, base, head, "false", { base: "main" }).code).toBe(2);
    expect(run(dir, base, head, "false", { head: "HEAD" }).code).toBe(2);
    expect(run(dir, base, head, "false", { base: base.slice(0, 39) }).code).toBe(2);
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

  it("fails with exit code 2 when the list in main cannot be read", () => {
    const dir = mkdtempSync(join(tmpdir(), "edit-"));
    repos.push(dir);
    git(dir, "init", "-q", "-b", "main");
    write(dir, JOURNAL, "{ broken");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    const base = git(dir, "rev-parse", "HEAD");
    write(dir, JOURNAL, journalText(BASE_ENTRIES));
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "head");
    const head = git(dir, "rev-parse", "HEAD");
    const result = run(dir, base, head, "false");
    expect(result.code).toBe(2);
    expect(result.err).toContain("Could not read the migration list in main.");
  });
});

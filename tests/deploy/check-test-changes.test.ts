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

// Runs the real script (`check-test-changes.ts`) in small git repositories that the test builds.
// No network. A safety hook stops the words that mark a skipped test from being written in a file
// of the tests folder, so the sample is joined from small parts when the test runs (Mridu agreed
// to this, D-046). The sample is only text in a file of a temporary repository. It is never run.
const script = fileURLToPath(new URL("./check-test-changes.ts", import.meta.url));
const SECRET = "secret_table_xyz";
const SKIP_LINE = `${"it"}.${"skip"}("later", () => {});\n`;
const X_LINE = `${"x"}${"it"}("later", () => {});\n`;

const TEST_TEXT = [
  `it("one ${SECRET}", () => {`,
  "  expect(1).toBe(1);",
  "  expect(2).toBe(2);",
  "});",
  'it("two", () => {',
  "  expect(3).toBe(3);",
  "});",
  "",
].join("\n");
const WORKFLOW_TEXT = "name: ci\njobs:\n  a:\n    runs-on: ubuntu-latest\n";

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

function commitAll(dir: string, message: string): string {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

function newRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "testchg-"));
  repos.push(dir);
  git(dir, "init", "-q", "-b", "main");
  write(dir, "packages/core/a.test.ts", TEST_TEXT);
  write(dir, "packages/core/b.test.ts", TEST_TEXT);
  write(dir, "packages/core/__snapshots__/a.snap", "snapshot one\n");
  write(dir, "vitest.config.ts", "export default {};\n");
  write(dir, "biome.json", '{"a":1}\n');
  write(dir, ".github/workflows/ci.yml", WORKFLOW_TEXT);
  write(dir, "README.md", "x\n");
  return dir;
}

// A repository with some tests and settings. `change` edits it, and the result is the head commit.
// The base is the first commit.
function pullRequest(change: (dir: string) => void): { dir: string; base: string; head: string } {
  const dir = newRepo();
  const base = commitAll(dir, "base");
  change(dir);
  return { dir, base, head: commitAll(dir, "head") };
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
      extra.label ?? "approved-test-change",
      "--has-label",
      hasLabel,
    ],
    { cwd: dir, encoding: "utf8" },
  );
  return { code: result.status, out: result.stdout, err: result.stderr };
}

function failsWith(change: (dir: string) => void, reason: string, path: string): void {
  const { dir, base, head } = pullRequest(change);
  const result = run(dir, base, head, "false");
  expect(result.code).toBe(1);
  expect(result.out).toContain(`  ${path}  ${reason}`);
  expect(result.err).toContain("tests, test settings or workflow files");
  expect(result.err).toContain('"approved-test-change" label');
  // The same change passes when a person agreed.
  const withLabel = run(dir, base, head, "true");
  expect(withLabel.code).toBe(0);
  expect(withLabel.out).toContain(`  ${path}  ${reason}`);
  expect(withLabel.out).toContain(
    'The label "approved-test-change" is on this pull request. A person agreed to the changes above.',
  );
}

function passes(change: (dir: string) => void): void {
  const { dir, base, head } = pullRequest(change);
  const result = run(dir, base, head, "false");
  expect(result.code, result.out + result.err).toBe(0);
  expect(result.out).toContain("weaken the tests: 0");
  expect(result.out).toContain("No label is needed.");
}

describe("check-test-changes", () => {
  describe("what passes", () => {
    it("passes a pull request that changes no test", () => {
      passes((d) => write(d, "README.md", "y\n"));
    });

    it("passes a new test file", () => {
      passes((d) => write(d, "packages/core/c.test.ts", TEST_TEXT));
    });

    it("passes a test that is added to an old test file", () => {
      passes((d) =>
        write(
          d,
          "packages/core/a.test.ts",
          `${TEST_TEXT}it("three", () => {\n  expect(4).toBe(4);\n});\n`,
        ),
      );
    });

    it("passes an edit that keeps the number of tests and checks", () => {
      passes((d) => write(d, "packages/core/a.test.ts", TEST_TEXT.replace("toBe(1)", "toBe(9)")));
    });

    it("passes a new snapshot, a new setting file and a new workflow", () => {
      passes((d) => {
        write(d, "packages/core/__snapshots__/b.snap", "snapshot two\n");
        write(d, "apps/api/vitest.config.ts", "export default {};\n");
        write(d, ".github/workflows/other.yml", WORKFLOW_TEXT);
      });
    });

    it("passes a change to other files that look a little like tests", () => {
      passes((d) => {
        write(d, "packages/core/test.ts", "export const a = 1;\n");
        write(d, "packages/core/latest.ts", "export const b = 1;\n");
        write(d, "docs/biome.md", "x\n");
        write(d, "package.json", "{}\n");
      });
    });

    it("passes a deleted file that is not a workflow file", () => {
      const dir = newRepo();
      write(dir, "docs/other.yml", "a: 1\n");
      const base = commitAll(dir, "base");
      rmSync(join(dir, "docs/other.yml"));
      const head = commitAll(dir, "delete it");
      const result = run(dir, base, head, "false");
      expect(result.code, result.out + result.err).toBe(0);
      expect(result.out).toContain("weaken the tests: 0");
    });

    it("passes a workflow change that adds no continue-on-error", () => {
      passes((d) =>
        write(d, ".github/workflows/ci.yml", `${WORKFLOW_TEXT}    continue-on-error: false\n`),
      );
    });
  });

  describe("what fails", () => {
    it("fails a deleted test file", () => {
      failsWith(
        (d) => rmSync(join(d, "packages/core/a.test.ts")),
        "A test file was deleted or renamed.",
        "packages/core/a.test.ts",
      );
    });

    it("fails a renamed test file, as a deleted one", () => {
      const { dir, base, head } = pullRequest((d) =>
        renameSync(join(d, "packages/core/a.test.ts"), join(d, "packages/core/renamed.test.ts")),
      );
      const result = run(dir, base, head, "false");
      expect(result.code).toBe(1);
      expect(result.out).toContain(
        "  packages/core/a.test.ts  A test file was deleted or renamed.",
      );
      expect(result.out).not.toContain("renamed.test.ts  ");
    });

    it("fails a test file that was replaced by a link, because its type changed", () => {
      failsWith(
        (d) => {
          rmSync(join(d, "packages/core/a.test.ts"));
          symlinkSync("b.test.ts", join(d, "packages/core/a.test.ts"));
        },
        "A test file changed its type.",
        "packages/core/a.test.ts",
      );
    });

    it("fails a setting file that was replaced by a link", () => {
      failsWith(
        (d) => {
          rmSync(join(d, "biome.json"));
          symlinkSync("README.md", join(d, "biome.json"));
        },
        "A test or lint setting file was changed.",
        "biome.json",
      );
    });

    it("fails a test file with fewer tests", () => {
      failsWith(
        (d) =>
          write(
            d,
            "packages/core/a.test.ts",
            'it("one", () => {\n  expect(1).toBe(1);\n  expect(2).toBe(2);\n  expect(3).toBe(3);\n});\n',
          ),
        "Fewer tests: 2 before, 1 now.",
        "packages/core/a.test.ts",
      );
    });

    it("fails a test file with fewer checks", () => {
      failsWith(
        (d) => write(d, "packages/core/a.test.ts", TEST_TEXT.replace("  expect(2).toBe(2);\n", "")),
        "Fewer checks inside tests: 3 before, 2 now.",
        "packages/core/a.test.ts",
      );
    });

    it("fails a skip marker that is added to an old test file", () => {
      failsWith(
        (d) => write(d, "packages/core/a.test.ts", `${TEST_TEXT}${SKIP_LINE}`),
        "More skip markers: 0 before, 1 now.",
        "packages/core/a.test.ts",
      );
      failsWith(
        (d) => write(d, "packages/core/a.test.ts", `${TEST_TEXT}${X_LINE}`),
        "More skip markers: 0 before, 1 now.",
        "packages/core/a.test.ts",
      );
    });

    it("fails a skip marker in a new test file", () => {
      failsWith(
        (d) => write(d, "packages/core/c.test.ts", `${TEST_TEXT}${SKIP_LINE}`),
        "A new test file has 1 skip marker.",
        "packages/core/c.test.ts",
      );
    });

    it("fails a changed or a deleted snapshot", () => {
      failsWith(
        (d) => write(d, "packages/core/__snapshots__/a.snap", "snapshot changed\n"),
        "A saved snapshot was changed.",
        "packages/core/__snapshots__/a.snap",
      );
      failsWith(
        (d) => rmSync(join(d, "packages/core/__snapshots__/a.snap")),
        "A saved snapshot was deleted.",
        "packages/core/__snapshots__/a.snap",
      );
    });

    it("fails a changed or a deleted setting file", () => {
      failsWith(
        (d) => write(d, "vitest.config.ts", "export default { retry: 3 };\n"),
        "A test or lint setting file was changed.",
        "vitest.config.ts",
      );
      failsWith(
        (d) => write(d, "biome.json", '{"a":2}\n'),
        "A test or lint setting file was changed.",
        "biome.json",
      );
      failsWith(
        (d) => rmSync(join(d, "biome.json")),
        "A test or lint setting file was deleted.",
        "biome.json",
      );
    });

    it("fails a workflow that gets a continue-on-error", () => {
      failsWith(
        (d) =>
          write(d, ".github/workflows/ci.yml", `${WORKFLOW_TEXT}    continue-on-error: true\n`),
        "More `continue-on-error` lines: 0 before, 1 now.",
        ".github/workflows/ci.yml",
      );
    });

    it("fails a deleted workflow file", () => {
      failsWith(
        (d) => rmSync(join(d, ".github/workflows/ci.yml")),
        "A workflow file was deleted or renamed.",
        ".github/workflows/ci.yml",
      );
    });

    it("fails a renamed workflow file, as a deleted one", () => {
      const { dir, base, head } = pullRequest((d) =>
        renameSync(join(d, ".github/workflows/ci.yml"), join(d, ".github/workflows/renamed.yml")),
      );
      const result = run(dir, base, head, "false");
      expect(result.code).toBe(1);
      expect(result.out).toContain(
        "  .github/workflows/ci.yml  A workflow file was deleted or renamed.",
      );
      expect(result.out).not.toContain("renamed.yml  ");
    });

    it("fails a workflow file that was replaced by a link", () => {
      failsWith(
        (d) => {
          rmSync(join(d, ".github/workflows/ci.yml"));
          symlinkSync("../../README.md", join(d, ".github/workflows/ci.yml"));
        },
        "A workflow file changed its type.",
        ".github/workflows/ci.yml",
      );
    });

    it("lists every reason in the pull request, in the order of the files", () => {
      const { dir, base, head } = pullRequest((d) => {
        rmSync(join(d, "packages/core/b.test.ts"));
        write(d, "biome.json", '{"a":3}\n');
      });
      const result = run(dir, base, head, "false");
      expect(result.code).toBe(1);
      expect(result.out).toContain("weaken the tests: 2");
      expect(result.out.indexOf("biome.json")).toBeLessThan(result.out.indexOf("b.test.ts"));
    });
  });

  describe("the label", () => {
    it("says so when the label is there but nothing needs it", () => {
      const { dir, base, head } = pullRequest((d) => write(d, "README.md", "y\n"));
      const result = run(dir, base, head, "true");
      expect(result.code).toBe(0);
      expect(result.out).toContain("but nothing needs it");
    });
  });

  describe("which changes count", () => {
    it("does not blame the pull request for a file that only main changed", () => {
      // The pull request branch adds one test file. Meanwhile main deleted an old test file.
      // Comparing with the tip of main would blame the pull request for that.
      const dir = newRepo();
      const first = commitAll(dir, "base");
      git(dir, "checkout", "-q", "-b", "feature", first);
      write(dir, "packages/core/c.test.ts", TEST_TEXT);
      const head = commitAll(dir, "feature");
      git(dir, "checkout", "-q", "main");
      rmSync(join(dir, "packages/core/a.test.ts"));
      const mainTip = commitAll(dir, "main moved");
      const result = run(dir, mainTip, head, "false");
      expect(result.code).toBe(0);
      expect(result.out).toContain("weaken the tests: 0");
    });

    it("compares a changed test file with the point where the branch began, not with main", () => {
      // The pull request edits a test file and keeps its 2 tests. Meanwhile main added a third
      // test to the same file. Comparing with the tip of main would show 3 before and 2 now.
      const dir = newRepo();
      const first = commitAll(dir, "base");
      git(dir, "checkout", "-q", "-b", "feature", first);
      write(dir, "packages/core/a.test.ts", TEST_TEXT.replace("toBe(1)", "toBe(7)"));
      const head = commitAll(dir, "feature");
      git(dir, "checkout", "-q", "main");
      write(
        dir,
        "packages/core/a.test.ts",
        `${TEST_TEXT}it("three", () => {\n  expect(4).toBe(4);\n});\n`,
      );
      const mainTip = commitAll(dir, "main moved");
      const result = run(dir, mainTip, head, "false");
      expect(result.code, result.out + result.err).toBe(0);
    });

    it("blames a pull request for a file it changed, even when main changed it too", () => {
      const dir = newRepo();
      const first = commitAll(dir, "base");
      git(dir, "checkout", "-q", "-b", "feature", first);
      rmSync(join(dir, "packages/core/a.test.ts"));
      const head = commitAll(dir, "feature");
      git(dir, "checkout", "-q", "main");
      rmSync(join(dir, "packages/core/a.test.ts"));
      const mainTip = commitAll(dir, "main moved");
      expect(run(dir, mainTip, head, "false").code).toBe(1);
    });
  });

  describe("what it prints", () => {
    it("shows a file name with a new line in quotes, so a log cannot get fake lines", () => {
      const odd = "packages/core/x\n::error::fake.test.ts";
      const { dir, base, head } = pullRequest((d) => {
        // The odd file is already in the base, and the pull request deletes it.
        write(d, odd, TEST_TEXT);
      });
      git(dir, "checkout", "-q", "-b", "next", head);
      rmSync(join(dir, odd));
      const next = commitAll(dir, "delete");
      const result = run(dir, head, next, "false");
      expect(base).not.toBe(head);
      expect(result.code).toBe(1);
      expect(result.out).toContain(
        '"packages/core/x\\n::error::fake.test.ts"  A test file was deleted',
      );
      expect(result.out.split("\n").some((line) => line.startsWith("::"))).toBe(false);
    });

    it("never prints what is in a file", () => {
      const { dir, base, head } = pullRequest((d) => {
        write(d, "packages/core/a.test.ts", `// ${SECRET}\n`);
        write(d, "biome.json", `{"x":"${SECRET}"}\n`);
      });
      for (const hasLabel of ["true", "false"]) {
        const result = run(dir, base, head, hasLabel);
        expect(result.out + result.err).not.toContain(SECRET);
      }
    });
  });

  describe("bad input", () => {
    it("fails with exit code 2 for a value that is not a full commit id", () => {
      const { dir, base, head } = pullRequest(() => undefined);
      expect(run(dir, base, head, "false", { base: "main" }).code).toBe(2);
      expect(run(dir, base, head, "false", { head: "HEAD" }).code).toBe(2);
      expect(run(dir, base, head, "false", { head: head.slice(0, 39) }).code).toBe(2);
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

    it("runs git without a shell, so a file name can never be read as a command", () => {
      const source = readFileSync(script, "utf8");
      expect(source).toMatch(/spawnSync\("git", args,/);
      expect(source).not.toMatch(/shell\s*:/);
      expect(source).not.toMatch(/\bexec(Sync|File|FileSync)?\(/);
    });
  });
});

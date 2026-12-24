import { describe, expect, it } from "vitest";
import {
  codeOnly,
  countChecks,
  countContinueOnError,
  countSkips,
  countTests,
  type FileChange,
  findTestProblems,
  isSettingsFile,
  isSnapshotFile,
  isTestFile,
  isWorkflowFile,
  needsText,
} from "./test-change-rules.ts";

// The sample text below has the words that mark a skipped test. A safety hook stops that text from
// being written in a file of the tests folder, so each sample is joined from small parts when the
// test runs (Mridu agreed to this, D-046). The sample is only text. It is never run.
const IT = "it";
const TEST = "test";
const DESCRIBE = "describe";
const skipCall = (word: string, kind: string) => `${word}.${kind}("later", () => {});`;
const X_IT = `${"x"}${"it"}("later", () => {});`;
const X_DESCRIBE = `${"x"}${"describe"}("later", () => {});`;

const change = (
  status: FileChange["status"],
  path: string,
  before: string | null = null,
  after: string | null = null,
): FileChange => ({ status, path, before, after });

const TWO_TESTS = [
  'it("one", () => {',
  "  expect(1).toBe(1);",
  "  expect(2).toBe(2);",
  "});",
  'it("two", () => {',
  "  expect(3).toBe(3);",
  "});",
  "",
].join("\n");

describe("file names", () => {
  it("knows a test file by its name", () => {
    for (const path of [
      "a.test.ts",
      "packages/core/src/send.test.ts",
      "x/y.db.test.ts",
      "apps/api/src/z.workers.test.ts",
      "tests/e2e/login.spec.ts",
      "a.test.tsx",
      "a.test.mts",
      "a.test.js",
    ]) {
      expect(isTestFile(path), path).toBe(true);
    }
    for (const path of [
      "test.ts",
      "latest.ts",
      "contest.ts",
      "my-test-helper.ts",
      "a.test.ts.bak",
      "a.test.md",
      "tests/fixtures/data.ts",
      "a.tests.ts",
    ]) {
      expect(isTestFile(path), path).toBe(false);
    }
  });

  it("knows a test, lint or size setting file", () => {
    for (const path of [
      "biome.json",
      "biome.jsonc",
      "packages/x/biome.json",
      "vitest.config.ts",
      "apps/api/vitest.config.ts",
      "apps/api/vitest.config.mts",
      "vitest.workspace.ts",
      "vitest.setup.ts",
      "playwright.config.ts",
      ".size-limit.json",
      "size-limit.config.cjs",
      ".c8rc.json",
      ".nycrc",
    ]) {
      expect(isSettingsFile(path), path).toBe(true);
    }
    for (const path of [
      "my-biome.json",
      "biome.json.bak",
      "vitest.config.d.ts",
      "vitest.ts",
      "package.json",
      "tsconfig.json",
      "docs/biome.md",
    ]) {
      expect(isSettingsFile(path), path).toBe(false);
    }
  });

  it("knows a saved snapshot", () => {
    expect(isSnapshotFile("a/b.snap")).toBe(true);
    expect(isSnapshotFile("a/__snapshots__/b.ts")).toBe(true);
    expect(isSnapshotFile("__snapshots__/b.ts")).toBe(true);
    expect(isSnapshotFile("snap.ts")).toBe(false);
    expect(isSnapshotFile("a/snapshots/b.ts")).toBe(false);
    expect(isSnapshotFile("a/my__snapshots__/b.ts")).toBe(false);
  });

  it("knows a workflow file, only straight inside the workflows folder", () => {
    expect(isWorkflowFile(".github/workflows/ci.yml")).toBe(true);
    expect(isWorkflowFile(".github/workflows/ci.yaml")).toBe(true);
    expect(isWorkflowFile(".github/workflows/sub/ci.yml")).toBe(false);
    expect(isWorkflowFile(".github/workflows/ci.txt")).toBe(false);
    expect(isWorkflowFile("docs/.github/workflows/ci.yml")).toBe(false);
  });

  it("reads the text only of a test or workflow file that was added or changed", () => {
    expect(needsText("a.test.ts", "M")).toBe(true);
    expect(needsText("a.test.ts", "A")).toBe(true);
    expect(needsText("a.test.ts", "D")).toBe(false);
    expect(needsText("a.test.ts", "T")).toBe(false);
    expect(needsText(".github/workflows/ci.yml", "M")).toBe(true);
    expect(needsText(".github/workflows/ci.yml", "A")).toBe(true);
    expect(needsText(".github/workflows/ci.yml", "D")).toBe(false);
    expect(needsText("biome.json", "M")).toBe(false);
    expect(needsText("a/x.snap", "M")).toBe(false);
  });
});

describe("codeOnly", () => {
  it("takes out comments and text in quotes", () => {
    const text = [
      'const a = "expect(1)"; // expect(2)',
      "/* expect(3) */ const b = 'expect(4)';",
      `const c = \`expect(5) \${x}\`; expect(6);`,
    ].join("\n");
    const code = codeOnly(text);
    expect(code).not.toMatch(/expect\([1-5]\)/);
    expect(code).toContain("expect(6)");
  });

  it("does not take out a double slash that is inside a string", () => {
    const code = codeOnly('const u = "https://example.org"; expect(1);');
    expect(code).toContain("expect(1)");
  });

  it("handles a quote mark that is escaped", () => {
    const code = codeOnly('const a = "say \\"hi\\" expect(1)"; expect(2);');
    expect(code).not.toContain("expect(1)");
    expect(code).toContain("expect(2)");
  });
});

describe("countTests", () => {
  it("counts a test call, with a modifier too", () => {
    expect(countTests(TWO_TESTS)).toBe(2);
    expect(countTests('test("a", () => {});\ntest.concurrent("b", () => {});')).toBe(2);
    expect(countTests('it.each([1, 2])("n %i", (n) => {});')).toBe(1);
  });

  it("does not count a describe block", () => {
    expect(countTests('describe("g", () => { it("a", () => {}); });')).toBe(1);
  });

  it("does not count the test method of a regular expression or another object", () => {
    expect(countTests("const ok = /^a$/.test(name); const b = pattern.test(x);")).toBe(0);
    expect(countTests("const mytest = 1; latest(1); contest(2);")).toBe(0);
  });

  it("does not count a call in a comment or in a string", () => {
    expect(countTests('// it("a", () => {})\nconst s = \'it("b", f)\';')).toBe(0);
  });

  it("counts a skipped test too, because it is still a test", () => {
    expect(countTests(skipCall(IT, "skip"))).toBe(1);
  });
});

describe("countChecks", () => {
  it("counts expect and assert calls", () => {
    expect(countChecks(TWO_TESTS)).toBe(3);
    expect(countChecks("expect.soft(a).toBe(1); expect.assertions(1);")).toBe(2);
    expect(countChecks("assert(a); assert.equal(a, b); assert.ok(c);")).toBe(3);
  });

  it("counts a check that has a long chain", () => {
    expect(countChecks("await expect(promise).rejects.toThrow('x');")).toBe(1);
  });

  it("does not count a name that only ends in expect or assert", () => {
    expect(countChecks("const unexpect = 1; reassert(2); obj.expect(3); obj.assert(4);")).toBe(0);
  });

  it("does not count a check in a comment or in a string", () => {
    expect(countChecks("// expect(1)\nconst s = 'expect(2)'; /* assert(3) */")).toBe(0);
  });
});

describe("countSkips", () => {
  it("counts every marker that stops a test or makes only some run", () => {
    for (const text of [
      skipCall(IT, "skip"),
      skipCall(TEST, "skip"),
      skipCall(DESCRIBE, "skip"),
      skipCall(IT, "todo"),
      skipCall(TEST, "only"),
      skipCall(DESCRIBE, "only"),
      skipCall(IT, "fails"),
      skipCall(IT, "fixme"),
      `${IT}.${"skipIf"}(cond)("later", () => {});`,
      `${TEST}.${"runIf"}(cond)("later", () => {});`,
      skipCall("suite", "skip"),
      skipCall("suite", "todo"),
      `${IT}.concurrent.${"skip"}("later", () => {});`,
      `${IT}.concurrent.${"todo"}("later", () => {});`,
      `${TEST}.concurrent.${"only"}("later", () => {});`,
      `${IT}.${"skip"}.each([1])("later", () => {});`,
      X_IT,
      X_DESCRIBE,
      `${"x"}${"test"}("later", () => {});`,
      `${"ctx"}.${"skip"}();`,
    ]) {
      expect(countSkips(text), text).toBe(1);
    }
  });

  it("does not count a marker on a name that only ends in a test word", () => {
    expect(countSkips(`mytest.${"todo"}(1); latest.${"only"}(2);`)).toBe(0);
  });

  it("does not join two words that a comment was between", () => {
    expect(countSkips('x/* c */it("a", f);')).toBe(0);
  });

  it("counts two markers as two", () => {
    expect(countSkips(`${skipCall(IT, "skip")}\n${skipCall(IT, "only")}`)).toBe(2);
  });

  it("does not count a plain test or a similar word", () => {
    expect(countSkips(TWO_TESTS)).toBe(0);
    expect(countSkips('const skipped = 1; const only = 2; const todo = 3; it("skip me", f);')).toBe(
      0,
    );
    expect(countSkips("obj.skipped(1); only(2); xitem(3);")).toBe(0);
  });

  it("does not count a marker in a comment or in a string", () => {
    expect(countSkips(`// ${skipCall(IT, "skip")}\nconst s = "${skipCall(IT, "only")}";`)).toBe(0);
  });
});

describe("countContinueOnError", () => {
  it("counts a job or a step that continues after an error", () => {
    expect(countContinueOnError("jobs:\n  a:\n    continue-on-error: true\n")).toBe(1);
    expect(countContinueOnError("steps:\n  - continue-on-error: true\n    run: x\n")).toBe(1);
    expect(countContinueOnError(`a:\n  continue-on-error: \${{ matrix.exp }}\n`)).toBe(1);
    expect(
      countContinueOnError("a:\n  continue-on-error: true\nb:\n  continue-on-error: true\n"),
    ).toBe(2);
  });

  it("does not count the normal value, false", () => {
    expect(countContinueOnError("a:\n  continue-on-error: false\n")).toBe(0);
  });

  it("does not count a comment", () => {
    expect(
      countContinueOnError("# continue-on-error: true\nrun: x # continue-on-error: true\n"),
    ).toBe(0);
  });
});

describe("findTestProblems", () => {
  const reasonsOf = (...changes: FileChange[]) => findTestProblems(changes).map((p) => p.reason);

  it("passes a pull request with nothing of interest", () => {
    expect(findTestProblems([])).toEqual([]);
    expect(reasonsOf(change("M", "README.md"), change("A", "src/a.ts"))).toEqual([]);
  });

  it("reports a deleted test file, and a test file that changed its type", () => {
    expect(reasonsOf(change("D", "a.test.ts"))).toEqual(["A test file was deleted or renamed."]);
    expect(reasonsOf(change("T", "a.test.ts"))).toEqual(["A test file changed its type."]);
  });

  it("passes a new test file", () => {
    expect(reasonsOf(change("A", "a.test.ts", null, TWO_TESTS))).toEqual([]);
  });

  it("passes a change that adds tests and checks", () => {
    const after = `${TWO_TESTS}it("three", () => {\n  expect(4).toBe(4);\n});\n`;
    expect(reasonsOf(change("M", "a.test.ts", TWO_TESTS, after))).toEqual([]);
  });

  it("passes an edit that keeps the same number of tests and checks", () => {
    const after = TWO_TESTS.replace("toBe(1)", "toBe(10)");
    expect(reasonsOf(change("M", "a.test.ts", TWO_TESTS, after))).toEqual([]);
  });

  it("reports fewer tests, with the numbers", () => {
    const after =
      'it("one", () => {\n  expect(1).toBe(1);\n  expect(2).toBe(2);\n  expect(3).toBe(3);\n});\n';
    expect(reasonsOf(change("M", "a.test.ts", TWO_TESTS, after))).toEqual([
      "Fewer tests: 2 before, 1 now.",
    ]);
  });

  it("reports fewer checks, with the numbers", () => {
    const after = TWO_TESTS.replace("  expect(2).toBe(2);\n", "");
    expect(reasonsOf(change("M", "a.test.ts", TWO_TESTS, after))).toEqual([
      "Fewer checks inside tests: 3 before, 2 now.",
    ]);
  });

  it("reports fewer tests and fewer checks together", () => {
    expect(reasonsOf(change("M", "a.test.ts", TWO_TESTS, "// all gone\n"))).toEqual([
      "Fewer tests: 2 before, 0 now.",
      "Fewer checks inside tests: 3 before, 0 now.",
    ]);
  });

  it("reports a new skip marker in a changed file, with the numbers", () => {
    const after = `${TWO_TESTS}${skipCall(IT, "skip")}\n`;
    expect(reasonsOf(change("M", "a.test.ts", TWO_TESTS, after))).toEqual([
      "More skip markers: 0 before, 1 now.",
    ]);
  });

  it("does not blame a file for a skip marker that was already there", () => {
    const before = `${TWO_TESTS}${skipCall(IT, "skip")}\n`;
    expect(reasonsOf(change("M", "a.test.ts", before, `${before}// note\n`))).toEqual([]);
  });

  it("passes a change that turns a skipped test back into a normal test", () => {
    const before = `${TWO_TESTS}${skipCall(IT, "skip")}\n`;
    const after = `${TWO_TESTS}it("later", () => {});\n`;
    expect(reasonsOf(change("M", "a.test.ts", before, after))).toEqual([]);
  });

  it("still reports a skipped test that was deleted, because it is one test fewer", () => {
    const before = `${TWO_TESTS}${skipCall(IT, "skip")}\n`;
    expect(reasonsOf(change("M", "a.test.ts", before, TWO_TESTS))).toEqual([
      "Fewer tests: 3 before, 2 now.",
    ]);
  });

  it("reports a skip marker in a new test file, one or more", () => {
    expect(
      reasonsOf(change("A", "a.test.ts", null, `${TWO_TESTS}${skipCall(IT, "skip")}\n`)),
    ).toEqual(["A new test file has 1 skip marker."]);
    expect(reasonsOf(change("A", "a.test.ts", null, `${skipCall(IT, "skip")}\n${X_IT}\n`))).toEqual(
      ["A new test file has 2 skip markers."],
    );
  });

  it("reports a changed or deleted snapshot, and passes a new one", () => {
    expect(reasonsOf(change("M", "a/__snapshots__/x.snap"))).toEqual([
      "A saved snapshot was changed.",
    ]);
    expect(reasonsOf(change("D", "a/x.snap"))).toEqual(["A saved snapshot was deleted."]);
    expect(reasonsOf(change("T", "a/x.snap"))).toEqual(["A saved snapshot was changed."]);
    expect(reasonsOf(change("A", "a/x.snap"))).toEqual([]);
  });

  it("reports a changed or deleted setting file, and passes a new one", () => {
    expect(reasonsOf(change("M", "biome.json"))).toEqual([
      "A test or lint setting file was changed.",
    ]);
    expect(reasonsOf(change("M", "apps/api/vitest.config.ts"))).toEqual([
      "A test or lint setting file was changed.",
    ]);
    expect(reasonsOf(change("D", "playwright.config.ts"))).toEqual([
      "A test or lint setting file was deleted.",
    ]);
    expect(reasonsOf(change("A", "apps/new/vitest.config.ts"))).toEqual([]);
  });

  it("reports more continue-on-error lines in a workflow, with the numbers", () => {
    const path = ".github/workflows/ci.yml";
    const before = "jobs:\n  a:\n    continue-on-error: true\n";
    const after = `${before}  b:\n    continue-on-error: true\n`;
    expect(reasonsOf(change("M", path, before, after))).toEqual([
      "More `continue-on-error` lines: 1 before, 2 now.",
    ]);
    expect(reasonsOf(change("A", path, null, after))).toEqual([
      "More `continue-on-error` lines: 0 before, 2 now.",
    ]);
  });

  it("passes a workflow change that does not add one", () => {
    const path = ".github/workflows/ci.yml";
    const before = "jobs:\n  a:\n    continue-on-error: true\n";
    expect(reasonsOf(change("M", path, before, `${before}# more\n`))).toEqual([]);
    expect(
      reasonsOf(change("M", path, before, "jobs:\n  a:\n    continue-on-error: false\n")),
    ).toEqual([]);
  });

  it("reports a deleted workflow file, and a workflow file that changed its type", () => {
    const path = ".github/workflows/ci.yml";
    expect(reasonsOf(change("D", path))).toEqual(["A workflow file was deleted or renamed."]);
    expect(reasonsOf(change("T", path))).toEqual(["A workflow file changed its type."]);
    expect(reasonsOf(change("D", ".github/workflows/other.yaml"))).toEqual([
      "A workflow file was deleted or renamed.",
    ]);
  });

  it("does not report a workflow file that was added or changed, when it adds no continue-on-error", () => {
    const path = ".github/workflows/ci.yml";
    expect(reasonsOf(change("A", path, null, "name: ci\n"))).toEqual([]);
    expect(reasonsOf(change("M", path, "name: ci\n", "name: ci2\n"))).toEqual([]);
  });

  it("does not report a deleted file that is not a workflow file", () => {
    expect(reasonsOf(change("D", ".github/workflows/sub/ci.yml"))).toEqual([]);
    expect(reasonsOf(change("D", ".github/workflows/notes.md"))).toEqual([]);
    expect(reasonsOf(change("D", "docs/ci.yml"))).toEqual([]);
    expect(reasonsOf(change("D", ".github/dependabot.yml"))).toEqual([]);
  });

  it("keeps the order of the files, and names the file of each reason", () => {
    const result = findTestProblems([
      change("D", "b.test.ts"),
      change("M", "biome.json"),
      change("D", "a.test.ts"),
    ]);
    expect(result.map((p) => p.path)).toEqual(["b.test.ts", "biome.json", "a.test.ts"]);
  });

  it("never puts text from a file in a reason", () => {
    const secret = "secret_table_xyz";
    const before = `it("${secret}", () => {\n  expect("${secret}").toBe(1);\n});\n`;
    const result = findTestProblems([change("M", "a.test.ts", before, `// ${secret}\n`)]);
    expect(result.length).toBeGreaterThan(0);
    expect(JSON.stringify(result)).not.toContain(secret);
  });
});

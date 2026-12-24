// The rules for the "Test change check" (D-046). They are pure: they read text and return short
// reasons, and they touch no file and no git. `check-test-changes.ts` reads the pull request and
// calls them. A reason is a short line. It never contains text from a file.
//
// The rule that this check guards is in `CLAUDE.md`, hard rule 7: never skip, delete or weaken a
// test, never lower a size or coverage limit, never update snapshots, never loosen lint rules, and
// never add `continue-on-error`. A script cannot judge if a test is weaker. It can see what a diff
// shows: a test file that is gone, fewer tests, fewer checks, a new skip marker, a changed snapshot,
// a changed test setting file, and a new `continue-on-error`. That is a net, not a proof.

// What happened to a file between the point where the pull request began and its last commit.
// A rename shows as a delete and an add, because rename finding is off.
export type Status = "A" | "M" | "D" | "T";

export type FileChange = {
  status: Status;
  path: string;
  // The text of the file before and after. `null` when the file did not exist, or when the check
  // did not need to read it (see `needsText`).
  before: string | null;
  after: string | null;
};

// A test file by its name. This covers the plain, database and Workers test files, and the
// Playwright spec files.
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

// The files that set how tests, lint and size limits work. Changing one can loosen a rule, so a
// person must agree. Size and coverage limits have no file in the repo yet. The common names are
// here, and the name must be added when a real file is made (`docs/DEPLOYMENT.md`).
const SETTINGS_FILE =
  /^(?:biome\.jsonc?|\.biomerc(?:\.jsonc?)?|vitest\.(?:config|workspace|setup)\.[cm]?[jt]s|playwright\.config\.[cm]?[jt]s|\.?size-limit(?:\.config)?\.(?:json|[cm]?js)|\.c8rc(?:\.json)?|\.nycrc(?:\.json)?)$/;

// A saved snapshot of vitest or Jest.
const SNAPSHOT_FILE = /(?:\.snap$|(?:^|\/)__snapshots__\/)/;

const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/;

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export function isTestFile(path: string): boolean {
  return TEST_FILE.test(baseName(path));
}

export function isSettingsFile(path: string): boolean {
  return SETTINGS_FILE.test(baseName(path));
}

export function isSnapshotFile(path: string): boolean {
  return SNAPSHOT_FILE.test(path);
}

export function isWorkflowFile(path: string): boolean {
  return WORKFLOW_FILE.test(path);
}

// Does the check need to read the text of this file for this kind of change? The script uses it so
// it only reads the files that matter. The text of a deleted, a snapshot or a setting file is not
// needed: a change to it is a reason by itself.
export function needsText(path: string, status: Status): boolean {
  if (isTestFile(path)) return status === "M" || status === "A";
  if (isWorkflowFile(path)) return status === "M" || status === "A";
  return false;
}

// Take out what is not code: comments and text in quotes. So a word in a comment or in the name of
// a test is not counted. Both versions of a file are cut the same way, so the same mistake on both
// sides does not change a difference. A template literal is cut whole.
const NOT_CODE =
  /\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g;

export function codeOnly(text: string): string {
  return text.replace(NOT_CODE, (match) => (match.startsWith("/") ? " " : '""'));
}

// A call that starts a test, plain or with a modifier (`each`, `concurrent`). A method that is
// named like a test, such as the test method of a regular expression, is not one, so a name that
// follows a dot is left out.
const TEST_CALL = /(?<![.\w$])(?:it|test)(?:\.\w+)*\s*\(/g;

// A call that checks a value: `expect`, its `soft` form, `assert` and its methods.
const CHECK_CALL = /(?<![.\w$])(?:expect|assert)(?:\.\w+)*\s*\(/g;

// A marker that stops a test from running, or makes only some of them run: the `skip`, `todo`,
// `only`, `skipIf`, `runIf`, `fails` and `fixme` forms of a test or a describe block, the old
// `x` prefix forms, and a skip call made while the test runs.
const SKIP_MARKER =
  /(?<![.\w$])(?:it|test|describe|suite)(?:\.\w+)*\.(?:skip|todo|only|skipIf|runIf|fails|fixme)\b|(?<![.\w$])x(?:it|test|describe)\s*\(|\.skip\s*\(/g;

function count(pattern: RegExp, code: string): number {
  return code.match(pattern)?.length ?? 0;
}

export function countTests(text: string): number {
  return count(TEST_CALL, codeOnly(text));
}

export function countChecks(text: string): number {
  return count(CHECK_CALL, codeOnly(text));
}

export function countSkips(text: string): number {
  return count(SKIP_MARKER, codeOnly(text));
}

export function countContinueOnError(text: string): number {
  // The line must start with the key, so a comment line does not count. The value `false` is the
  // normal behavior, so it does not count either.
  return count(/^\s*(?:-\s+)?continue-on-error\s*:\s*(?!false\b)\S/gm, text);
}

// The reasons for one file. Each reason is a short sentence. An empty list means nothing needs a
// person to agree.
function reasonsFor(change: FileChange): string[] {
  const { status, path, before, after } = change;
  const reasons: string[] = [];

  if (isTestFile(path)) {
    if (status === "D") reasons.push("A test file was deleted or renamed.");
    if (status === "T") reasons.push("A test file changed its type.");
    if (status === "M" && before !== null && after !== null) {
      const testsBefore = countTests(before);
      const testsAfter = countTests(after);
      if (testsAfter < testsBefore) {
        reasons.push(`Fewer tests: ${testsBefore} before, ${testsAfter} now.`);
      }
      const checksBefore = countChecks(before);
      const checksAfter = countChecks(after);
      if (checksAfter < checksBefore) {
        reasons.push(`Fewer checks inside tests: ${checksBefore} before, ${checksAfter} now.`);
      }
      const skipsBefore = countSkips(before);
      const skipsAfter = countSkips(after);
      if (skipsAfter > skipsBefore) {
        reasons.push(`More skip markers: ${skipsBefore} before, ${skipsAfter} now.`);
      }
    }
    if (status === "A" && after !== null) {
      const skips = countSkips(after);
      if (skips > 0) {
        reasons.push(`A new test file has ${skips} skip marker${skips === 1 ? "" : "s"}.`);
      }
    }
  }

  // A new snapshot is fine. Changing or deleting a saved one is what "updating snapshots" does.
  if (isSnapshotFile(path) && status !== "A") {
    reasons.push(
      status === "D" ? "A saved snapshot was deleted." : "A saved snapshot was changed.",
    );
  }

  // A new setting file is fine. Changing or deleting one can loosen a rule.
  if (isSettingsFile(path) && status !== "A") {
    reasons.push(
      status === "D"
        ? "A test or lint setting file was deleted."
        : "A test or lint setting file was changed.",
    );
  }

  // A workflow file runs checks on every pull request. Deleting or renaming one can remove a check,
  // so a person must agree (D-047).
  if (isWorkflowFile(path)) {
    if (status === "D") reasons.push("A workflow file was deleted or renamed.");
    if (status === "T") reasons.push("A workflow file changed its type.");
  }

  if (isWorkflowFile(path) && (status === "M" || status === "A") && after !== null) {
    const oldCount = before === null ? 0 : countContinueOnError(before);
    const newCount = countContinueOnError(after);
    if (newCount > oldCount) {
      reasons.push(`More \`continue-on-error\` lines: ${oldCount} before, ${newCount} now.`);
    }
  }

  return reasons;
}

// All reasons for a pull request, as `{ path, reason }`, in the order of the files.
export function findTestProblems(
  changes: readonly FileChange[],
): { path: string; reason: string }[] {
  const problems: { path: string; reason: string }[] = [];
  for (const change of changes) {
    for (const reason of reasonsFor(change)) problems.push({ path: change.path, reason });
  }
  return problems;
}

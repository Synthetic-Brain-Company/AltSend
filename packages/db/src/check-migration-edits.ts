// Fails when a pull request changes, renames or deletes a file in the migrations folder that is
// already in main, unless the pull request has the label that says a person agreed (D-044).
// The live database runs a migration once. If its file changes later, the file and the database no
// longer agree, and nothing tells us.
//
//   node check-migration-edits.ts --base <sha> --head <sha> --label <name> --has-label true|false
//
// New files are fine. The list file `meta/_journal.json` may grow at the end, and that is all.
// It only READS the pull request's files, with `git show`. It never runs them.
// Exit codes: 0 fine, 1 a file that is in main was changed, 2 could not check.
// It prints file names and short reasons. It never prints what is in a file.
import { spawnSync } from "node:child_process";
import { journalProblems } from "./migration-check.ts";

const FOLDER = "packages/db/migrations";
const JOURNAL = `${FOLDER}/meta/_journal.json`;

function say(text: string): void {
  process.stdout.write(`${text}\n`);
}

function fail(code: 1 | 2, text: string): never {
  process.stderr.write(`${text}\n`);
  process.exit(code);
}

function option(name: string): string {
  const args = process.argv.slice(2);
  const at = args.indexOf(name);
  const value = at === -1 ? undefined : args[at + 1];
  return value ?? fail(2, `${name} needs a value.`);
}

const base = option("--base");
const head = option("--head");
const label = option("--label");
const hasLabel = option("--has-label");

// Check every value before it is used. The values come from the pull request event.
if (!/^[0-9a-f]{40}$/.test(base) || !/^[0-9a-f]{40}$/.test(head)) {
  fail(2, "--base and --head must be full commit ids.");
}
if (!/^[A-Za-z0-9._ -]{1,50}$/.test(label)) fail(2, "--label has a name that is not allowed.");
if (hasLabel !== "true" && hasLabel !== "false") fail(2, "--has-label must be true or false.");

// Run git without a shell, so a file name can never be read as a command.
function git(args: string[]): string {
  const result = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) fail(2, `Could not read the pull request with git (${args[0]}).`);
  return result.stdout;
}

// A name from a pull request is shown as it is only when it is plain. Otherwise it is shown in
// quotes with its special characters written out, so it cannot add lines or commands to the log.
function shown(name: string): string {
  return /^[\x20-\x7e]+$/.test(name) ? name : JSON.stringify(name);
}

// The point where the pull request branch left main. Files are compared with this point.
const mergeBase = git(["merge-base", base, head]).trim();

// Changed (M), deleted (D) and type-changed (T) files. A renamed file shows as deleted and added,
// because rename finding is off. A new file (A) is never a problem.
const words = git([
  "diff",
  "--name-status",
  "-z",
  "--no-renames",
  "--diff-filter=MDT",
  mergeBase,
  head,
  "--",
  FOLDER,
])
  .split("\0")
  .filter((word) => word.length > 0);

const problems: string[] = [];
for (let at = 0; at + 1 < words.length; at += 2) {
  const status = words[at];
  const path = words[at + 1] ?? "";
  if (path === JOURNAL && status === "M") {
    // The list file may grow. Its old entries must stay as they were.
    let inMain: unknown;
    try {
      inMain = JSON.parse(git(["show", `${mergeBase}:${path}`]));
    } catch {
      fail(2, "Could not read the migration list in main.");
    }
    let inPullRequest: unknown;
    try {
      inPullRequest = JSON.parse(git(["show", `${head}:${path}`]));
    } catch {
      problems.push(`${shown(path)}  is not valid JSON now.`);
      continue;
    }
    let found: string[];
    try {
      found = journalProblems(inMain, inPullRequest);
    } catch {
      fail(2, "Could not read the migration list in main.");
    }
    for (const problem of found) problems.push(`${shown(path)}  ${problem}`);
  } else {
    const what =
      status === "D" ? "was deleted" : status === "T" ? "changed its type" : "was changed";
    problems.push(`${shown(path)}  ${what}.`);
  }
}

say(`Problems with migration files that are already in main: ${problems.length}`);
for (const problem of problems) say(`  ${problem}`);

if (problems.length === 0) {
  say(
    hasLabel === "true"
      ? `The label "${label}" is on this pull request, but nothing needs it.`
      : "No migration file that is in main was changed. No label is needed.",
  );
} else if (hasLabel === "true") {
  say(`The label "${label}" is on this pull request. A person agreed to the changes above.`);
} else {
  fail(
    1,
    `Stopped. This pull request changes a migration file that is already in main. The live database runs each migration once, so the file and the database would no longer agree. Make a new migration instead. If you must change the file, ask Mridu to add the "${label}" label.`,
  );
}

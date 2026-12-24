// Fails when a pull request weakens the tests, unless the pull request has the label that says a
// person agreed (D-046). The rules are in `test-change-rules.ts`.
//
//   node check-test-changes.ts --base <sha> --head <sha> --label <name> --has-label true|false
//
// It only READS the pull request's files, with `git show`. It never runs them.
// Exit codes: 0 fine, 1 the label is missing, 2 could not check.
// It prints file names and short reasons. It never prints what is in a file. A file name with
// special characters is shown in quotes, so it cannot add fake lines to the log.
import { spawnSync } from "node:child_process";
import { shownName } from "../../packages/db/src/migration-check.ts";
import { type FileChange, findTestProblems, needsText, type Status } from "./test-change-rules.ts";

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

// The point where the pull request branch left main. Files are compared with this point, so a file
// that only main changed is not blamed on the pull request.
const mergeBase = git(["merge-base", base, head]).trim();

// Every file that changed. A renamed file shows as a deleted one and an added one, because rename
// finding is off. The output is pairs of a status and a path, split by a zero byte.
const words = git(["diff", "--name-status", "-z", "--no-renames", mergeBase, head])
  .split("\0")
  .filter((word) => word.length > 0);

const changes: FileChange[] = [];
for (let at = 0; at + 1 < words.length; at += 2) {
  const status = words[at];
  const path = words[at + 1] ?? "";
  if (status !== "A" && status !== "M" && status !== "D" && status !== "T") continue;
  const kind: Status = status;
  // Only read the text when the rules need it.
  const read = needsText(path, kind);
  changes.push({
    status: kind,
    path,
    before: read && kind !== "A" ? git(["show", `${mergeBase}:${path}`]) : null,
    after: read ? git(["show", `${head}:${path}`]) : null,
  });
}

const problems = findTestProblems(changes);
say(`Changes that can weaken the tests: ${problems.length}`);
for (const problem of problems) say(`  ${shownName(problem.path)}  ${problem.reason}`);

if (problems.length === 0) {
  say(
    hasLabel === "true"
      ? `The label "${label}" is on this pull request, but nothing needs it.`
      : "Nothing in this pull request weakens the tests. No label is needed.",
  );
} else if (hasLabel === "true") {
  say(`The label "${label}" is on this pull request. A person agreed to the changes above.`);
} else {
  fail(
    1,
    `Stopped. This pull request changes tests, test settings or workflow files in a way that can weaken them (see above). If the change is right, ask Mridu to add the "${label}" label.`,
  );
}

// Fails when a pull request adds or changes a migration that deletes or changes data, and the pull
// request does not have the label that says a person read it (D-043). It uses the same rule as the
// job that updates the live database (`findDestructive`), so the two cannot disagree.
//
//   node check-migration-label.ts --base <sha> --head <sha> --label <name> --has-label true|false
//
// It only READS the pull request's files, with `git show`. It never runs them.
// Exit codes: 0 fine, 1 the label is missing, 2 could not check.
// It prints file names and rule names. It never prints the SQL. A file name with special
// characters is shown in quotes, so it cannot add fake lines to the log.
import { spawnSync } from "node:child_process";
import { findDestructive, shownName } from "./migration-check.ts";

const MIGRATIONS = "packages/db/migrations/*.sql";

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

// Files that were added or changed. A deleted file has no SQL left to run.
const files = git([
  "diff",
  "--name-only",
  "-z",
  "--diff-filter=AM",
  `${base}...${head}`,
  "--",
  MIGRATIONS,
])
  .split("\0")
  .filter((name) => name.length > 0);
say(`Migration files added or changed in this pull request: ${files.length}`);

let flagged = 0;
for (const file of files) {
  const rules = findDestructive(git(["show", `${head}:${file}`]));
  if (rules.length > 0) {
    say(`  ${shownName(file)}  DELETES OR CHANGES DATA: ${rules.join(", ")}`);
    flagged += 1;
  } else {
    say(`  ${shownName(file)}`);
  }
}

if (flagged === 0) {
  say(
    hasLabel === "true"
      ? `The label "${label}" is on this pull request, but no migration needs it.`
      : "No migration deletes or changes data. No label is needed.",
  );
} else if (hasLabel === "true") {
  say(`The label "${label}" is on this pull request. A person has read the SQL above.`);
} else {
  fail(
    1,
    `Stopped. ${flagged === 1 ? "A migration above deletes" : "Migrations above delete"} or change${flagged === 1 ? "s" : ""} data, and this pull request has no "${label}" label. Read the SQL. If it is right, ask Mridu to add the label.`,
  );
}

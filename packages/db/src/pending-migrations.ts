// Lists the migrations that a database has not run yet, and checks them (D-042).
// The job that updates the live database runs this before and after `drizzle-kit migrate`.
//
//   node src/pending-migrations.ts                      list them; stop if one deletes or renames data
//   node src/pending-migrations.ts --allow-destructive  list them; let those through
//   node src/pending-migrations.ts --expect-none        stop if any is still pending
//   --dir <folder>                                      read another migrations folder (for tests)
//
// Exit codes: 0 fine, 1 refused, 2 could not check.
// It reads DATABASE_URL from the environment and never prints it. It prints only file names.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { findDestructive, type JournalEntry, pendingEntries } from "./migration-check.ts";

function say(text: string): void {
  process.stdout.write(`${text}\n`);
}

function fail(code: 1 | 2, text: string): never {
  process.stderr.write(`${text}\n`);
  process.exit(code);
}

const args = process.argv.slice(2);
const allowDestructive = args.includes("--allow-destructive");
const expectNone = args.includes("--expect-none");
const dirAt = args.indexOf("--dir");
const dir =
  dirAt === -1
    ? fileURLToPath(new URL("../migrations", import.meta.url))
    : (args[dirAt + 1] ?? fail(2, "--dir needs a folder."));

const connectionString = process.env.DATABASE_URL;
if (!connectionString) fail(2, "DATABASE_URL is not set. Set it in the job's environment.");

let entries: JournalEntry[];
try {
  const journal: unknown = JSON.parse(readFileSync(join(dir, "meta", "_journal.json"), "utf8"));
  const list = (journal as { entries?: unknown }).entries;
  if (!Array.isArray(list)) throw new Error("no entries");
  entries = list as JournalEntry[];
} catch {
  fail(2, `Could not read the migration list in ${dir}.`);
}

// The newest migration time that the database has stored. No table means nothing has run.
let lastAppliedAt: number | null = null;
const client = postgres(connectionString, { max: 1, connect_timeout: 60 });
try {
  const [found] = await client<{ present: boolean }[]>`
    select to_regclass('drizzle.__drizzle_migrations') is not null as present`;
  if (found?.present) {
    const [row] = await client<{ latest: string | null }[]>`
      select max(created_at)::text as latest from drizzle.__drizzle_migrations`;
    lastAppliedAt = row?.latest == null ? null : Number(row.latest);
  }
} catch (error) {
  // Print the code only. The message can hold the host name.
  const code = (error as { code?: unknown }).code;
  fail(2, `Could not read the migration table (${typeof code === "string" ? code : "no code"}).`);
} finally {
  await client.end({ timeout: 5 });
}

const pending = pendingEntries(entries, lastAppliedAt);
say(`Migrations not run yet: ${pending.length}`);

let refused = 0;
for (const entry of pending) {
  let sql: string;
  try {
    sql = readFileSync(join(dir, `${entry.tag}.sql`), "utf8");
  } catch {
    fail(2, `The file ${entry.tag}.sql is in the list but cannot be read.`);
  }
  const found = findDestructive(sql);
  if (found.length === 0) {
    say(`  ${entry.tag}`);
  } else {
    say(`  ${entry.tag}  DELETES OR CHANGES DATA: ${found.join(", ")}`);
    refused += 1;
  }
}

if (expectNone && pending.length > 0) {
  fail(1, "Some migrations are still pending after the update. Look at the log above.");
}
if (refused > 0 && !allowDestructive) {
  fail(
    1,
    "Stopped. A migration above deletes or changes data. Read it. If it is right, start this job by hand and tick the box that allows it.",
  );
}

// Two small checks for the job that updates the live database (D-042). Both are pure: they read
// text and numbers and touch no database, so a test can run them anywhere.

export type JournalEntry = { idx: number; when: number; tag: string };

// Which migrations the database has not run yet. drizzle runs a migration when its time (`when` in
// `meta/_journal.json`) is later than the newest time stored in `drizzle.__drizzle_migrations`.
// `null` means the database has run none, or has no such table yet.
export function pendingEntries(
  entries: readonly JournalEntry[],
  lastAppliedAt: number | null,
): JournalEntry[] {
  return entries
    .filter((entry) => lastAppliedAt === null || lastAppliedAt < entry.when)
    .sort((a, b) => a.idx - b.idx);
}

// The kinds of SQL that delete or change data that is already there. A migration must only add
// things (CLAUDE.md). The job refuses these unless a person starts it by hand and allows it.
// The list is wide on purpose: a harmless match only stops the job, and a person then decides.
const DESTRUCTIVE_RULES: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  { name: "DROP", pattern: /\bDROP\b/i },
  { name: "TRUNCATE", pattern: /\bTRUNCATE\b/i },
  { name: "DELETE FROM", pattern: /\bDELETE\s+FROM\b/i },
  { name: "RENAME", pattern: /\bRENAME\b/i },
  { name: "ALTER COLUMN TYPE", pattern: /\bALTER\s+COLUMN\s+\S+\s+(SET\s+DATA\s+)?TYPE\b/i },
];

// Take out what is not a command: comments, text in single quotes and names in double quotes.
// So a note or a seed value that has the word "drop" in it does not stop the job. The word
// `ON DELETE` in a foreign key is not `DELETE FROM`, so it does not match either.
function commandsOnly(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""');
}

// The names of the rules that match, in a fixed order. An empty list means the SQL only adds.
export function findDestructive(sql: string): string[] {
  const text = commandsOnly(sql);
  return DESTRUCTIVE_RULES.filter((rule) => rule.pattern.test(text)).map((rule) => rule.name);
}

// A file name from a pull request, ready to print. A plain name (only the printable characters of
// ASCII) is shown as it is. Any other name is shown in quotes, and every character that is not a
// printable ASCII character is written as a code (like \\u00e9). So a name with a new line, a
// control character or a character that changes the reading order cannot add fake lines to a log
// or hide text in it (D-045).
export function shownName(name: string): string {
  if (/^[\x20-\x7e]+$/.test(name)) return name;
  return JSON.stringify(name).replace(
    /[^\x20-\x7e]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

// The same value, written the same way every time, so two values can be compared as text.
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

// A name is only shown when it looks like a drizzle file name. Text from a pull request must not
// be able to put new lines or commands into a log.
function nameOf(entry: unknown): string {
  const tag = (entry as { tag?: unknown } | null)?.tag;
  return typeof tag === "string" && /^[A-Za-z0-9_.-]{1,100}$/.test(tag) ? tag : "name not shown";
}

// What changed in `meta/_journal.json`, the list of migrations, between the version that is in main
// and the version in a pull request (D-044). The list may only grow at the end. An entry that was
// there must still be there, in the same place, unchanged. Other settings in the file must not
// change. An empty list means that the file only grew.
export function journalProblems(inMain: unknown, inPullRequest: unknown): string[] {
  const entriesOf = (journal: unknown): unknown[] | null => {
    const list = (journal as { entries?: unknown } | null)?.entries;
    return Array.isArray(list) ? list : null;
  };
  const before = entriesOf(inMain);
  const after = entriesOf(inPullRequest);
  if (before === null) throw new Error("The migration list in main has no entries.");
  if (after === null) return ["The migration list has no entries now."];

  const problems: string[] = [];
  before.forEach((entry, place) => {
    const now = after[place];
    if (now === undefined) {
      problems.push(`Entry ${place} (${nameOf(entry)}) was removed.`);
    } else if (stable(now) !== stable(entry)) {
      problems.push(`Entry ${place} (${nameOf(entry)}) was changed.`);
    }
  });

  const rest = (journal: unknown): unknown => {
    const { entries: _entries, ...others } = journal as Record<string, unknown>;
    return others;
  };
  if (stable(rest(inMain)) !== stable(rest(inPullRequest))) {
    problems.push("A setting at the top of the migration list was changed.");
  }
  return problems;
}

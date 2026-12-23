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

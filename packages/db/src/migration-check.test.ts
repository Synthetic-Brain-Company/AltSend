import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  findDestructive,
  type JournalEntry,
  journalProblems,
  pendingEntries,
  shownName,
} from "./migration-check.ts";

const entries: JournalEntry[] = [
  { idx: 0, when: 1000, tag: "0000_first" },
  { idx: 1, when: 2000, tag: "0001_second" },
  { idx: 2, when: 3000, tag: "0002_third" },
];

describe("pendingEntries", () => {
  it("lists everything when the database has run nothing", () => {
    expect(pendingEntries(entries, null).map((e) => e.tag)).toEqual([
      "0000_first",
      "0001_second",
      "0002_third",
    ]);
  });

  it("lists only what is newer than the last one that ran", () => {
    expect(pendingEntries(entries, 2000).map((e) => e.tag)).toEqual(["0002_third"]);
  });

  it("lists nothing when the database has run the newest", () => {
    expect(pendingEntries(entries, 3000)).toEqual([]);
    expect(pendingEntries(entries, 9999)).toEqual([]);
  });

  it("keeps the order of the list, even if the file is not in order", () => {
    const shuffled = [entries[2], entries[0], entries[1]] as JournalEntry[];
    expect(pendingEntries(shuffled, null).map((e) => e.idx)).toEqual([0, 1, 2]);
  });
});

describe("findDestructive", () => {
  it("passes SQL that only adds things", () => {
    expect(findDestructive('CREATE TABLE "things" ("id" text PRIMARY KEY NOT NULL);')).toEqual([]);
    expect(findDestructive('ALTER TABLE "things" ADD COLUMN "note" text;')).toEqual([]);
    expect(findDestructive('CREATE INDEX "things_idx" ON "things" ("id");')).toEqual([]);
    expect(findDestructive("INSERT INTO things (id) VALUES ('a');")).toEqual([]);
  });

  it("flags each kind of SQL that deletes or changes data", () => {
    expect(findDestructive('DROP TABLE "things";')).toEqual(["DROP"]);
    expect(findDestructive('ALTER TABLE "things" DROP COLUMN "note";')).toEqual(["DROP"]);
    expect(findDestructive('DROP INDEX "things_idx";')).toEqual(["DROP"]);
    expect(findDestructive('TRUNCATE TABLE "things";')).toEqual(["TRUNCATE"]);
    expect(findDestructive('DELETE FROM "things" WHERE id = 1;')).toEqual(["DELETE FROM"]);
    expect(findDestructive('ALTER TABLE "things" RENAME TO "stuff";')).toEqual(["RENAME"]);
    expect(findDestructive('ALTER TABLE "things" RENAME COLUMN "a" TO "b";')).toEqual(["RENAME"]);
    expect(findDestructive('ALTER TABLE "things" ALTER COLUMN "a" SET DATA TYPE integer;')).toEqual(
      ["ALTER COLUMN TYPE"],
    );
    expect(findDestructive('ALTER TABLE "things" ALTER COLUMN "a" TYPE integer;')).toEqual([
      "ALTER COLUMN TYPE",
    ]);
  });

  it("ignores the case of the words and spaces and new lines between them", () => {
    expect(findDestructive('drop table "things";')).toEqual(["DROP"]);
    expect(findDestructive("DELETE\n  FROM things;")).toEqual(["DELETE FROM"]);
    expect(findDestructive("ALTER TABLE t ALTER   COLUMN\na   TYPE text;")).toEqual([
      "ALTER COLUMN TYPE",
    ]);
  });

  it("reports every kind it finds, in a fixed order", () => {
    expect(findDestructive('DELETE FROM a; DROP TABLE "b";')).toEqual(["DROP", "DELETE FROM"]);
  });

  it("does not flag the ON DELETE rule of a foreign key", () => {
    const sql =
      'ALTER TABLE "a" ADD CONSTRAINT "a_fk" FOREIGN KEY ("b") REFERENCES "b"("id") ON DELETE no action ON UPDATE no action;';
    expect(findDestructive(sql)).toEqual([]);
    expect(findDestructive(sql.replace("no action ON UPDATE", "cascade ON UPDATE"))).toEqual([]);
  });

  it("does not flag the words inside a comment, a text value or a quoted name", () => {
    expect(findDestructive("-- we will drop nothing here\nCREATE TABLE t (id text);")).toEqual([]);
    expect(findDestructive("/* DROP TABLE x; */ CREATE TABLE t (id text);")).toEqual([]);
    expect(findDestructive("INSERT INTO t (v) VALUES ('please drop it');")).toEqual([]);
    expect(findDestructive("INSERT INTO t (v) VALUES ('it''s a drop; DELETE FROM x');")).toEqual(
      [],
    );
    expect(findDestructive('CREATE TABLE "drop" ("truncate" text);')).toEqual([]);
  });

  it("still flags a command that follows a comment on the same line", () => {
    expect(findDestructive('--> statement-breakpoint\nDROP TABLE "t";')).toEqual(["DROP"]);
    expect(findDestructive("/* note */ DROP TABLE t;")).toEqual(["DROP"]);
    expect(findDestructive("INSERT INTO t (v) VALUES ('a'); DROP TABLE t;")).toEqual(["DROP"]);
  });
});

describe("shownName", () => {
  it("shows a plain name as it is, spaces and punctuation included", () => {
    expect(shownName("packages/db/migrations/0001_add_note.sql")).toBe(
      "packages/db/migrations/0001_add_note.sql",
    );
    expect(shownName("0001 odd name (1).sql")).toBe("0001 odd name (1).sql");
    expect(shownName("::error::looks like a command")).toBe("::error::looks like a command");
  });

  it("shows a name with a new line in quotes, on one line", () => {
    const shown = shownName("0001.sql\n::error::fake");
    expect(shown).toBe('"0001.sql\\n::error::fake"');
    expect(shown).not.toContain("\n");
  });

  it("shows other control characters in quotes", () => {
    for (const name of [
      "a\rb.sql",
      "a\tb.sql",
      "a\u0000b.sql",
      "a\u001b[31mb.sql",
      "a\u007fb.sql",
    ]) {
      const shown = shownName(name);
      expect(shown.startsWith('"')).toBe(true);
      expect(shown).toMatch(/^[\x20-\x7e]+$/);
    }
  });

  it("writes a character outside ASCII as a code, so it cannot hide or reorder text", () => {
    expect(shownName("0009 odd\u00e9.sql")).toBe('"0009 odd\\u00e9.sql"');
    expect(shownName("a\u202eb.sql")).toBe('"a\\u202eb.sql"');
    expect(shownName("a\u007fb.sql")).toBe('"a\\u007fb.sql"');
  });

  it("writes a character from outside the first plane as two codes", () => {
    expect(shownName("a\u{1F600}b.sql")).toBe('"a\\ud83d\\ude00b.sql"');
  });

  it("only ever returns printable ASCII", () => {
    for (const name of [
      "a\nb",
      "a\u0000b",
      "caf\u00e9",
      "\u202e",
      "\u{1F600}",
      "x\u2028y",
      "\u0085",
    ]) {
      expect(shownName(name)).toMatch(/^[\x20-\x7e]+$/);
    }
  });

  it("shows an empty name in quotes", () => {
    expect(shownName("")).toBe('""');
  });
});

describe("journalProblems", () => {
  const entry = (idx: number, tag: string, when: number) => ({
    idx,
    version: "7",
    when,
    tag,
    breakpoints: true,
  });
  const journal = (entries: unknown[], extra: Record<string, unknown> = {}) => ({
    version: "7",
    dialect: "postgresql",
    ...extra,
    entries,
  });
  const main = journal([entry(0, "0000_a", 1000), entry(1, "0001_b", 2000)]);

  it("passes a list that is the same", () => {
    expect(journalProblems(main, structuredClone(main))).toEqual([]);
  });

  it("passes a list that only grew at the end", () => {
    const grown = journal([...main.entries, entry(2, "0002_c", 3000), entry(3, "0003_d", 4000)]);
    expect(journalProblems(main, grown)).toEqual([]);
  });

  it("does not mind the order of the keys inside an entry", () => {
    const shuffled = journal([
      { breakpoints: true, tag: "0000_a", when: 1000, version: "7", idx: 0 },
      entry(1, "0001_b", 2000),
    ]);
    expect(journalProblems(main, shuffled)).toEqual([]);
  });

  it("names an entry that was changed", () => {
    expect(
      journalProblems(main, journal([entry(0, "0000_a", 1000), entry(1, "0001_b", 2500)])),
    ).toEqual(["Entry 1 (0001_b) was changed."]);
    expect(
      journalProblems(main, journal([entry(0, "0000_renamed", 1000), entry(1, "0001_b", 2000)])),
    ).toEqual(["Entry 0 (0000_a) was changed."]);
  });

  it("names an entry that was removed", () => {
    expect(journalProblems(main, journal([entry(0, "0000_a", 1000)]))).toEqual([
      "Entry 1 (0001_b) was removed.",
    ]);
    expect(journalProblems(main, journal([]))).toEqual([
      "Entry 0 (0000_a) was removed.",
      "Entry 1 (0001_b) was removed.",
    ]);
  });

  it("names an entry that moved to another place", () => {
    const swapped = journal([entry(1, "0001_b", 2000), entry(0, "0000_a", 1000)]);
    expect(journalProblems(main, swapped)).toEqual([
      "Entry 0 (0000_a) was changed.",
      "Entry 1 (0001_b) was changed.",
    ]);
  });

  it("names an entry that was replaced by another one with the same number", () => {
    const replaced = journal([entry(0, "0000_a", 1000), entry(1, "0001_other", 2000)]);
    expect(journalProblems(main, replaced)).toEqual(["Entry 1 (0001_b) was changed."]);
  });

  it("catches a change to a setting at the top", () => {
    expect(journalProblems(main, journal(main.entries, { dialect: "mysql" }))).toEqual([
      "A setting at the top of the migration list was changed.",
    ]);
    expect(journalProblems(main, journal(main.entries, { extra: 1 }))).toEqual([
      "A setting at the top of the migration list was changed.",
    ]);
  });

  it("reports an entry change and a top setting change together", () => {
    const both = journal([entry(0, "0000_a", 999), entry(1, "0001_b", 2000)], { dialect: "mysql" });
    expect(journalProblems(main, both)).toEqual([
      "Entry 0 (0000_a) was changed.",
      "A setting at the top of the migration list was changed.",
    ]);
  });

  it("says so when the new list has no entries list", () => {
    expect(journalProblems(main, {})).toEqual(["The migration list has no entries now."]);
    expect(journalProblems(main, null)).toEqual(["The migration list has no entries now."]);
    expect(journalProblems(main, { entries: "x" })).toEqual([
      "The migration list has no entries now.",
    ]);
  });

  it("throws when the list in main cannot be read, so a person looks", () => {
    expect(() => journalProblems({}, main)).toThrow();
    expect(() => journalProblems(null, main)).toThrow();
  });

  it("never shows a name that could change a log", () => {
    const odd = journal([{ ...entry(0, "x\n::error::bad", 1000) }]);
    const result = journalProblems(odd, journal([entry(0, "0000_a", 1000)]));
    expect(result).toEqual(["Entry 0 (name not shown) was changed."]);
    const long = journal([entry(0, "a".repeat(101), 1000)]);
    expect(journalProblems(long, journal([]))).toEqual(["Entry 0 (name not shown) was removed."]);
  });
});

// The first update of the live database runs every migration that exists. If one of them were
// flagged, that first run would stop for no good reason. This keeps the rule honest.
describe("the migrations in this repository", () => {
  const folder = new URL("../migrations/", import.meta.url);
  const files = readdirSync(folder).filter((name) => name.endsWith(".sql"));

  it("finds the migration files", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  for (const file of files) {
    it(`passes ${file}`, () => {
      expect(findDestructive(readFileSync(new URL(file, folder), "utf8"))).toEqual([]);
    });
  }
});

import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { findDestructive, type JournalEntry, pendingEntries } from "./migration-check.ts";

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

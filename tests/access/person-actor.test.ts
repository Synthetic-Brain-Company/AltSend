import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Who the activity log names when a signed-in person acts with the cookie (D-146). A person must
// never be logged as a key. The code has two forms, and this scan makes sure that no place in core
// writes the actor in a third way:
//
// - a row of the log: `actorType: "key"` as the default, and `...asPerson(caller)` right after it,
//   which turns it into `person` for a person;
// - an actor object: `actorOf(caller)`, and never `{ type: "key" ... }`.
//
// Withdrawing an approval request is for a key only (D-146), so it is the one place that may write
// `key` without the person form.
const DIR = "packages/core/src";
const files = readdirSync(DIR)
  .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
  .map((name) => ({ name, text: readFileSync(`${DIR}/${name}`, "utf8") }));

describe("the activity log names a person as a person", () => {
  it("adds asPerson(caller) to every row of the log that is written with actorType key", () => {
    const rows = files
      .filter(({ name }) => name !== "api-keys.ts")
      .flatMap(({ name, text }) =>
        [...text.matchAll(/actorType: "key",\s*\n\s*([^\n]*)/g)].map((m) => ({
          name,
          next: m[1]?.trim() ?? "",
        })),
      );
    expect(rows.length).toBeGreaterThan(20);
    // The one row without it is the withdraw of an approval request, which is for a key only.
    const without = rows.filter((row) => row.next !== "...asPerson(caller),");
    expect(without.map((row) => row.name)).toEqual(["approvals.ts"]);
  });

  it("never writes an actor object with the type key in core, but through actorOf", () => {
    for (const { name, text } of files) {
      if (name === "api-keys.ts") continue;
      expect(text, name).not.toMatch(/type: "key"( as const)?,\s*id: /);
      expect(text, name).not.toMatch(/\{ type: "key"/);
    }
    const users = files.filter(({ text }) => /\bactorOf\(caller\)/.test(text));
    expect(users.length).toBeGreaterThan(10);
  });

  it("gives asPerson and actorOf one definition each, in api-keys.ts", () => {
    const text = readFileSync(`${DIR}/api-keys.ts`, "utf8");
    expect(text).toMatch(/export function actorOf\(caller: KeyCaller\)/);
    expect(text).toMatch(/export function asPerson\(caller: KeyCaller\)/);
    expect(text).toContain('caller.actorType === "person"');
    for (const { name, text: other } of files) {
      if (name === "api-keys.ts") continue;
      expect(other, name).not.toMatch(/function (actorOf|asPerson)\b/);
    }
  });
});

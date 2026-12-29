import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The `listId` and `blocked` filters of the contact list (D-112) only narrow a read, and every
// look at another table stays inside the account of the caller. These tests read the source as
// text. They need no database. The behavior is tested in
// packages/core/src/read-contacts-filter.db.test.ts.

const root = join(import.meta.dirname, "..", "..");
const text = (path: string) => readFileSync(join(root, path), "utf8");
const code = (path: string) => text(path).replace(/\/\/.*$/gm, "");

describe("the contact filters stay a read inside the account", () => {
  it("looks at list members only with the account of the contact, and the list ID as a value", () => {
    const source = code("packages/core/src/read-contacts.ts");
    const at = source.search(/from \$\{listMembers\} lm/);
    expect(at).toBeGreaterThan(-1);
    const part = source.slice(at);
    expect(part.slice(0, 260)).toMatch(/lm\.account_id = \$\{contacts\.accountId\}/);
    expect(part.slice(0, 260)).toMatch(/lm\.list_id = \$\{input\.listId\}/);
  });

  it("looks at suppressions only with the account of the contact, and only for all mail", () => {
    const source = code("packages/core/src/read-contacts.ts");
    expect(source.match(/s\.account_id = \$\{contacts\.accountId\}/g)).toHaveLength(2);
    expect(source.match(/s\.email = \$\{contacts\.email\}/g)).toHaveLength(2);
    expect(source.match(/s\.scope = 'all'/g)).toHaveLength(2);
  });

  it("keeps the account check of the contact list", () => {
    const source = code("packages/core/src/read-contacts.ts");
    expect(source).toContain("eq(contacts.accountId, caller.accountId)");
  });

  it("writes nothing, and puts no value into the SQL text by hand", () => {
    const source = code("packages/core/src/read-contacts.ts");
    expect(source).not.toMatch(/\.(insert|update|delete)\(/);
    expect(source).not.toMatch(/sql\.raw/);
    expect(source).not.toMatch(/'\s*\$\{/);
  });

  it("takes only a list ID, and only true or false, in the route", () => {
    const app = code("apps/api/src/app.ts");
    expect(app).toContain('.regex(/^lst_[0-9A-Za-z]{24}$/, "must be a list ID")');
    expect(app).toContain('blocked: z.enum(["true", "false"]).optional()');
  });

  it("does not search by address: an address in a URL would reach the logs of every proxy", () => {
    const app = code("apps/api/src/app.ts");
    const query = app.slice(
      app.indexOf("const listContactsQuery"),
      app.indexOf("const listPausesQuery"),
    );
    expect(query).not.toMatch(/\bemail\b/);
  });
});

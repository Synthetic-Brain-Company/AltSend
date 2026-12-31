import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The `broadcastId` filter (D-110) only narrows a read, and stays inside the caller's account.
// These tests read the source as text. They need no database. The behavior is tested in
// packages/core/src/broadcast-filter.db.test.ts.

const root = join(import.meta.dirname, "..", "..");
const text = (path: string) => readFileSync(join(root, path), "utf8");

describe("the broadcastId filter stays a read inside the account", () => {
  it("is used in the email list with the account check next to it", () => {
    const source = text("packages/core/src/list-messages.ts");
    expect(source).toContain("eq(messages.broadcastId, input.broadcastId)");
    expect(source).toContain("eq(messages.accountId, accountId)");
    expect(source).not.toMatch(/\.(insert|update|delete)\(/);
  });

  it("looks up the emails of the broadcast in the caller's account, in the events and the stats", () => {
    for (const path of ["packages/core/src/search-events.ts", "packages/core/src/read-stats.ts"]) {
      const source = text(path);
      // The last use is in the sub-query that looks up the emails of the broadcast.
      const at = source.lastIndexOf("eq(messages.broadcastId, input.broadcastId)");
      expect(at, path).toBeGreaterThan(-1);
      // The account check is in the same sub-query, just before the broadcast check.
      expect(source.slice(Math.max(0, at - 900), at), path).toContain(
        "eq(messages.accountId, caller.accountId)",
      );
      expect(source, path).not.toMatch(/\.(insert|update|delete)\(/);
    }
  });

  it("checks the scope before the query, in all three routes, as before", () => {
    const app = text("apps/api/src/app.ts");
    for (const route of ['app.get("/v1/emails"', 'app.get("/v1/events"', 'app.get("/v1/stats"']) {
      const part = app.slice(app.indexOf(route));
      const end = part.indexOf("readQuery(");
      expect(part.slice(0, end), route).toContain('includes("emails:read")');
    }
  });

  it("takes only a broadcast ID in the three queries", () => {
    const app = text("apps/api/src/app.ts");
    expect(app.match(/must be a broadcast ID/g)).toHaveLength(3);
    expect(app.match(/\^bct_\[0-9A-Za-z\]\{24\}\$\/, "must be a broadcast ID"/g)).toHaveLength(3);
  });

  it("adds no new route", () => {
    const app = text("apps/api/src/app.ts");
    const routes = [...app.matchAll(/app\.(get|post|put|patch|delete|all)\(\s*"([^"]+)"/g)].map(
      (match) => `${match[1]?.toUpperCase()} ${match[2]}`,
    );
    expect(routes.filter((route) => /broadcast/.test(route)).sort()).toEqual([
      "ALL /v1/broadcasts",
      "DELETE /v1/broadcasts/:id",
      // D-130: pulls back an approved send time. It sends nothing and uses no approval.
      "DELETE /v1/broadcasts/:id/schedule",
      "GET /v1/broadcasts",
      "GET /v1/broadcasts/:id",
      // D-116: a read that shows how a broadcast will read. It sends nothing.
      "GET /v1/broadcasts/:id/preview",
      "GET /v1/broadcasts/:id/results",
      "PATCH /v1/broadcasts/:id",
      "POST /v1/broadcasts",
      // D-115: a key stops a broadcast that is sending. It sends and approves nothing.
      "POST /v1/broadcasts/:id/cancel",
      // D-116: a copy is a new draft. It needs its own approval, like any draft.
      "POST /v1/broadcasts/:id/duplicate",
      "POST /v1/broadcasts/:id/request-send",
      // D-127: arms a draft that has a send time, with the approval of a person.
      "POST /v1/broadcasts/:id/schedule",
      "POST /v1/broadcasts/:id/send",
    ]);
  });
});

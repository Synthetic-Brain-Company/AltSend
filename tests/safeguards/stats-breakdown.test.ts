import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The day and stream breakdowns of GET /v1/stats stay a read inside the account (D-121). These
// tests read the source as text. They need no database. The behavior is tested in
// packages/core/src/read-stats-breakdown.db.test.ts.

const root = join(import.meta.dirname, "..", "..");
const code = (path: string) =>
  readFileSync(join(root, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
const STATS = "packages/core/src/read-stats.ts";

describe("stats by day and by stream", () => {
  it("only reads: no insert, update or delete, and no log entry", () => {
    const source = code(STATS);
    expect(source).not.toMatch(/\.(insert|update|delete)\(/);
    expect(source).not.toMatch(/activityLogEntries/);
    expect(source).not.toMatch(/\.execute\(/);
  });

  it("starts every filter on an email with the account of the caller", () => {
    const source = code(STATS);
    const from = source.indexOf("function messageFilters(");
    expect(from).toBeGreaterThan(0);
    const body = source.slice(from, source.indexOf("\n}\n", from));
    expect(body).toMatch(
      /const filters: SQL\[\] = \[eq\(messages\.accountId, caller\.accountId\)\];/,
    );
  });

  it("uses that filter in every query on emails: the totals, the days and the streams", () => {
    const source = code(STATS);
    // The three places that count emails get their rows from `emailWhere`, which has the filter.
    expect(source.match(/\.where\(emailWhere\)/g)?.length).toBe(3);
    expect(source).toMatch(/\.\.\.messageFilters\(caller, input\)/);
    // The stream query joins events to emails, and the join has the account filter too.
    const stream = source.slice(source.indexOf("async function streamCounts"));
    expect(stream).toMatch(/innerJoin\(messages, eq\(messages\.id, emailEvents\.messageId\)\)/);
    expect(stream).toMatch(/eq\(emailEvents\.accountId, caller\.accountId\)/);
    expect(stream).toMatch(/\.\.\.messageFilters\(caller, input\)/);
  });

  it("counts events of the days with the same event filter as the totals", () => {
    const source = code(STATS);
    expect(source.match(/\.where\(eventWhere\)/g)?.length).toBe(2);
    expect(source).toMatch(/eq\(emailEvents\.accountId, caller\.accountId\)/);
  });

  it("names a day only from a column, in UTC, never from the caller's text", () => {
    const source = code(STATS);
    expect(source).toMatch(/to_char\(\$\{column\} at time zone 'UTC', 'YYYY-MM-DD'\)/);
    // The only raw SQL is that one expression. No part of the query comes from the input.
    expect(source.match(/sql</g)?.length).toBe(1);
    expect(source).not.toMatch(/sql`[^`]*\$\{input/);
  });

  it("checks the scope before the query, in core and in the route", () => {
    const source = code(STATS);
    expect(source.indexOf('includes("emails:read")')).toBeGreaterThan(0);
    expect(source.indexOf('includes("emails:read")')).toBeLessThan(
      source.indexOf("const emailWhere"),
    );
    const app = code("apps/api/src/app.ts");
    const route = app.slice(app.indexOf('app.get("/v1/stats"'));
    expect(route.slice(0, route.indexOf("readQuery("))).toContain('includes("emails:read")');
  });

  it("takes only the values that are known: one for interval and one for groupBy", () => {
    const app = code("apps/api/src/app.ts");
    expect(app).toMatch(/interval: z\.enum\(\["day"\]\)\.optional\(\)/);
    expect(app).toMatch(/groupBy: z\.enum\(\["stream"\]\)\.optional\(\)/);
  });

  it("keeps the longest time at 92 days, so a call has at most 93 days", () => {
    const source = code(STATS);
    expect(source).toMatch(/export const MAX_STATS_WINDOW_DAYS = 92;/);
    // The window is checked before any query.
    expect(source.indexOf("MAX_STATS_WINDOW_DAYS * DAY_MS")).toBeLessThan(
      source.indexOf("const emailWhere"),
    );
  });
});

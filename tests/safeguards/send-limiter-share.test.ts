import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Transactional mail is never held by how marketing shares the send rate and the day (D-147,
// CLAUDE.md rule 3). The reserved slots and the cap of an account are rules for marketing. These
// scans keep the code in the shape that makes this true, so a change cannot drift from it
// without a test saying so.
const read = (path: string) => readFileSync(path, "utf8");
const limiter = read("apps/pipeline/src/send-limiter.ts");
const rules = read("packages/safeguards/src/send-limiter.ts");
const wiring = read("apps/pipeline/src/index.ts");
const core = read("packages/core/src/deliver-message.ts");

const count = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].length;

describe("the reserve and the cap of an account are for marketing only", () => {
  it("reads the two settings only for a marketing send", () => {
    expect(count(limiter, /readMarketingShare\(/g)).toBe(1);
    expect(limiter).toMatch(/stream === "marketing"\s*\?\s*\{[^}]*readMarketingShare\(this\.env\)/);
    // The transactional branch is the plain config, which has neither setting.
    expect(limiter).toMatch(/\}\s*:\s*base;/);
  });

  it("counts an account only for a marketing send, and only once", () => {
    expect(count(limiter, /tryMarketingAccountSlot\(/g)).toBe(1);
    expect(limiter).toMatch(/if \(stream === "marketing" && config\.marketingAccountDailyCap/);
  });

  it("asks for the reserved slots only when the stream is marketing", () => {
    expect(rules).toMatch(
      /stream === "marketing" \? 1 \+ \(config\.marketingReservedSlots \?\? 0\) : 1/,
    );
    expect(count(rules, /marketingReservedSlots/g)).toBeGreaterThan(0);
    // The send rule for every stream knows nothing of accounts.
    const start = rules.indexOf("export function trySendSlot(");
    const end = rules.indexOf("export function tryMarketingAccountSlot(");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(rules.slice(start, end)).not.toMatch(/marketingAccountDailyCap|accountId/);
  });

  it("passes the account with a marketing slot, and never with a transactional one", () => {
    expect(count(wiring, /limiter\.trySlot\(stream, job\.accountId\)/g)).toBe(1);
    expect(count(wiring, /limiter\.trySlot\(stream\)/g)).toBe(1);
    // The one with the account is in the marketing batch, and the plain one is in the rest.
    const start = wiring.indexOf("async function deliverMarketingBatch(");
    expect(start).toBeGreaterThan(-1);
    const end = wiring.indexOf("\n}\n", start);
    const marketing = wiring.slice(start, end);
    const rest = wiring.slice(0, start) + wiring.slice(end);
    expect(marketing).toMatch(/limiter\.trySlot\(stream, job\.accountId\)/);
    expect(marketing).not.toMatch(/limiter\.trySlot\(stream\)/);
    expect(rest).toMatch(/limiter\.trySlot\(stream\)/);
    expect(rest).not.toMatch(/trySlot\(stream, /);
  });

  it("does not let core ask the limiter with an account: the stream is all it passes", () => {
    expect(core).toMatch(/deps\.takeSlot\(stream\)/);
    expect(count(core, /takeSlot\(/g)).toBe(1);
  });

  it("does not make the limiter hold a transactional send for any marketing reason", () => {
    // The answer of the limiter has one more reason for marketing. The rule that gives it is the
    // one for accounts, which transactional never reaches.
    expect(limiter).toMatch(/reason: "rate" \| "marketing_daily_cap" \| "marketing_account_cap"/);
    expect(count(rules, /"marketing_account_cap"/g)).toBeGreaterThanOrEqual(2);
  });
});

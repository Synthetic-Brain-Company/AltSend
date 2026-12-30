import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The batch send route is only many transactional sends in a row (D-119, CLAUDE.md, rules 2 and
// 3). It must use the same door as one email, never hold an email, and never reach a broadcast.
// These tests read the source as text. They need no database. The behavior is tested in
// apps/api/src/batch-send-app.test.ts and apps/api/src/batch-send.workers.test.ts.

const root = join(import.meta.dirname, "..", "..");
const code = (path: string) =>
  readFileSync(join(root, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
const APP = "apps/api/src/app.ts";

const routeBody = () => {
  const source = code(APP);
  const from = source.indexOf('app.post("/v1/emails/batch"');
  expect(from).toBeGreaterThan(0);
  const to = source.indexOf('app.all("/v1/emails/batch"', from);
  expect(to).toBeGreaterThan(from);
  return source.slice(from, to);
};
const helperBody = () => {
  const source = code(APP);
  const from = source.indexOf("const sendBatchEmail = async");
  expect(from).toBeGreaterThan(0);
  const to = source.indexOf('app.get("/v1/emails"', from);
  expect(to).toBeGreaterThan(from);
  return source.slice(from, to);
};

describe("the batch send route", () => {
  it("checks the key and the scope before it reads the body", () => {
    const body = routeBody();
    const scope = body.indexOf('includes("emails:send")');
    const read = body.indexOf("readJsonBody(");
    expect(scope).toBeGreaterThan(0);
    expect(read).toBeGreaterThan(scope);
    expect(body.indexOf("callerOf(")).toBeLessThan(scope);
  });

  it("sends each email through the same core send and queue as one email", () => {
    const helper = helperBody();
    expect(helper).toContain("deps.send(");
    expect(helper).toContain("deps.enqueue(");
    expect(helper).toMatch(/accountId:\s*caller\.accountId/);
  });

  it("calls no other door: no broadcast, no approval, no marketing queue, no SES", () => {
    const parts = routeBody() + helperBody();
    expect(parts).not.toMatch(/broadcast/i);
    expect(parts).not.toMatch(/approval/i);
    expect(parts).not.toMatch(/marketing/i);
    expect(parts).not.toMatch(/\bses\b/i);
    expect(parts).not.toMatch(/deps\.(?!send\b|enqueue\b|maxRequestBytes\b)\w+/);
  });

  it("never holds an email: no limit, ceiling, plan or review check in the route", () => {
    const parts = routeBody() + helperBody();
    expect(parts).not.toMatch(/limit|ceiling|plan|review|warm|quota|billing/i);
  });

  it("checks every email before it saves the first one", () => {
    const body = routeBody();
    const check = body.indexOf("sendEmailSchema.safeParse(");
    const save = body.indexOf("sendBatchEmail(");
    expect(check).toBeGreaterThan(0);
    expect(save).toBeGreaterThan(check);
  });

  it("sends the emails one after the other, so a repeat gives the same order", () => {
    const body = routeBody();
    expect(body).toMatch(/for \(const \[index, email\] of emails\.entries\(\)\)/);
    expect(body).toContain("await sendBatchEmail(");
    expect(body).not.toMatch(/Promise\.all|Promise\.allSettled/);
  });

  it("gives each email its own idempotency key from the batch key and its position", () => {
    const helper = helperBody();
    expect(helper).toMatch(/idempotencyKey:\s*`\$\{key\}:\$\{index\}`/);
  });

  it("never puts an address or the text of an error in an answer", () => {
    const helper = helperBody();
    // The catch blocks have no variable, so no error text can reach the answer.
    expect(helper).not.toMatch(/catch\s*\(/);
    expect(helper).not.toMatch(/\.message\b/);
    expect(helper).not.toMatch(/console\./);
  });

  it("allows at most 100 emails, set in one place", () => {
    const source = code(APP);
    expect(source).toMatch(/export const MAX_BATCH_EMAILS = 100;/);
    expect(source).toMatch(/\.max\(MAX_BATCH_EMAILS\)/);
  });

  it("is a POST route with a 405 answer for any other method", () => {
    const source = code(APP);
    expect(source).toMatch(/app\.all\("\/v1\/emails\/batch"[\s\S]{0,120}"Allow", "POST"/);
  });
});

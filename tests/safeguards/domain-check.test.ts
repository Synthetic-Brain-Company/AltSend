import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The background check of pending domains (D-122) only reads from SES and only moves a domain
// that is still pending. These tests read the source as text and need no database. The behavior is
// tested in packages/core/src/recheck-domains.db.test.ts and
// apps/pipeline/src/domain-check.workers.test.ts.

const root = join(import.meta.dirname, "..", "..");
const code = (path: string) =>
  readFileSync(join(root, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
const RECHECK = "packages/core/src/recheck-domains.ts";
const PIPELINE = "apps/pipeline/src/index.ts";

describe("the domain check job", () => {
  it("asks SES with `get` only, and never makes or removes a domain", () => {
    const source = code(RECHECK);
    expect(source).toMatch(/ses\.get\(/);
    expect(source).not.toMatch(/ses\.(create|remove)\(/);
    expect(source).not.toMatch(/createEmailIdentity|deleteEmailIdentity/);
    const job = code(PIPELINE);
    const from = job.indexOf("async function runDomainCheckJob");
    expect(from).toBeGreaterThan(0);
    const body = job.slice(from, job.indexOf("\nexport default", from));
    expect(body).toMatch(/getEmailIdentity\(/);
    expect(body).not.toMatch(/createEmailIdentity|deleteEmailIdentity|sendRawEmail/);
  });

  it("changes a row only while it is still pending, and only inside its own account", () => {
    const source = code(RECHECK);
    const from = source.indexOf(".update(domains)");
    expect(from).toBeGreaterThan(0);
    const update = source.slice(from, source.indexOf(".returning(", from));
    expect(update).toMatch(/eq\(domains\.status, "pending"\)/);
    expect(update).toMatch(/eq\(domains\.accountId, row\.accountId\)/);
    expect(update).toMatch(/eq\(domains\.id, row\.id\)/);
  });

  it("selects only pending domains that are young enough, never removed ones", () => {
    const source = code(RECHECK);
    expect(source).toMatch(/eq\(domains\.status, "pending"\)/);
    expect(source).toMatch(/gte\(domains\.createdAt, cutoff\)/);
    expect(source).not.toMatch(/status:\s*"removed"|"removed"/);
  });

  it("never sets a status the owner or the approval gate sets, and never touches a send", () => {
    const source = code(RECHECK);
    expect(source).not.toMatch(/approval|useApproval|openApproval/i);
    expect(source).not.toMatch(/messages|sendTransactional|enqueue|queue/i);
    expect(source).not.toMatch(/streamPauses|suppress/i);
  });

  it("logs by the system, with the ID of the domain, and never the name", () => {
    const source = code(RECHECK);
    expect(source).toMatch(/actorType: "system"/);
    expect(source).toMatch(/targetId: row\.id/);
    const insert = source.slice(source.indexOf("activityLogEntries).values"));
    expect(insert).not.toMatch(/row\.name|dkimTokens/);
  });

  it("logs counts only in the pipeline", () => {
    const job = code(PIPELINE);
    const from = job.indexOf("async function runDomainCheckJob");
    const body = job.slice(from, job.indexOf("\nexport default", from));
    expect(body).toMatch(
      /console\.log\(JSON\.stringify\(\{ event: "domain_check", \.\.\.summary \}\)\)/,
    );
    // One log call, and it is the line above: nothing else in the job writes to the logs.
    expect(body.match(/console\./g)).toHaveLength(1);
  });

  it("is only started by the timer, and is off until its setting is set", () => {
    const job = code(PIPELINE);
    expect(job.match(/runDomainCheckJob/g)?.length).toBe(2);
    // After the four earlier jobs, so they keep their place.
    expect(job).toContain("for (const job of [...EARLIER_JOBS, runDomainCheckJob])");
    const body = job.slice(job.indexOf("async function runDomainCheckJob"));
    expect(body.indexOf("readDomainCheckConfig(env)")).toBeGreaterThan(0);
    expect(body.indexOf("if (config === null) return;")).toBeGreaterThan(
      body.indexOf("readDomainCheckConfig(env)"),
    );
    expect(body.indexOf("if (config === null) return;")).toBeLessThan(body.indexOf("createDb("));
  });

  it("uses one rule for the state, in the email package, for the API and for the job", () => {
    expect(code("packages/email/src/ses-identity.ts")).toMatch(/export function identityState\(/);
    expect(code("apps/api/src/domain-identity.ts")).toMatch(/= identityState;/);
    expect(code(PIPELINE)).toMatch(/identityState\(/);
    expect(code(PIPELINE)).not.toMatch(/dkimStatus/);
  });

  it("has no route for it: the API does not change", () => {
    const app = code("apps/api/src/app.ts");
    expect(app).not.toMatch(/recheckPendingDomains/);
  });
});

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Marketing delivery has its own code path (D-106). These tests read the source as text. They
// need no database. They keep the two streams apart, so a marketing rule can never hold a
// transactional email (CLAUDE.md, rule 3), and they keep every marketing email one-click
// unsubscribable (CLAUDE.md, rule 4). The behavior is tested in
// packages/core/src/deliver-marketing.db.test.ts and apps/pipeline/src/marketing-queue.workers.test.ts.

const root = join(import.meta.dirname, "..", "..");

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === ".wrangler") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path));
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(path);
  }
  return files;
}

const files = [...sourceFiles(join(root, "apps")), ...sourceFiles(join(root, "packages"))];
const read = (path: string) => readFileSync(path, "utf8");
const rel = (path: string) => path.slice(root.length + 1).replaceAll("\\", "/");
const where = (pattern: RegExp) => files.filter((file) => pattern.test(read(file))).map(rel);
const text = (path: string) => read(join(root, path));

describe("marketing delivery stays apart from transactional delivery", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain("packages/core/src/deliver-marketing.ts");
  });

  it("is called by the marketing queue code in the pipeline Worker only", () => {
    expect(where(/deliverMarketingMessage\(/).sort()).toEqual([
      "apps/pipeline/src/index.ts",
      "packages/core/src/deliver-marketing.ts",
    ]);
    // No API route, MCP code or SES event code delivers marketing mail.
    for (const file of files.map(rel)) {
      if (file.startsWith("apps/api/") || file.startsWith("apps/edge/")) {
        expect(text(file), file).not.toMatch(/deliverMarketingMessage|claimAndSend/);
      }
    }
  });

  it("shares only the last steps with transactional delivery, and nothing else calls them", () => {
    expect(where(/claimAndSend\(/).sort()).toEqual([
      "packages/core/src/deliver-marketing.ts",
      "packages/core/src/deliver-message.ts",
    ]);
  });

  it("never reads the body store or a transactional pause", () => {
    const marketing = text("packages/core/src/deliver-marketing.ts");
    // The words come from the broadcast row. A marketing email has no body in R2.
    expect(marketing).not.toMatch(/loadBody|BodyStore|body-store/);
    // Only the marketing pause holds a marketing email.
    expect(marketing).toMatch(/eq\(streamPauses\.stream, "marketing"\)/);
    expect(marketing).not.toMatch(/"transactional"/);
  });

  it("is never read by the transactional delivery code", () => {
    const transactional = text("packages/core/src/deliver-message.ts");
    expect(transactional).not.toMatch(
      /broadcasts|deliver-marketing|buildUnsubscribeLink|unsubscribeUrl/,
    );
    expect(transactional).toMatch(/claimAndSend\(db, deps, config, input, "transactional"/);
  });

  it("takes the limiter slot for the marketing stream, and for no other", () => {
    const marketing = text("packages/core/src/deliver-marketing.ts");
    expect(marketing).toMatch(/claimAndSend\(db, deps, config, input, "marketing"/);
    expect(marketing).not.toMatch(/takeSlot\("transactional"\)/);
    // The one place that asks the limiter passes the stream it was given.
    expect(text("packages/core/src/deliver-message.ts")).toMatch(/deps\.takeSlot\(stream\)/);
    expect(text("packages/core/src/deliver-message.ts")).not.toMatch(
      /takeSlot\("(transactional|marketing)"\)/,
    );
  });
});

describe("every marketing email can be unsubscribed in one click", () => {
  it("builds the email with the unsubscribe link, and nothing else builds a marketing email", () => {
    const marketing = text("packages/core/src/deliver-marketing.ts");
    expect(marketing).toMatch(/stream: "marketing"/);
    expect(marketing).toMatch(/unsubscribe: \{ url: await deps\.unsubscribeUrl\(messageId\) \}/);
    expect(where(/stream: "marketing",\s*\n\s*from:/).sort()).toEqual([
      "packages/core/src/deliver-marketing.ts",
    ]);
  });

  it("checks that nobody who opted out or bounced gets a marketing email", () => {
    const marketing = text("packages/core/src/deliver-marketing.ts");
    // Any suppression, whatever its scope: an unsubscribe and a bounce both stop marketing.
    expect(marketing).toMatch(/from\(suppressions\)/);
    expect(marketing).not.toMatch(/suppressions\.scope/);
    expect(marketing).toMatch(/recipient_suppressed/);
    expect(marketing).toMatch(/subscriptionStatus !== "subscribed"/);
    expect(marketing).toMatch(/sender_domain_not_verified/);
    expect(marketing).toMatch(/checkSenderDomain/);
  });

  it("gives the marketing queue its own secret settings, and no other queue reads them", () => {
    expect(where(/UNSUBSCRIBE_BASE_URL/).sort()).toEqual([
      "apps/pipeline/src/marketing-settings.ts",
    ]);
    expect(where(/readMarketingConfig/).sort()).toEqual([
      "apps/pipeline/src/index.ts",
      "apps/pipeline/src/marketing-settings.ts",
    ]);
    // The transactional branch of the queue handler never reads them: the call sits in the
    // marketing function only.
    const index = text("apps/pipeline/src/index.ts");
    const marketingFunction = index.slice(
      index.indexOf("async function deliverMarketingBatch"),
      index.indexOf("// Checks each stream that had news lately"),
    );
    expect(marketingFunction).toMatch(/readMarketingConfig\(env\)/);
    expect(index.replace(marketingFunction, "")).not.toMatch(/readMarketingConfig\(env\)/);
  });

  it("sweeps both streams, each into its own queue", () => {
    const index = text("apps/pipeline/src/index.ts");
    expect(index).toMatch(/stream: "marketing", queue: env\.MARKETING_QUEUE/);
    expect(index).toMatch(/stream: "transactional", queue: env\.TRANSACTIONAL_QUEUE/);
  });
});

describe("the pipeline Worker is set up for the marketing queue", () => {
  const wrangler = text("apps/pipeline/wrangler.jsonc");

  it("fills and reads the marketing queue, with its own dead-letter queue", () => {
    expect(wrangler).toMatch(/"binding": "MARKETING_QUEUE", "queue": "altsend-marketing"/);
    expect(wrangler).toMatch(
      /"queue": "altsend-marketing",\s*"max_retries": 5,\s*"retry_delay": 30,\s*"dead_letter_queue": "altsend-marketing-dlq"/,
    );
  });

  it("names the marketing queue in a setting, so the code never hard-codes the name", () => {
    expect(wrangler).toMatch(/"MARKETING_QUEUE_NAME": "altsend-marketing"/);
    expect(where(/"altsend-marketing"/).filter((file) => !file.endsWith(".d.ts"))).toEqual([]);
  });

  it("keeps the transactional queue as it was", () => {
    expect(wrangler).toMatch(/"binding": "TRANSACTIONAL_QUEUE", "queue": "altsend-transactional"/);
    expect(wrangler).toMatch(/"dead_letter_queue": "altsend-transactional-dlq"/);
  });
});

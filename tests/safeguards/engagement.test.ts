import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Opens and clicks (D-136) are saved and shown, and nothing acts on them. Apple Mail Privacy
// Protection and link scanners fake opens and clicks, so an open or a click never bills, blocks,
// pauses or sends (CLAUDE.md, "Gotchas"). These tests read the source as text. They need no
// database. The behavior is tested in packages/core/src/record-engagement.db.test.ts and
// packages/core/src/engagement-reads.db.test.ts.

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

const files = [...sourceFiles(join(root, "apps")), ...sourceFiles(join(root, "packages"))].filter(
  (file) => !file.includes("/migrations/"),
);
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
const read = (path: string) => strip(readFileSync(path, "utf8"));
const rel = (path: string) => path.slice(root.length + 1).replaceAll("\\", "/");
const where = (pattern: RegExp) => files.filter((file) => pattern.test(read(file))).map(rel);
const text = (path: string) => strip(readFileSync(join(root, path), "utf8"));

const RECORD = "packages/core/src/record-engagement.ts";
const TRACKING_APP = "apps/api/src/tracking-app.ts";
const TRACKING = "packages/email/src/tracking.ts";

// The code that sends, bills, blocks or pauses. None of it may know about an open or a click.
const ACTING_CODE = [
  "packages/core/src/send-transactional.ts",
  "packages/core/src/deliver-message.ts",
  "packages/core/src/deliver-marketing.ts",
  "packages/core/src/check-auto-pause.ts",
  "packages/core/src/find-active-streams.ts",
  "packages/core/src/suppress-address.ts",
  "packages/core/src/soft-bounce-rule.ts",
  "packages/core/src/record-email-event.ts",
  "packages/core/src/usage.ts",
  "packages/core/src/broadcasts.ts",
  "packages/core/src/segments.ts",
  "packages/safeguards/src/auto-pause.ts",
  "packages/safeguards/src/send-limiter.ts",
];

describe("opens and clicks", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain(RECORD);
    expect(files.map(rel)).toContain(TRACKING_APP);
  });

  it("are named in a short list of files, and in no other", () => {
    expect(where(/"opened"|"clicked"/)).toEqual([
      "apps/api/src/app.ts",
      "apps/api/src/contract/answers.ts",
      TRACKING_APP,
      RECORD,
      "packages/core/src/search-events.ts",
      "packages/db/src/schema.ts",
    ]);
    expect(where(/likelyMachine/)).toEqual([
      "apps/api/src/app.ts",
      "apps/api/src/contract/answers.ts",
      RECORD,
      "packages/core/src/search-events.ts",
      "packages/db/src/schema.ts",
    ]);
  });

  it("never reach the code that sends, bills, blocks or pauses", () => {
    for (const path of ACTING_CODE) {
      const source = text(path);
      expect(source, path).not.toMatch(
        /"opened"|"clicked"|likelyMachine|recordEngagement|isLikelyMachine/,
      );
    }
  });

  it("are not counted as sent, delivered or active by any query that reads events by type", () => {
    // Every other reader of the events table names the types that it needs.
    const readers = where(/\bemailEvents\b/).filter(
      (file) => !/db\/src\/(schema|index)\.ts$|record-engagement\.ts$/.test(file),
    );
    expect(readers.sort()).toEqual(
      [
        "packages/core/src/check-auto-pause.ts",
        "packages/core/src/find-active-streams.ts",
        "packages/core/src/get-message.ts",
        "packages/core/src/read-stats.ts",
        "packages/core/src/record-email-event.ts",
        "packages/core/src/search-events.ts",
        "packages/core/src/soft-bounce-rule.ts",
      ].sort(),
    );
    expect(text("packages/core/src/check-auto-pause.ts")).toMatch(
      /eq\(emailEvents\.type, "complaint"\)/,
    );
    expect(text("packages/core/src/check-auto-pause.ts")).toMatch(
      /eq\(emailEvents\.type, "hard_bounce"\)/,
    );
    expect(text("packages/core/src/find-active-streams.ts")).toMatch(
      /inArray\(emailEvents\.type, \["hard_bounce", "complaint"\]\)/,
    );
    expect(text("packages/core/src/soft-bounce-rule.ts")).toMatch(
      /eq\(emailEvents\.type, "soft_bounce"\)/,
    );
    // Stats and the events of one email name the types of SES news only.
    expect(text("packages/core/src/read-stats.ts")).toMatch(
      /inArray\(emailEvents\.type, EVENT_TYPES\)/,
    );
    expect(text("packages/core/src/get-message.ts")).toMatch(
      /inArray\(emailEvents\.type, DELIVERY_EVENT_TYPES\)/,
    );
  });

  it("are saved in one place, which writes one event and changes nothing else", () => {
    expect(where(/\brecordEngagement\(/).sort()).toEqual(["apps/api/src/index.ts", RECORD].sort());
    const source = text(RECORD);
    expect(source.match(/\.insert\(/g)).toHaveLength(1);
    expect(source).toMatch(/\.insert\(emailEvents\)/);
    expect(source).not.toMatch(
      /\.update\(|\.delete\(|suppressAddress|logActivity|activityLogEntries|contacts|streamPauses|subscriptionStatus/,
    );
    // It saves nothing for a transactional email.
    expect(source).toMatch(/message\?\.stream !== "marketing"/);
  });

  it("are not written to the activity log, which holds changes made by a person, an agent or a key", () => {
    expect(text(TRACKING_APP)).not.toMatch(/activity|logActivity/i);
  });

  it("are saved without the address, the user agent or the network name", () => {
    const source = text(RECORD);
    // The user agent and the network are used to decide, and are not saved.
    const saved = /\.values\(\{([\s\S]*?)\}\)/.exec(source)?.[1] ?? "";
    expect(saved).toContain("likelyMachine");
    expect(saved).not.toMatch(/userAgent|network|email|address/i);
  });
});

describe("the open and click routes", () => {
  it("send a person to an address that the signature covers, and nowhere else", () => {
    // There is one redirect in all of the source, and it goes to the address in the signed token.
    expect(where(/\.redirect\(/)).toEqual([TRACKING_APP]);
    expect(text(TRACKING_APP)).toMatch(/c\.redirect\(target\.url, 302\)/);
    expect(text(TRACKING_APP)).not.toMatch(/req\.query|c\.req\.url|searchParams/);
  });

  it("read the token only through the signed readers", () => {
    expect(where(/readClickToken|readOpenToken/).sort()).toEqual(
      [TRACKING_APP, TRACKING, "packages/email/src/index.ts"].sort(),
    );
    expect(text(TRACKING)).toMatch(/timingSafe|verify\(/);
    // A click token and an open token are signed with different prefixes, so one never fits the other.
    expect(text(TRACKING)).toMatch(/"open:"|`open:/);
    expect(text(TRACKING)).toMatch(/"click:"|`click:/);
  });

  it("record only for a GET, and never for a HEAD", () => {
    const source = text(TRACKING_APP);
    expect(source.match(/c\.req\.method === "GET"/g)).toHaveLength(2);
  });

  it("are never cached, and give no Referer", () => {
    const source = text(TRACKING_APP);
    expect(source).toContain("no-store");
    expect(source).toContain("no-referrer");
  });

  it("are on their own door, with their own settings", () => {
    const index = text("apps/api/src/index.ts");
    expect(index).toMatch(/TRACKING_PREFIX = "\/t\/"/);
    expect(index).toMatch(/pathname\.startsWith\(TRACKING_PREFIX\)/);
  });

  it("add tracking to the HTML only, and only for marketing mail", () => {
    expect(where(/\baddTracking\(/).sort()).toEqual(
      ["apps/pipeline/src/index.ts", TRACKING].sort(),
    );
    // The transactional delivery job has no part in it.
    expect(text("packages/core/src/deliver-message.ts")).not.toMatch(/trackHtml|addTracking/);
    expect(text("apps/pipeline/src/index.ts")).toMatch(/trackHtml: trackingEnabled/);
    // It is off unless the setting says `true`.
    expect(text("apps/pipeline/src/marketing-settings.ts")).toMatch(/value === "true"/);
  });
});

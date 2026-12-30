import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Templates and placeholders (D-125). These tests read the source as text. They need no database.
// The behavior is tested in packages/core/src/templates.db.test.ts and
// packages/core/src/personalized-delivery.db.test.ts.

const root = join(import.meta.dirname, "..", "..");

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === ".wrangler") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path));
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith(".d.ts")) {
      files.push(path);
    }
  }
  return files;
}

const files = [...sourceFiles(join(root, "apps")), ...sourceFiles(join(root, "packages"))];
// The comments are cut out, so a sentence cannot make a check pass or fail.
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
const read = (path: string) => strip(readFileSync(path, "utf8"));
const rel = (path: string) => path.slice(root.length + 1).replaceAll("\\", "/");
const where = (pattern: RegExp) => files.filter((file) => pattern.test(read(file))).map(rel);
const text = (path: string) => strip(readFileSync(join(root, path), "utf8"));

describe("templates are written in one place", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain("packages/core/src/templates.ts");
  });

  it("saves and changes a template only in templates.ts, and deletes one only in the delete file", () => {
    // D-129: a delete goes through the approval gate, so it lives in its own file. That file is
    // checked in tests/approval/delete-template-segment.test.ts.
    expect(where(/\.(insert|update)\(templates\)/)).toEqual(["packages/core/src/templates.ts"]);
    expect(where(/\.delete\(templates\)/)).toEqual([
      "packages/core/src/delete-template-segment.ts",
    ]);
  });

  it("deletes a template only after a person approved: the route only calls core", () => {
    const routes = text("apps/api/src/app.ts");
    expect(routes.match(/app\.delete\("\/v1\/templates[^"]*"/g)).toEqual([
      'app.delete("/v1/templates/:id"',
    ]);
    expect(routes).toContain("deps.deleteTemplate(");
    const core = text("packages/core/src/delete-template-segment.ts");
    expect(core.indexOf("useApproval(")).toBeGreaterThan(0);
    expect(core.indexOf("useApproval(")).toBeLessThan(core.indexOf(".delete(templates)"));
  });

  it("logs a template by ID only", () => {
    const source = text("packages/core/src/templates.ts");
    const inserts = [...source.matchAll(/insert\(activityLogEntries\)\.values\((\{[\s\S]*?\})\)/g)];
    expect(inserts).toHaveLength(2);
    for (const one of inserts) {
      const entry = one[1] ?? "";
      expect(entry).not.toMatch(/\b(name|subject|bodyText|bodyHtml|values|details)\b/);
      expect(entry).toContain("targetId");
    }
  });
});

describe("a template never holds or changes a send", () => {
  it("does not touch the send queue, SES, approvals or the pause check", () => {
    for (const path of [
      "packages/core/src/templates.ts",
      "packages/core/src/load-template.ts",
      "packages/core/src/personalize.ts",
      "packages/core/src/placeholders.ts",
    ]) {
      expect(text(path), path).not.toMatch(
        /enqueue|sendRawEmail|takeSlot|approvalRequests|streamPauses|requestApproval|suppressions/,
      );
    }
  });

  it("fills a template into a send before the same checks, and adds no hold for transactional mail", () => {
    const source = text("packages/core/src/send-transactional-as.ts");
    expect(source).toContain("fillTemplateForSend(");
    expect(source).toMatch(/return sendTransactional\(/);
    // The fill is the only new step. No limit, no approval and no marketing rule is checked here.
    expect(source).not.toMatch(/checkWriteLimit|requestApproval|marketing|broadcasts/);
  });

  it("needs only the emails:send scope to send with a template", () => {
    const source = text("packages/core/src/send-transactional-as.ts");
    expect(source).toContain('"emails:send"');
    expect(source).not.toContain("templates:");
  });
});

describe("placeholders are filled in one way", () => {
  it("fills the words of a marketing email only through fillWords, per contact", () => {
    const source = text("packages/core/src/deliver-marketing.ts");
    expect(source).toContain("fillWords(");
    expect(source).toContain("contactValues(");
    // The two lines that the footer scan test looks for are still the lines that build the email.
    expect(source).toContain("text: row.bodyText,");
    expect(source).toContain("html: row.bodyHtml ?? undefined,");
    expect(source).not.toMatch(/fillPlaceholders|replace\(\/\{\{/);
  });

  it("reads the contact of the message itself, and no list of contacts, to fill the words", () => {
    const source = text("packages/core/src/deliver-marketing.ts");
    expect(source).toMatch(/eq\(contacts\.id, messages\.contactId\)/);
    expect(source).not.toMatch(/inArray\(contacts/);
  });

  it("fills placeholders only in these places", () => {
    expect(where(/\bfillPlaceholders\(/)).toEqual([
      "packages/core/src/personalize.ts",
      "packages/core/src/templates.ts",
      "packages/email/src/template.ts",
    ]);
  });

  it("fills the preview with a made-up address and no contact", () => {
    const source = text("packages/core/src/broadcast-tools.ts");
    expect(source).toContain("fillWords(");
    expect(source).not.toMatch(/contactValues|from\(contacts\)/);
  });

  it("escapes values in HTML mode and cleans them in line mode", () => {
    const source = text("packages/email/src/template.ts");
    expect(source).toMatch(/mode === "html"/);
    expect(source).toMatch(/mode === "line"/);
  });
});

describe("no log line holds a value of a template or a contact", () => {
  it("does not pass placeholder values or words to a log call in the new files", () => {
    for (const path of [
      "packages/core/src/templates.ts",
      "packages/core/src/load-template.ts",
      "packages/core/src/personalize.ts",
      "packages/core/src/placeholders.ts",
      "packages/email/src/template.ts",
    ]) {
      expect(text(path), path).not.toMatch(/console\./);
    }
  });
});

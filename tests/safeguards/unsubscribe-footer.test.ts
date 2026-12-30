import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The visible unsubscribe footer (D-120, CLAUDE.md, rule 4). Every marketing email has the link in
// its words as well as in its headers, and the footer is added in one place: the mail builder,
// beside the headers. These tests read the source as text. They need no database. The behavior is
// tested in packages/email/src/footer.test.ts and packages/core/src/deliver-marketing.db.test.ts.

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
const code = (path: string) =>
  readFileSync(join(root, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
const rel = (path: string) => path.slice(root.length + 1).replaceAll("\\", "/");
const where = (pattern: RegExp) =>
  files
    .map(rel)
    .filter((file) => pattern.test(code(file)))
    .sort();

describe("the unsubscribe footer", () => {
  it("is added in the mail builder, and nowhere else builds the footer", () => {
    expect(where(/\b(unsubscribeFooter|addToText|addToHtml)\b/)).toEqual([
      "packages/email/src/footer.ts",
      "packages/email/src/index.ts",
      "packages/email/src/mime.ts",
    ]);
  });

  it("is added next to the headers: whenever the builder adds List-Unsubscribe, it adds the footer", () => {
    const mime = code("packages/email/src/mime.ts");
    expect(mime).toMatch(/unsubscribeFooter\(unsubscribe\.url\)/);
    expect(mime).toMatch(/addToText\(plainText, footer\)/);
    expect(mime).toMatch(/addToHtml\(plainHtml, footer\)/);
    // Both bodies are used only after the footer is added.
    const from = mime.indexOf("const footer =");
    expect(from).toBeGreaterThan(mime.indexOf("List-Unsubscribe-Post"));
    expect(mime.slice(0, from)).not.toMatch(/part\("text\/(plain|html)"/);
  });

  it("is left out of a transactional email: the builder adds it only when a link is given", () => {
    const mime = code("packages/email/src/mime.ts");
    expect(mime).toMatch(/const footer = unsubscribe === undefined \? null :/);
  });

  it("is never saved in a broadcast: the delivery job gives the builder the saved words", () => {
    const delivery = code("packages/core/src/deliver-marketing.ts");
    expect(delivery).toMatch(/text: row\.bodyText,/);
    expect(delivery).toMatch(/html: row\.bodyHtml \?\? undefined,/);
    expect(delivery).not.toMatch(/Footer|addToText|addToHtml/);
  });

  it("is shown in the preview with a placeholder, never a real link", () => {
    expect(where(/\bpreviewFooter\b/)).toEqual([
      "packages/core/src/broadcast-tools.ts",
      "packages/email/src/footer.ts",
      "packages/email/src/index.ts",
    ]);
    const tools = code("packages/core/src/broadcast-tools.ts");
    expect(tools).not.toMatch(/unsubscribeUrl|buildUnsubscribeLink|UNSUBSCRIBE_/);
  });

  it("escapes the link before it goes into HTML", () => {
    const footer = code("packages/email/src/footer.ts");
    expect(footer).toMatch(/href="\$\{escapeHtml\(url\)\}"/);
    for (const char of ["&amp;", "&lt;", "&gt;", "&quot;", "&#39;"]) {
      expect(footer, char).toContain(char);
    }
  });

  it("has no I/O: no fetch, no database, no time and no random", () => {
    const footer = code("packages/email/src/footer.ts");
    expect(footer).not.toMatch(/\bfetch\(|Date\.now|new Date|Math\.random|crypto|import /);
  });
});

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildContract } from "../../apps/api/src/contract/build.ts";

// The files in contract/ are what the docs site shows (D-120). They must be what the code says
// now. When this fails after a change to the API, run `pnpm contract:build` and commit the files.

const root = join(import.meta.dirname, "..", "..");
const folder = join(root, "contract");
const bundle = JSON.parse(JSON.stringify(buildContract())) as Record<string, unknown>;

// `vitest --mode write-contract` sets this.
const { MODE } = (import.meta as unknown as { env: { MODE: string } }).env;
if (MODE === "write-contract") {
  mkdirSync(folder, { recursive: true });
  for (const [name, content] of Object.entries(bundle)) {
    writeFileSync(join(folder, name), `${JSON.stringify(content, null, 2)}\n`);
  }
}

const read = (name: string) => readFileSync(join(folder, name), "utf8");

describe("the contract bundle", () => {
  it.each(Object.keys(bundle))("%s is up to date (pnpm contract:build)", (name) => {
    expect(JSON.parse(read(name))).toEqual(bundle[name]);
  });

  it("holds no other JSON file", () => {
    const files = readdirSync(folder).filter((name) => name.endsWith(".json"));
    expect(files.sort()).toEqual(Object.keys(bundle).sort());
  });

  // Customers must not learn what the service runs on. Three values of the API still carry a
  // short name. They are part of the contract, so they cannot be renamed here.
  it("names no company or part that the service runs on", () => {
    const known = /ses_block|ses_rejected|ses_reject_event/g;
    const banned = /\b(amazon|aws|ses|cloudflare|neon|postgres|polar|hyperdrive|eventbridge|r2)\b/i;
    for (const name of Object.keys(bundle)) {
      expect(read(name).replace(known, ""), name).not.toMatch(banned);
    }
  });

  it("takes each key term from the glossary", () => {
    const glossary = readFileSync(join(root, "docs", "GLOSSARY.md"), "utf8");
    const terms = (bundle["glossary.json"] as { terms: { term: string }[] }).terms;
    for (const { term } of terms) expect(glossary).toContain(`| ${term} |`);
  });

  // docs/API.md is the contract that people read. A code that it names for a route must be in
  // the file that machines read.
  it("lists each error code that docs/API.md names for a route", () => {
    const openapi = bundle["openapi.json"] as {
      paths: Record<string, Record<string, { "x-altsend-errors": string[] }>>;
    };
    const codes = new Set(
      (bundle["errors.json"] as { errors: { code: string }[] }).errors.map((entry) => entry.code),
    );
    // Answers for a wrong URL or method are not part of a route.
    const general = new Set(["not_found", "method_not_allowed"]);
    const missing: string[] = [];
    for (const section of readFileSync(join(root, "docs", "API.md"), "utf8").split(/^## /m)) {
      const head = /^`(GET|POST|PATCH|DELETE) (\/v1\/[^`]*)`/.exec(section);
      const start = section.indexOf("**Errors");
      if (head === null || start < 0) continue;
      const block = section.slice(start);
      const rows = block.split("\n").filter((line) => /^\| \d{3}/.test(line));
      const text = rows.length
        ? rows.map((row) => row.split("|")[2]).join(" ")
        : (block.split("\n\n")[0] ?? "");
      const route = openapi.paths[head[2] ?? ""]?.[(head[1] ?? "").toLowerCase()];
      for (const [, code = ""] of text.matchAll(/`(?:\d{3} )?([a-z_]+)`/g)) {
        if (codes.has(code) && !general.has(code) && !route?.["x-altsend-errors"].includes(code)) {
          missing.push(`${head[1]} ${head[2]}: ${code}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  // The bundle says there are no MCP tools. It must not stay silent when there are some.
  it("has no MCP tool to list yet", () => {
    const source = readFileSync(join(root, "packages", "mcp", "src", "index.ts"), "utf8");
    expect(source.replace(/^\/\/.*$/gm, "").trim()).toBe("export {};");
  });
});

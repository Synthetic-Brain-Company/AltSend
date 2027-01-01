import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The test outbox (D-143) saves an email instead of sending it to SES. It must never work in
// production. These tests read the source and the configs as text. They need no database. The
// behavior is tested in packages/email/src/test-outbox.test.ts, apps/pipeline/src/sender.test.ts
// and the Workers tests of the queue Workers and of the read door.
//
// The rule: the outbox is on only when the setting ENV is exactly `test`, there is one check for it,
// and no committed Worker config or workflow sets ENV at all.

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

// A line that sets the setting ENV: `ENV=test`, `ENV: test`, `"ENV": "test"`. A name that only ends
// in ENV, such as DEPLOY_ENV, is not this setting.
const SETS_ENV = /(^|[\s"'{,])ENV["']?\s*[:=]/m;

describe("the test outbox", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain("packages/email/src/test-outbox.ts");
  });

  it("is named in a short list of files, and in no other", () => {
    expect(where(/storeInTestOutbox|readFromTestOutbox|isTestEnvironment|TEST_OUTBOX/)).toEqual([
      "apps/api/src/index.ts",
      "apps/api/src/test-outbox-app.ts",
      "apps/pipeline/src/sender.ts",
      "packages/email/src/index.ts",
      "packages/email/src/test-outbox.ts",
    ]);
  });

  it("is switched on by one check, `isTestEnvironment(env.ENV)`, and no code reads ENV in another way", () => {
    const readers = files.filter((file) => /\.ENV\b/.test(read(file)));
    expect(readers.map(rel)).toEqual(["apps/api/src/index.ts", "apps/pipeline/src/sender.ts"]);
    for (const file of readers) {
      const source = read(file);
      const uses = source.match(/\.ENV\b/g) ?? [];
      const checks = source.match(/isTestEnvironment\(env\.ENV\)/g) ?? [];
      expect(uses.length, rel(file)).toBe(checks.length);
    }
  });

  it("is on only for the exact text `test`, and the check is not weakened", () => {
    const source = read(join(root, "packages/email/src/test-outbox.ts"));
    expect(source).toMatch(/return value === "test";/);
    expect(source).not.toMatch(/toLowerCase|toUpperCase|trim\(|includes\(|startsWith\(|Boolean\(/);
  });

  it("has no committed Worker config, workflow or deploy script that sets ENV", () => {
    const places = [
      ...readdirSync(join(root, "apps"))
        .map((app) => join(root, "apps", app))
        .filter((dir) => statSync(dir).isDirectory())
        .flatMap((dir) =>
          readdirSync(dir)
            .filter((name) => /^wrangler\.(jsonc|json|toml)$/.test(name))
            .map((name) => join(dir, name)),
        ),
      ...readdirSync(join(root, ".github", "workflows")).map((name) =>
        join(root, ".github", "workflows", name),
      ),
    ];
    expect(places.length).toBeGreaterThan(5);
    for (const path of places) {
      expect(strip(readFileSync(path, "utf8")), rel(path)).not.toMatch(SETS_ENV);
    }
  });

  it("is never switched on by an example settings file", () => {
    const examples = readdirSync(join(root, "apps"))
      .map((app) => join(root, "apps", app, ".dev.vars.example"))
      .filter((path) => {
        try {
          return statSync(path).isFile();
        } catch {
          return false;
        }
      });
    expect(examples.length).toBeGreaterThan(1);
    for (const path of examples) {
      expect(readFileSync(path, "utf8"), rel(path)).not.toMatch(/^\s*ENV\s*=\s*"?test"?\s*$/m);
    }
  });

  it("is reached only through the one door, and that door only reads", () => {
    const source = read(join(root, "apps/api/src/test-outbox-app.ts"));
    expect(source).not.toMatch(/\.put\(|\.delete\(|storeInTestOutbox/);
    const index = read(join(root, "apps/api/src/index.ts"));
    expect(index).toMatch(
      /isTestEnvironment\(env\.ENV\) && pathname\.startsWith\(TEST_OUTBOX_PATH\)/,
    );
  });
});

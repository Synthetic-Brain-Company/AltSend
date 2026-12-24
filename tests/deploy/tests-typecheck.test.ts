import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

// The `tests` folder is type-checked with `tests/tsconfig.json` (D-048). Before this, no file in it
// was type-checked in CI. These tests check three things: the root `typecheck` script runs it, CI
// runs that script, and the settings are as strict as the rest of the repo. The last part runs the
// real TypeScript compiler on small sample files in a temporary folder.
const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8");
const tsc = join(root, "node_modules/.bin/tsc");

const packageJson = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
const config = JSON.parse(read("tests/tsconfig.json")) as {
  extends?: string;
  include?: string[];
  exclude?: string[];
  compilerOptions?: Record<string, unknown>;
};

describe("how the tests folder is type-checked", () => {
  it("is part of the root typecheck script, after the packages", () => {
    expect(packageJson.scripts.typecheck).toBe("turbo run typecheck && pnpm typecheck:tests");
  });

  it("runs the compiler on tests/tsconfig.json without writing files", () => {
    expect(packageJson.scripts["typecheck:tests"]).toBe("tsc --noEmit -p tests/tsconfig.json");
  });

  it("runs in CI, in the same step as the packages", () => {
    const ci = read(".github/workflows/ci.yml");
    expect(ci).toMatch(/^\s+- run: pnpm typecheck$/m);
  });

  it("uses the strict settings of the repo, and does not loosen them", () => {
    expect(config.extends).toBe("../tsconfig.base.json");
    const base = JSON.parse(read("tsconfig.base.json")) as {
      compilerOptions: Record<string, unknown>;
    };
    expect(base.compilerOptions.strict).toBe(true);
    // The only settings that tests/tsconfig.json adds. Anything else is a change to review.
    expect(config.compilerOptions).toEqual({
      types: ["node"],
      allowImportingTsExtensions: true,
    });
  });

  it("checks every TypeScript file of the folder, and leaves none out", () => {
    expect(config.include).toEqual(["**/*.ts"]);
    expect(config.exclude).toBeUndefined();
  });
});

describe("what the settings catch", () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  // Runs the compiler on one sample file. The sample is in a temporary folder that uses the real
  // settings of `tests/tsconfig.json`.
  function check(source: string, other?: { name: string; source: string }) {
    const dir = mkdtempSync(join(tmpdir(), "tscheck-"));
    dirs.push(dir);
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        extends: join(root, "tests/tsconfig.json"),
        compilerOptions: { typeRoots: [join(root, "node_modules/@types")] },
        include: ["*.ts"],
      }),
    );
    writeFileSync(join(dir, "sample.ts"), source);
    if (other) writeFileSync(join(dir, other.name), other.source);
    const result = spawnSync(tsc, ["--noEmit", "-p", dir], { encoding: "utf8" });
    return { code: result.status, out: result.stdout + result.stderr };
  }

  it("passes a correct file", () => {
    const result = check("export const a: number = 1;\n");
    expect(result.code, result.out).toBe(0);
  });

  it("catches a value of the wrong type", () => {
    const result = check('export const a: number = "text";\n');
    expect(result.code).not.toBe(0);
    expect(result.out).toContain("TS2322");
  });

  it("catches a parameter without a type", () => {
    const result = check("export function f(x) {\n  return x;\n}\n");
    expect(result.code).not.toBe(0);
    expect(result.out).toContain("TS7006");
  });

  it("catches an item of a list that may be missing", () => {
    const result = check("const list: string[] = [];\nexport const first: string = list[0];\n");
    expect(result.code).not.toBe(0);
    expect(result.out).toContain("TS2322");
  });

  it("catches a call to a name that does not exist", () => {
    const result = check("export const a = missingName(1);\n");
    expect(result.code).not.toBe(0);
    expect(result.out).toContain("TS2304");
  });

  it("allows an import that ends in .ts, as the tests and scripts use", () => {
    const result = check('import { b } from "./other.ts";\nexport const a: number = b;\n', {
      name: "other.ts",
      source: "export const b = 1;\n",
    });
    expect(result.code, result.out).toBe(0);
  });

  it("knows the Node modules, as the tests and scripts use", () => {
    const result = check(
      'import { readFileSync } from "node:fs";\nexport const a: string = readFileSync("x", "utf8");\n',
    );
    expect(result.code, result.out).toBe(0);
  });
});

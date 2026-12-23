import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// OpenTofu does not refuse a misspelled name in the `backend "s3"` block. It ignores it. A typo in
// `use_lockfile` would turn the state lock off, and nothing would say so. So this test reads
// `versions.tf` and checks every setting of the block, by exact name and value.
// (A check against a fake S3 server showed that, with `use_lockfile = true`, OpenTofu writes
// a lock file with `If-None-Match: *` and deletes it after, and that it takes no lock without it.)

const text = readFileSync(new URL("./versions.tf", import.meta.url), "utf8");

// Remove comments, so a word in a comment cannot count as a setting.
const code = text
  .split("\n")
  .map((line) => line.replace(/#.*$/, ""))
  .join("\n");

function blockBody(source: string, header: RegExp): string {
  const start = source.search(header);
  if (start === -1) throw new Error(`No block matches ${header}.`);
  const open = source.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    if (source[i] === "}") depth -= 1;
    if (depth === 0) return source.slice(open + 1, i);
  }
  throw new Error("The block is not closed.");
}

function settings(body: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of body.split("\n")) {
    const match = /^\s*([A-Za-z0-9_]+)\s*=\s*(.+?)\s*$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) result[match[1]] = match[2];
  }
  return result;
}

describe("the state backend in versions.tf", () => {
  const backend = settings(blockBody(code, /backend\s+"s3"\s*\{/));

  it("has exactly the R2 settings, so a typo cannot turn the lock off", () => {
    expect(backend).toEqual({
      region: '"auto"',
      use_lockfile: "true",
      use_path_style: "true",
      skip_credentials_validation: "true",
      skip_metadata_api_check: "true",
      skip_region_validation: "true",
      skip_requesting_account_id: "true",
      skip_s3_checksum: "true",
    });
  });

  it("holds no bucket, state key, endpoint or key", () => {
    for (const name of [
      "bucket",
      "key",
      "endpoint",
      "endpoints",
      "access_key",
      "secret_key",
      "profile",
      "token",
    ]) {
      expect(Object.keys(backend)).not.toContain(name);
    }
  });

  it("does not set `encrypt`, because we did not check that R2 takes it", () => {
    expect(Object.keys(backend)).not.toContain("encrypt");
  });

  it("needs OpenTofu 1.10 or newer, the first version with `use_lockfile`", () => {
    const match = /required_version\s*=\s*">=\s*(\d+)\.(\d+)\.\d+"/.exec(code);
    expect(match).not.toBeNull();
    const [major, minor] = [Number(match?.[1]), Number(match?.[2])];
    expect(major > 1 || (major === 1 && minor >= 10)).toBe(true);
  });
});

// Copies the contract bundle into another folder, such as contract/ of the docs repo, and writes
// SOURCE.json there: the commit it came from and a hash of each file (D-120). SOURCE.json is not
// kept in this repo, because a file cannot hold the ID of the commit that it is part of.
//
//   pnpm contract:copy ../altsend-docs/contract
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const target = process.argv[2];
if (!target) {
  console.error("Say where to copy to: pnpm contract:copy <folder>");
  process.exit(1);
}
const root = join(import.meta.dirname, "..");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
// The commit must really hold these files.
if (git("status", "--porcelain") !== "") {
  console.error("There are changes that are not committed. Commit them, then copy.");
  process.exit(1);
}

const source = join(root, "contract");
const folder = resolve(target);
mkdirSync(folder, { recursive: true });
const files = {};
for (const name of readdirSync(source).sort()) {
  if (!name.endsWith(".json")) continue;
  copyFileSync(join(source, name), join(folder, name));
  files[name] = createHash("sha256")
    .update(readFileSync(join(source, name)))
    .digest("hex");
}
const stamp = { commit: git("rev-parse", "HEAD"), builtAt: new Date().toISOString(), files };
writeFileSync(join(folder, "SOURCE.json"), `${JSON.stringify(stamp, null, 2)}\n`);
console.log(`Copied ${Object.keys(files).length} files and SOURCE.json to ${folder}.`);

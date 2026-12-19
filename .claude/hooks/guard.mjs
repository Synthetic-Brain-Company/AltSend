#!/usr/bin/env node
// Alt Send guard. Runs before every shell command and file edit Claude makes.
// It enforces the Hard rules in CLAUDE.md so they hold even when context is full.
//   deny -> exit 2 with a reason on stderr (the action is blocked)
//   ask  -> JSON on stdout (the user is asked to approve)
// Written in Node (no jq) so it works on Windows, macOS and Linux.
import { readFileSync } from "node:fs";

let input;
try {
  input = JSON.parse(readFileSync(0, "utf8"));
} catch {
  process.exit(0); // unreadable input: don't block, normal permissions apply
}

const tool = input.tool_name ?? "";
const ti = input.tool_input ?? {};

const deny = (why) => {
  process.stderr.write(`Blocked by Alt Send rules: ${why}\n`);
  process.exit(2);
};
const ask = (why) => {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason: why,
      },
    }),
  );
  process.exit(0);
};

// ---------- Shell commands ----------
if (tool === "Bash" || tool === "PowerShell") {
  const cmd = String(ti.command ?? "");
  const seg = "[^\\n;&|]*"; // stay inside one command segment

  const denyRules = [
    [new RegExp(`\\bwrangler\\s+deploy\\b(?!${seg}--dry-run)`), "only CI deploys. Use the ship skill."],
    [/\bwrangler\s+versions\s+(upload|deploy)\b/, "versions are uploaded by CI only."],
    [new RegExp(`\\bwrangler\\b${seg}\\s--remote\\b`), "remote Cloudflare commands are CI-only."],
    [/\bwrangler\s+(secret|rollback|delete)\b/, "secrets, rollbacks and deletes are done by a human or by CI."],
    [/\bwrangler\s+(kv|r2|queues|hyperdrive)\s+\S+\s+(delete|drop)\b/, "deleting Cloudflare resources needs a human."],
    [/\b(tofu|terraform)\s+(apply|destroy|import|state)\b/, "infrastructure changes are applied by CI or a human. Run `tofu plan` instead."],
    [/\baws\s+ses(v2)?\s+(delete|put|create|update)\S*/, "changing SES settings by hand is not allowed. Change infra/ and let CI apply it."],
    [/\bdrizzle-kit\s+push\b/, "generate a migration with pnpm db:generate, read the SQL, and let CI apply it."],
    [/\b(pnpm|changeset)\s+(-r\s+)?publish\b/, "packages are published by CI only."],
    [new RegExp(`\\bgit\\s+push\\b${seg}[\\s:](main|master)(?=\\s|$)`), "never push to main. Push your feature branch and open a PR."],
    [new RegExp(`\\bgit\\s+push\\b${seg}(\\s--force(?!-with-lease)\\b|\\s-f\\b)`), "no force-push. Use --force-with-lease on your own branch only."],
    [new RegExp(`\\bgit\\s+commit\\b${seg}--no-verify\\b`), "don't skip git hooks."],
    [/\bgh\s+pr\s+merge\b/, "only Mridu merges PRs (CLAUDE.md > Branch strategy). Tell Mridu the PR is ready."],
    [/\bgh\s+api\b[^\n;&|]*\/merge\b/, "only Mridu merges PRs (CLAUDE.md > Branch strategy)."],
    [/\bgit\s+branch\s+(-d|-D|--delete)\s+(main|master)\b/, "never delete main."],
    [/\b(DROP\s+(DATABASE|SCHEMA|TABLE|INDEX)|TRUNCATE|ALTER\s+TABLE\s+\S+\s+DROP)\b/i, "destructive SQL needs a human-approved PR."],
    [/(^|[\s;&|(])(npm|npx|yarn|bun)\s/, "this repo uses pnpm only (use pnpm dlx instead of npx)."],
  ];
  for (const [re, why] of denyRules) if (re.test(cmd)) deny(why);

  const addsDependency =
    new RegExp(`\\bpnpm\\b${seg}\\sadd\\b`).test(cmd) ||
    new RegExp(`\\bpnpm\\b${seg}\\s(i|install)\\s+(?![-&;|])\\S`).test(cmd);
  if (addsDependency) ask("Adding a dependency needs approval (CLAUDE.md > Conventions).");

  process.exit(0);
}

// ---------- File edits ----------
if (tool === "Edit" || tool === "Write" || tool === "MultiEdit") {
  const file = String(ti.file_path ?? "").replace(/\\/g, "/");
  const newText = [
    ti.content,
    ti.new_string,
    ...(Array.isArray(ti.edits) ? ti.edits.map((e) => e?.new_string) : []),
  ]
    .filter(Boolean)
    .join("\n");

  // Tests: never skip or focus.
  const isTestFile = /\.(test|spec)\.[cm]?[jt]sx?$/.test(file) || /\/tests\//.test(file);
  if (isTestFile && /\b(it|test|describe)\.(skip|only|todo)\s*\(|\bx(it|describe)\s*\(/.test(newText)) {
    deny("don't skip or focus tests. Fix the code, or ask the user.");
  }

  // Entity IDs come from packages/ids only.
  const isAppCode = /\/(apps|packages)\/.*\.[cm]?[jt]sx?$/.test(file) && !/\/packages\/ids\//.test(file) && !isTestFile;
  if (isAppCode && /\bnanoid\s*\(|crypto\.randomUUID\s*\(/.test(newText)) {
    ask("Entity IDs come from generateId(prefix) in packages/ids. Approve only if this is not an entity ID.");
  }

  // Never put a real secret in the repo.
  const secretPattern =
    /\b(AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{32,}|polar_(oat|pat)_[A-Za-z0-9]{20,}|re_[A-Za-z0-9_]{20,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/;
  if (secretPattern.test(newText)) {
    deny("this looks like a real key or token. Never commit secrets (CLAUDE.md > Hard rules 5 and 6).");
  }

  const protectedPaths = [
    [/\/\.github\/workflows\//, "CI workflow files"],
    [/\/\.claude\/(hooks|settings)/, "the guard rules themselves"],
    [/\/tests\/fixtures\//, "golden test fixtures"],
    [/\/tests\/(approval|access|safeguards)\//, "the approval, access or safeguard tests"],
    [/\/__snapshots__\//, "test snapshots"],
    [/(vitest|playwright)\.config\.[cm]?[jt]s$|size-limit|\/biome\.jsonc?$/, "test, lint or size-limit configuration"],
    [/\/migrations\//, "a database migration file (generate it, don't hand-edit it)"],
    [/\/packages\/core\/.*approv/i, "the approval gate"],
    [/\/packages\/safeguards\//, "the sending safeguards (consent, suppression, auto-pause, warm-up caps)"],
    [/\/packages\/auth\/.*(role|scope|permission)/i, "roles and key scopes"],
    [/\/packages\/billing\/.*(limit|ceiling|plan)/i, "plan limits and the marketing ceiling"],
    [/\/infra\//, "AWS infrastructure (SES, EventBridge)"],
  ];
  for (const [re, what] of protectedPaths) if (re.test(file)) ask(`Editing ${what} needs approval.`);

  process.exit(0);
}

process.exit(0);

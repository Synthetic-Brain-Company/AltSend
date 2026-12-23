import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// These tests read `.github/workflows/database.yml` as text and check the rules that keep an update
// of the live database safe (D-042): when it runs, who must approve, and where the database
// address goes. A change that breaks one of them must fail here, before it reaches CI. They do not
// run the workflow. The one exception is the script of the review step: it is run in a small git
// repository.

const raw = readFileSync(new URL("../../.github/workflows/database.yml", import.meta.url), "utf8");

// The same text without comments, so a word in a comment cannot count as a setting.
const code = raw
  .split("\n")
  .map((line) => line.replace(/(^|\s)#.*$/, ""))
  .join("\n");

// The text of one job: from "  name:" to the next job or the end.
function job(source: string, name: string): string {
  const lines = source.split("\n");
  const start = lines.indexOf(`  ${name}:`);
  if (start === -1) throw new Error(`There is no job "${name}".`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^ {2}[A-Za-z0-9_-]+:\s*$/.test(line));
  return rest.slice(0, end === -1 ? rest.length : end).join("\n");
}

// The steps of a job, one text per step. A step starts with "      - ".
function steps(jobText: string): string[] {
  const out: string[] = [];
  for (const line of jobText.split("\n").slice(jobText.split("\n").indexOf("    steps:"))) {
    if (/^ {6}- /.test(line)) out.push(line);
    else if (out.length > 0) out[out.length - 1] += `\n${line}`;
  }
  return out;
}

const top = code.slice(0, code.indexOf("\njobs:"));
const review = job(code, "review");
const migrate = job(code, "migrate");
const migrateSteps = steps(migrate);
const reviewSteps = steps(review);

const stepNamed = (list: string[], pattern: RegExp): number =>
  list.findIndex((step) => pattern.test(step));

describe("the database workflow", () => {
  describe("when it runs", () => {
    it("runs only on a push to main that changes migrations, and on a manual start", () => {
      expect(top).toMatch(
        /push:\n\s+branches: \[main\]\n\s+paths:\n\s+- packages\/db\/migrations\/\*\*/,
      );
      expect(top).toMatch(/workflow_dispatch:/);
    });

    it("never runs on a pull request, because the update holds the live database address", () => {
      expect(top).not.toMatch(/pull_request/);
    });

    it("has a manual box that allows data-deleting migrations, and it is off by default", () => {
      expect(top).toMatch(/allow_destructive:\n(\s+.*\n)*?\s+type: boolean\n\s+default: false/);
    });

    it("updates only from main, and only when DATABASE_ENABLED is true", () => {
      expect(migrate).toMatch(/github\.ref == 'refs\/heads\/main'/);
      expect(migrate).toMatch(/vars\.DATABASE_ENABLED == 'true'/);
    });

    it("never switches the review off", () => {
      expect(review).not.toMatch(/^\s+if:/m);
    });

    it("does one update at a time and never cancels one that has started", () => {
      expect(top).toMatch(/concurrency:\n\s+group: database-migrate\n\s+cancel-in-progress: false/);
    });

    it("waits for the review job", () => {
      expect(migrate).toMatch(/needs: review/);
    });
  });

  describe("who approves", () => {
    it("uses the environment that has the required reviewer", () => {
      expect(migrate).toMatch(/environment: database-production/);
    });

    it("keeps the review job away from every environment and secret", () => {
      expect(review).not.toMatch(/environment:/);
      expect(review).not.toMatch(/secrets\./);
      expect(review).not.toMatch(/DATABASE_URL/);
    });

    it("gives the whole workflow read-only rights", () => {
      expect(top).toMatch(/permissions:\n\s+contents: read\n/);
      expect(code).not.toMatch(/:\s*write\b/);
    });
  });

  describe("where the database address goes", () => {
    it("uses only one secret, DATABASE_URL", () => {
      const secrets = [...code.matchAll(/secrets\.([A-Za-z0-9_]+)/g)].map((match) => match[1]);
      expect(secrets.length).toBeGreaterThan(0);
      expect(new Set(secrets)).toEqual(new Set(["DATABASE_URL"]));
    });

    it("gives it to exactly four steps, and not to the install step", () => {
      const withSecret = migrateSteps.filter((step) => /secrets\.DATABASE_URL/.test(step));
      expect(withSecret).toHaveLength(4);
      const install = migrateSteps.filter((step) => /pnpm install/.test(step));
      expect(install).toHaveLength(1);
      expect(install[0]).not.toMatch(/secrets\./);
    });

    it("passes it only as an environment variable of a step, never in a command", () => {
      for (const step of migrateSteps.filter((s) => /secrets\.DATABASE_URL/.test(s))) {
        expect(step).toMatch(
          /\n\s+env:\n(\s+\w+: .*\n)*?\s+DATABASE_URL: \$\{\{ secrets\.DATABASE_URL \}\}/,
        );
      }
      expect(code).not.toMatch(/run:.*secrets\./);
    });

    it("checks that the secret is not empty, before anything uses it", () => {
      const check = stepNamed(migrateSteps, /is empty\. Set it in/);
      const first = stepNamed(migrateSteps, /pnpm db:/);
      expect(check).toBeGreaterThan(-1);
      expect(check).toBeLessThan(first);
    });

    it("never prints or traces anything", () => {
      expect(code).not.toMatch(/set -x|\becho\b|--verbose/);
    });
  });

  describe("what the update does", () => {
    it("installs, checks the address, lists, updates and then checks, in that order", () => {
      const at = [
        stepNamed(migrateSteps, /pnpm install/),
        stepNamed(migrateSteps, /is empty\. Set it in/),
        stepNamed(migrateSteps, /pnpm db:pending\n|pnpm db:pending --allow-destructive/),
        stepNamed(migrateSteps, /pnpm db:migrate:production/),
        stepNamed(migrateSteps, /pnpm db:pending --expect-none/),
      ];
      expect(at.every((index) => index >= 0)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
    });

    it("runs the production script, never the local one", () => {
      expect(code).toMatch(/pnpm db:migrate:production/);
      expect(code).not.toMatch(/db:migrate:local/);
      expect(code).not.toMatch(/drizzle-kit/);
    });

    it("lets a data-deleting migration through only when the manual box is ticked", () => {
      const list =
        migrateSteps[
          stepNamed(migrateSteps, /pnpm db:pending\n|pnpm db:pending --allow-destructive/)
        ] ?? "";
      expect(list).toMatch(
        /ALLOW_DESTRUCTIVE: \$\{\{ inputs\.allow_destructive == true && 'true' \|\| 'false' \}\}/,
      );
      expect(list).toMatch(
        /if \[ "\$ALLOW_DESTRUCTIVE" = "true" \]; then\n\s+pnpm db:pending --allow-destructive\n\s+else\n\s+pnpm db:pending\n\s+fi/,
      );
      // The flag is nowhere else.
      expect(code.match(/--allow-destructive/g)).toHaveLength(1);
    });

    it("keeps the final check strict", () => {
      const last = migrateSteps[migrateSteps.length - 1] ?? "";
      expect(last).toMatch(/pnpm db:pending --expect-none/);
      expect(last).not.toMatch(/allow-destructive/);
    });

    it("has no step that goes on after a failure", () => {
      expect(code).not.toMatch(/continue-on-error/);
    });

    it("uses only the same three first-party actions as the other workflows", () => {
      const used = [...code.matchAll(/uses: (\S+)/g)].map((match) => match[1]);
      expect(new Set(used)).toEqual(
        new Set(["actions/checkout@v4", "pnpm/action-setup@v4", "actions/setup-node@v4"]),
      );
    });
  });

  // The script of the review step is run in a small git repository.
  describe("the review step", () => {
    const step = reviewSteps[stepNamed(reviewSteps, /run summary/)] ?? "";
    const rawReview = steps(job(raw, "review"))[stepNamed(reviewSteps, /run summary/)] ?? "";

    function git(dir: string, ...args: string[]): string {
      const result = spawnSync(
        "git",
        ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.org", ...args],
        { encoding: "utf8" },
      );
      if (result.status !== 0) throw new Error(result.stderr);
      return result.stdout.trim();
    }

    function runReview(setup: (dir: string) => void, event = "push") {
      const dir = mkdtempSync(join(tmpdir(), "review-"));
      try {
        git(dir, "init", "-q");
        mkdirSync(join(dir, "packages/db/migrations"), { recursive: true });
        writeFileSync(
          join(dir, "packages/db/migrations/0000_old.sql"),
          "CREATE TABLE old_one (id text);\n",
        );
        git(dir, "add", "-A");
        git(dir, "commit", "-q", "-m", "first");
        const before = git(dir, "rev-parse", "HEAD");
        setup(dir);
        git(dir, "add", "-A");
        git(dir, "commit", "-q", "--allow-empty", "-m", "second");
        const after = git(dir, "rev-parse", "HEAD");
        const lines = rawReview.split("\n");
        const start = lines.findIndex((line) => /^\s+run: \|$/.test(line));
        const script = lines
          .slice(start + 1)
          .map((line) => line.replace(/^ {10}/, ""))
          .join("\n");
        const summary = join(dir, "summary.md");
        writeFileSync(summary, "");
        const result = spawnSync("bash", ["-e", "-c", script], {
          cwd: dir,
          env: {
            ...process.env,
            EVENT: event,
            BEFORE: before,
            AFTER: after,
            GITHUB_STEP_SUMMARY: summary,
          },
          encoding: "utf8",
        });
        return { code: result.status, summary: readFileSync(summary, "utf8") };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    it("is a plain step with no login", () => {
      expect(step).not.toMatch(/secrets\.|DATABASE_URL/);
    });

    it("shows the SQL of a new migration, and not an old one", () => {
      const result = runReview((dir) =>
        writeFileSync(
          join(dir, "packages/db/migrations/0001_new.sql"),
          "ALTER TABLE old_one ADD COLUMN note text;\n",
        ),
      );
      expect(result.code).toBe(0);
      expect(result.summary).toContain("0001_new.sql");
      expect(result.summary).toContain("ALTER TABLE old_one ADD COLUMN note text;");
      expect(result.summary).not.toContain("0000_old.sql");
    });

    it("shows a changed migration file too", () => {
      const result = runReview((dir) =>
        writeFileSync(
          join(dir, "packages/db/migrations/0000_old.sql"),
          "CREATE TABLE old_one (id text, extra text);\n",
        ),
      );
      expect(result.summary).toContain("0000_old.sql");
      expect(result.summary).toContain("extra text");
    });

    it("does not show other files, or the list file of the migrations", () => {
      const result = runReview((dir) => {
        mkdirSync(join(dir, "packages/db/src"), { recursive: true });
        mkdirSync(join(dir, "packages/db/migrations/meta"), { recursive: true });
        writeFileSync(join(dir, "packages/db/src/schema.ts"), "export const x = 1;\n");
        writeFileSync(join(dir, "packages/db/migrations/meta/_journal.json"), "{}\n");
      });
      expect(result.summary).toContain("No new migration file in this change.");
      expect(result.summary).not.toContain("schema.ts");
      expect(result.summary).not.toContain("_journal.json");
    });

    it("gets the whole history, so the old commit can be compared", () => {
      expect(review).toMatch(/actions\/checkout@v4\n\s+with:\n\s+fetch-depth: 0/);
    });

    it("says so when no migration file is new", () => {
      const result = runReview((dir) => writeFileSync(join(dir, "other.txt"), "x\n"));
      expect(result.code).toBe(0);
      expect(result.summary).toContain("No new migration file in this change.");
    });

    it("says so on a manual run", () => {
      const result = runReview(() => undefined, "workflow_dispatch");
      expect(result.code).toBe(0);
      expect(result.summary).toContain("This is a manual run.");
    });

    it("does not stop when the two commits cannot be compared", () => {
      const dir = mkdtempSync(join(tmpdir(), "review-"));
      try {
        git(dir, "init", "-q");
        const lines = rawReview.split("\n");
        const start = lines.findIndex((line) => /^\s+run: \|$/.test(line));
        const script = lines
          .slice(start + 1)
          .map((line) => line.replace(/^ {10}/, ""))
          .join("\n");
        const summary = join(dir, "summary.md");
        writeFileSync(summary, "");
        const result = spawnSync("bash", ["-e", "-c", script], {
          cwd: dir,
          env: {
            ...process.env,
            EVENT: "push",
            BEFORE: "0".repeat(40),
            AFTER: "1".repeat(40),
            GITHUB_STEP_SUMMARY: summary,
          },
          encoding: "utf8",
        });
        expect(result.status).toBe(0);
        expect(readFileSync(summary, "utf8")).toContain("Could not compare the two commits.");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});

// The two package scripts that the workflow calls.
describe("the database scripts", () => {
  const scripts = (path: string) =>
    (
      JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")) as {
        scripts: Record<string, string>;
      }
    ).scripts;
  const db = scripts("../../packages/db/package.json");
  const root = scripts("../../package.json");

  it("has the script that lists what is pending, and the root script that calls it", () => {
    expect(db["db:pending"]).toBe("node src/pending-migrations.ts");
    expect(root["db:pending"]).toBe("pnpm --filter @altsend/db run db:pending");
  });

  it("reads the production database address only from the environment", () => {
    // The local scripts read packages/db/.dev.vars. These two must not, so a file on a laptop can
    // never point them at another database.
    expect(db["db:migrate:production"]).toBe("node ./node_modules/drizzle-kit/bin.cjs migrate");
    expect(db["db:pending"]).not.toMatch(/env-file/);
    expect(root["db:migrate:production"]).toBe(
      "pnpm --filter @altsend/db run db:migrate:production",
    );
  });

  it("leaves the local script as it was", () => {
    expect(db["db:migrate:local"]).toBe(
      "node --env-file-if-exists=.dev.vars ./node_modules/drizzle-kit/bin.cjs migrate",
    );
  });
});

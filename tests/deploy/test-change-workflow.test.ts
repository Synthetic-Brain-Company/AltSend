import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// These tests read `.github/workflows/test-change.yml` as text and check the rules that keep the
// test change check safe (D-046). The workflow runs on `pull_request_target`, which gives it rights that a
// normal pull request job does not have. So the most important rule is that it never runs anything
// that comes from the pull request. A change that breaks a rule must fail here. They do not run the
// workflow. The script it calls is tested in `tests/deploy/check-test-changes.test.ts`.

const raw = readFileSync(
  new URL("../../.github/workflows/test-change.yml", import.meta.url),
  "utf8",
);

// The same text without comments, so a word in a comment cannot count as a setting.
const code = raw
  .split("\n")
  .map((line) => line.replace(/(^|\s)#.*$/, ""))
  .join("\n");

const top = code.slice(0, code.indexOf("\njobs:"));
const jobText = code.slice(code.indexOf("\njobs:"));

// The steps of the job, one text per step. A step starts with "      - ".
function steps(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    if (/^ {6}- /.test(line)) out.push(line);
    else if (out.length > 0 && /^ {7,}/.test(line)) out[out.length - 1] += `\n${line}`;
  }
  return out;
}

const list = steps(jobText);

// The commands of a step: everything from its `run:` line to the end of the step.
function commands(step: string): string {
  const at = step.search(/\n\s+run:/);
  return at === -1 ? "" : step.slice(at);
}

describe("the test change workflow", () => {
  describe("when it runs", () => {
    it("runs on pull_request_target, so the workflow and the script come from main", () => {
      expect(top).toMatch(/on:\n\s+pull_request_target:/);
    });

    it("does not run on pull_request, where a pull request could change the check", () => {
      expect(top).not.toMatch(/^\s+pull_request:/m);
    });

    it("runs again when a label is added or removed, and when new commits arrive", () => {
      const types = /types: \[([^\]]*)\]/
        .exec(top)?.[1]
        ?.split(",")
        .map((type) => type.trim());
      expect(new Set(types)).toEqual(
        new Set(["opened", "reopened", "synchronize", "labeled", "unlabeled"]),
      );
    });

    it("has no filter, so it reports on every pull request", () => {
      // A required check that is skipped stays pending, and the pull request cannot be merged.
      expect(top).not.toMatch(/\bpaths(-ignore)?:/);
      expect(top).not.toMatch(/\bbranches(-ignore)?:/);
      expect(code).not.toMatch(/^\s+if:/m);
    });

    it("keeps the names that the branch rule will use", () => {
      expect(code).toMatch(/^name: Test change check$/m);
      expect(jobText).toMatch(/\n {2}check:\n {4}name: Test change check\n/);
    });

    it("checks one pull request at a time and drops the older run", () => {
      expect(top).toMatch(
        /concurrency:\n\s+group: test-change-\$\{\{ github\.event\.pull_request\.number \}\}\n\s+cancel-in-progress: true/,
      );
    });
  });

  describe("what it may do", () => {
    it("has read-only rights, no secret and no environment", () => {
      expect(top).toMatch(/permissions:\n\s+contents: read\n/);
      expect(code).not.toMatch(/:\s*write\b/);
      expect(code).not.toMatch(/secrets\./);
      expect(code).not.toMatch(/environment:/);
    });

    it("checks out main, never the pull request", () => {
      const checkout = list.find((step) => /actions\/checkout/.test(step)) ?? "";
      expect(checkout).not.toMatch(/\bref:/);
      expect(checkout).not.toMatch(/\brepository:/);
      expect(checkout).toMatch(/fetch-depth: 0/);
    });

    it("only fetches the pull request commits, and checks nothing out from them", () => {
      expect(code.match(/\bgit \w+/g)).toEqual(["git fetch"]);
      expect(code).toMatch(/run: git fetch --no-tags origin "refs\/pull\/\$\{PR_NUMBER\}\/head"/);
    });

    it("runs one command from main, and no install, build or test of the pull request", () => {
      expect(code).not.toMatch(/\b(pnpm|npm|npx|yarn|bun)\b/);
      expect(code).not.toMatch(/setup-node|pnpm\/action-setup/);
      expect(code.match(/\bnode\b/g)).toHaveLength(1);
      expect(code).toMatch(/run: node tests\/deploy\/check-test-changes\.ts /);
    });

    it("uses only the first-party checkout action", () => {
      const used = [...code.matchAll(/uses: (\S+)/g)].map((match) => match[1]);
      expect(used).toEqual(["actions/checkout@v4"]);
    });

    it("never prints or traces anything, and never goes on after a failure", () => {
      expect(code).not.toMatch(/set -x|\becho\b|--verbose/);
      expect(code).not.toMatch(/continue-on-error/);
    });
  });

  describe("values from the pull request", () => {
    it("uses only four values from the event, and none that a person types", () => {
      const used = [...code.matchAll(/\$\{\{\s*([^}]*?)\s*\}\}/g)].map((match) => match[1]);
      expect(new Set(used)).toEqual(
        new Set([
          "github.event.pull_request.number",
          "github.event.pull_request.base.sha",
          "github.event.pull_request.head.sha",
          "contains(github.event.pull_request.labels.*.name, env.LABEL)",
        ]),
      );
    });

    it("never puts an expression inside a command", () => {
      for (const step of list) expect(commands(step)).not.toContain("${{");
    });

    it("gives every value to the command as a quoted environment variable", () => {
      const check = list.find((step) => /check-test-changes/.test(step)) ?? "";
      expect(check).toMatch(/BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
      expect(check).toMatch(/HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
      expect(check).toMatch(
        /--base "\$BASE_SHA" --head "\$HEAD_SHA" --label "\$LABEL" --has-label "\$HAS_LABEL"/,
      );
    });
  });

  describe("the label", () => {
    it("has its name in one place only", () => {
      expect(code.match(/approved-test-change/g)).toHaveLength(1);
      expect(top).toMatch(/env:\n\s+LABEL: approved-test-change\n/);
    });

    it("looks for that name in the labels of the pull request", () => {
      expect(code).toMatch(
        /HAS_LABEL: \$\{\{ contains\(github\.event\.pull_request\.labels\.\*\.name, env\.LABEL\) \}\}/,
      );
    });

    it("is not the label of the other two checks", () => {
      expect(code).not.toMatch(/destructive-migration/);
      expect(code).not.toMatch(/approved-migration-edit/);
    });
  });

  it("goes in this order: check out main, fetch the commits, check the files", () => {
    expect(list).toHaveLength(3);
    expect(list[0]).toMatch(/actions\/checkout/);
    expect(list[1]).toMatch(/git fetch/);
    expect(list[2]).toMatch(/check-test-changes/);
  });
});

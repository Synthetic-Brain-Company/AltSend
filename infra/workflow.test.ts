import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// These tests read `.github/workflows/infra.yml` as text and check the rules that keep a change to
// AWS safe (D-039): who may apply, when, and with which logins. A change that breaks one of them
// must fail here, before it reaches CI. They do not run the workflow.

const text = readFileSync(new URL("../.github/workflows/infra.yml", import.meta.url), "utf8");

// Remove comments, so a word in a comment cannot count as a setting.
const code = text
  .split("\n")
  .map((line) => line.replace(/(^|\s)#.*$/, ""))
  .join("\n");

// The text of one job: from "  name:" to the next job or the end.
function job(name: string): string {
  const lines = code.split("\n");
  const start = lines.indexOf(`  ${name}:`);
  if (start === -1) throw new Error(`There is no job "${name}".`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^ {2}[A-Za-z0-9_-]+:\s*$/.test(line));
  return rest.slice(0, end === -1 ? rest.length : end).join("\n");
}

// The text before the jobs: triggers, permissions and so on.
const top = code.slice(0, code.indexOf("\njobs:"));

const check = job("check");
const plan = job("plan");
const apply = job("apply");

describe("the infra workflow", () => {
  describe("who may change AWS", () => {
    it("applies only on a push to main, after a person approves", () => {
      expect(apply).toMatch(/github\.event_name == 'push'/);
      expect(apply).toMatch(/^\s+environment: infra-production$/m);
      expect(top).toMatch(/push:\n\s+branches: \[main\]/);
    });

    it("runs the apply only once at a time, and never cancels one that has started", () => {
      expect(apply).toMatch(/concurrency:\n\s+group: infra-apply\n\s+cancel-in-progress: false/);
    });

    it("runs the apply only after the plan", () => {
      expect(apply).toMatch(/^\s+needs: plan$/m);
    });

    it("never applies in the check job or the plan job", () => {
      expect(check).not.toMatch(/tofu apply/);
      expect(plan).not.toMatch(/tofu apply/);
      expect(apply.match(/tofu apply/g)).toHaveLength(1);
    });

    it("applies on a push, never on a pull request", () => {
      expect(apply).not.toMatch(/pull_request/);
      expect(apply).toMatch(/github\.event_name == 'push'/);
    });
  });

  describe("which logins each job gets", () => {
    it("plans with the plan environment, and applies with the production environment", () => {
      expect(plan).toMatch(/^\s+environment: infra-plan$/m);
      expect(apply).toMatch(/^\s+environment: infra-production$/m);
      expect(plan).not.toMatch(/infra-production/);
      expect(apply).not.toMatch(/infra-plan/);
    });

    it("gives no secret, no variable and no AWS login to the check job", () => {
      expect(check).not.toMatch(/secrets\./);
      expect(check).not.toMatch(/vars\./);
      expect(check).not.toMatch(/configure-aws-credentials/);
      expect(check).not.toMatch(/id-token/);
    });

    it("asks for the identity token only in the plan and apply jobs", () => {
      expect(top).not.toMatch(/id-token/);
      expect(plan).toMatch(/id-token: write/);
      expect(apply).toMatch(/id-token: write/);
    });

    it("gives the whole workflow read-only access to the repository", () => {
      expect(top).toMatch(/^permissions:\n\s+contents: read$/m);
      expect(top).not.toMatch(/contents: write/);
    });

    it("takes the AWS role from a setting, never from the file", () => {
      for (const body of [plan, apply]) {
        expect(body).toMatch(/role-to-assume: \$\{\{ vars\.INFRA_AWS_ROLE_ARN \}\}/);
        expect(body).not.toMatch(/arn:aws:iam::/);
      }
    });

    it("keeps the R2 keys out of AWS_ACCESS_KEY_ID, which the AWS login uses", () => {
      expect(code).not.toMatch(/AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN/);
      for (const body of [plan, apply]) {
        expect(body).toMatch(/R2_ACCESS_KEY_ID: \$\{\{ secrets\.R2_ACCESS_KEY_ID \}\}/);
        expect(body).toMatch(/R2_SECRET_ACCESS_KEY: \$\{\{ secrets\.R2_SECRET_ACCESS_KEY \}\}/);
      }
    });
  });

  describe("how it stays off until it is set up", () => {
    it("keeps the plan and apply jobs off until INFRA_ENABLED is true", () => {
      expect(plan).toMatch(/if: \$\{\{ vars\.INFRA_ENABLED == 'true' \}\}/);
      expect(apply).toMatch(/vars\.INFRA_ENABLED == 'true'/);
    });

    it("does not keep the check job off", () => {
      expect(check).not.toMatch(/INFRA_ENABLED/);
      expect(check).not.toMatch(/^\s+if:/m);
    });
  });

  describe("the plan", () => {
    it("runs without the lock, because the plan key is read-only, and changes nothing", () => {
      expect(plan).toMatch(/tofu plan -input=false -lock=false/);
      expect(plan).not.toMatch(/-auto-approve/);
    });

    it("applies with the lock on", () => {
      expect(apply).not.toMatch(/-lock=false/);
      expect(apply).toMatch(/tofu apply -input=false -auto-approve/);
    });
  });

  describe("the rules for the whole file", () => {
    it("never lets a failed step pass", () => {
      expect(code).not.toMatch(/continue-on-error/);
    });

    it("pins the two helpers that can hold AWS rights to a full commit", () => {
      const uses = [
        ...code.matchAll(/uses: (opentofu\/setup-opentofu|aws-actions\/[\w-]+)@(\S+)/g),
      ];
      expect(uses.length).toBeGreaterThanOrEqual(5);
      for (const match of uses) expect(match[2]).toMatch(/^[0-9a-f]{40}$/);
    });

    it("turns off the OpenTofu wrapper, so the output stays plain", () => {
      const wrapperOff = code.match(/tofu_wrapper: false/g) ?? [];
      const setups = code.match(/opentofu\/setup-opentofu@/g) ?? [];
      expect(wrapperOff).toHaveLength(setups.length);
    });

    it("never prints a secret", () => {
      expect(code).not.toMatch(/echo[^\n]*\$\{\{\s*secrets\./);
      expect(code).not.toMatch(/run:[^\n]*\$\{\{\s*secrets\./);
      expect(code).not.toMatch(/set -x|xtrace/);
    });

    it("writes the backend file so only its owner can read it", () => {
      for (const body of [plan, apply]) {
        expect(body).toMatch(/umask 077/);
        expect(body).toMatch(/> backend\.hcl/);
      }
    });

    it("stops with a clear message when a setting is empty", () => {
      for (const body of [plan, apply]) {
        for (const [kind, name] of [
          ["variable", "INFRA_STATE_BUCKET"],
          ["variable", "INFRA_STATE_KEY"],
          ["variable", "INFRA_R2_ENDPOINT"],
          ["secret", "R2_ACCESS_KEY_ID"],
          ["secret", "R2_SECRET_ACCESS_KEY"],
        ]) {
          expect(body).toContain(`The ${kind} ${name} is empty`);
        }
      }
    });

    it("runs on a change to infra/ or to this file, and on no other change", () => {
      expect(top).toMatch(
        /pull_request:\n\s+paths:\n\s+- infra\/\*\*\n\s+- \.github\/workflows\/infra\.yml/,
      );
      expect(top).toMatch(/push:\n\s+branches: \[main\]\n\s+paths:\n\s+- infra\/\*\*\n/);
    });
  });
});

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// These tests read `.github/workflows/deploy.yml` as text and check the rules that keep a deploy
// to Cloudflare safe (D-040): when it runs, which login it gets, and what it may do. A change that
// breaks one of them must fail here, before it reaches CI. They do not run the workflow.

const text = readFileSync(new URL("../../.github/workflows/deploy.yml", import.meta.url), "utf8");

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

// The steps of a job, one text per step. A step starts with "      - ".
function steps(jobText: string): string[] {
  const out: string[] = [];
  for (const line of jobText.split("\n")) {
    if (/^ {6}- /.test(line)) out.push(line);
    else if (out.length > 0) out[out.length - 1] += `\n${line}`;
  }
  return out;
}

// The text before the jobs: triggers, permissions and so on.
const top = code.slice(0, code.indexOf("\njobs:"));

const build = job("build");
const deploy = job("deploy");
const deploySteps = steps(deploy.slice(deploy.indexOf("    steps:")));

// A step that runs the deploy command (not a dry run).
const DEPLOY_COMMAND = /wrangler deploy(?! --dry-run)/;

describe("the deploy workflow", () => {
  describe("when it deploys", () => {
    it("deploys only on a push, and only when DEPLOY_ENABLED is true", () => {
      expect(deploy).toMatch(/github\.event_name == 'push'/);
      expect(deploy).toMatch(/vars\.DEPLOY_ENABLED == 'true'/);
    });

    it("never switches the build check off", () => {
      expect(build).not.toMatch(/^\s+if:/m);
      expect(build).not.toMatch(/DEPLOY_ENABLED/);
    });

    it("runs only on pull requests and on pushes to main", () => {
      expect(top).toMatch(/pull_request:\n\s+paths:/);
      expect(top).toMatch(/push:\n\s+branches: \[main\]\n\s+paths:/);
      expect(top).not.toMatch(/pull_request_target|workflow_dispatch|schedule|workflow_run/);
      expect(top).not.toMatch(/branches: \[[^\]]*\*/);
    });

    it("watches the Workers, the packages they use and the lockfile", () => {
      for (const path of [
        "apps/**",
        "packages/**",
        "pnpm-lock.yaml",
        ".github/workflows/deploy.yml",
      ]) {
        // One filter for pull requests and one for pushes.
        expect(top.split(`- ${path}\n`).length - 1).toBe(2);
      }
    });

    it("deploys one at a time, and never cancels a deploy that has started", () => {
      expect(deploy).toMatch(
        /concurrency:\n\s+group: deploy-workers\n\s+cancel-in-progress: false/,
      );
    });

    it("deploys only after the build check passes", () => {
      expect(deploy).toMatch(/^\s+needs: build$/m);
    });

    it("uses the production environment, and the build check uses none", () => {
      expect(deploy).toMatch(/^\s+environment: cloudflare-production$/m);
      expect(build).not.toMatch(/environment:/);
    });
  });

  describe("what it runs", () => {
    it("has exactly three deploy commands, all in the deploy job", () => {
      expect(code.match(new RegExp(DEPLOY_COMMAND.source, "g"))).toHaveLength(3);
      expect(deploy.match(new RegExp(DEPLOY_COMMAND.source, "g"))).toHaveLength(3);
      expect(build).not.toMatch(DEPLOY_COMMAND);
    });

    it("deploys the pipeline Worker first, then edge, then api", () => {
      const folders = deploySteps
        .filter((step) => DEPLOY_COMMAND.test(step))
        .map((step) => /working-directory: (\S+)/.exec(step)?.[1]);
      expect(folders).toEqual(["apps/pipeline", "apps/edge", "apps/api"]);
    });

    it("builds the same three Workers in the build check, with a dry run", () => {
      for (const folder of ["apps/pipeline", "apps/edge", "apps/api"]) {
        const found = steps(build).filter(
          (step) =>
            step.includes(`working-directory: ${folder}`) && /wrangler deploy --dry-run/.test(step),
        );
        expect(found, folder).toHaveLength(1);
      }
    });

    it("runs Wrangler through pnpm, so the version in the lockfile is the one that runs", () => {
      expect(code).not.toMatch(/\bnpx\b|wrangler@|wrangler-action/);
      expect(code.match(/pnpm exec wrangler deploy/g)).toHaveLength(6);
    });

    it("never sets secrets, rolls back, deletes or uses a remote command", () => {
      expect(code).not.toMatch(/wrangler\s+(secret|rollback|delete|versions)/);
      expect(code).not.toMatch(/--remote|--secrets-file/);
    });

    it("never touches the database", () => {
      expect(code).not.toMatch(/drizzle|db:migrate|DATABASE_URL|postgres/i);
    });

    it("never lets a failed step pass", () => {
      expect(code).not.toMatch(/continue-on-error/);
    });

    it("uses no action beyond the three that ci.yml already uses", () => {
      const used = [...code.matchAll(/uses:\s*(\S+)/g)].map((match) => match[1]);
      expect(used.length).toBeGreaterThanOrEqual(6);
      for (const action of used) {
        expect(["actions/checkout@v4", "pnpm/action-setup@v4", "actions/setup-node@v4"]).toContain(
          action,
        );
      }
    });
  });

  describe("the logins", () => {
    it("gives the build check no secret, no variable and no Cloudflare login", () => {
      expect(build).not.toMatch(/secrets\./);
      expect(build).not.toMatch(/vars\./);
      expect(build).not.toMatch(/CLOUDFLARE_/);
      expect(build).not.toMatch(/id-token/);
    });

    it("gives the whole file read-only access to the repository, and nothing more", () => {
      expect(top).toMatch(/\npermissions:\n {2}contents: read\n/);
      expect(code).not.toMatch(/: write\b/);
      expect(code).not.toMatch(/id-token/);
    });

    it("sets the Cloudflare login only on the steps that need it, never on the job or the file", () => {
      expect(top).not.toMatch(/CLOUDFLARE_/);
      expect(deploy.slice(0, deploy.indexOf("    steps:"))).not.toMatch(/CLOUDFLARE_|secrets\./);
      const withLogin = deploySteps.filter((step) => /CLOUDFLARE_/.test(step));
      // The check of the settings, and the three deploy steps.
      expect(withLogin).toHaveLength(4);
      for (const step of deploySteps.filter((step) => !withLogin.includes(step))) {
        expect(step).not.toMatch(/secrets\./);
      }
    });

    it("never gives the install step a login", () => {
      const install = deploySteps.filter((step) => /pnpm install/.test(step));
      expect(install).toHaveLength(1);
      expect(install[0]).not.toMatch(/CLOUDFLARE_|secrets\.|env:/);
    });

    it("takes the token and the account ID from secrets, never from the file", () => {
      expect(
        code.match(/CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}/g),
      ).toHaveLength(4);
      expect(
        code.match(/CLOUDFLARE_ACCOUNT_ID: \$\{\{ secrets\.CLOUDFLARE_ACCOUNT_ID \}\}/g),
      ).toHaveLength(4);
      // A value that is not a secret reference. The `\s` in the look-ahead stops the spaces after
      // the colon from backtracking, so a correct line is not read as a written token.
      // Only lines that set the value count. The empty-setting check reads it as "${NAME:?...}".
      expect(code).not.toMatch(/^\s+CLOUDFLARE_(API_TOKEN|ACCOUNT_ID):\s*(?!\s|\$\{\{)/m);
    });

    it("stops with a clear message when a login setting is empty", () => {
      for (const name of ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"]) {
        expect(deploy).toContain(
          `The secret ${name} is empty. Set it in the cloudflare-production environment.`,
        );
      }
      // The check comes before the first deploy.
      const first = deploySteps.findIndex((step) => DEPLOY_COMMAND.test(step));
      const checkAt = deploySteps.findIndex((step) => /is empty\. Set it in/.test(step));
      expect(checkAt).toBeGreaterThan(-1);
      expect(checkAt).toBeLessThan(first);
    });

    it("never prints or traces anything", () => {
      expect(code).not.toMatch(/set -x|\becho\b|--verbose/);
    });
  });
});

// Two things in each Worker's config decide what a deploy does to Cloudflare (D-040).
// - Without `workers_dev` and `preview_urls` set to false, Cloudflare gives a Worker with no route
//   a public address at its first deploy.
// - Without `keep_vars`, a deploy removes every plain setting that was typed in by hand in
//   Cloudflare and is not written in the config. Secrets are never removed.
describe("the Worker settings", () => {
  for (const app of ["pipeline", "edge", "api"]) {
    const raw = readFileSync(new URL(`../../apps/${app}/wrangler.jsonc`, import.meta.url), "utf8");
    const json = raw
      .split("\n")
      .filter((line) => !/^\s*\/\//.test(line))
      .join("\n");
    const config = JSON.parse(json) as {
      workers_dev?: unknown;
      preview_urls?: unknown;
      keep_vars?: unknown;
    };

    it(`keeps the public workers.dev address of the ${app} Worker closed`, () => {
      expect(config.workers_dev).toBe(false);
      expect(config.preview_urls).toBe(false);
    });

    it(`keeps the hand-set settings of the ${app} Worker at each deploy`, () => {
      expect(config.keep_vars).toBe(true);
    });
  }
});

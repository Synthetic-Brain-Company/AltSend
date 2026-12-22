---
name: ship
description: Push the branch's work, open or update the PR, watch GitHub Actions, fix failures (max 3 attempts), then hand the PR to Mridu to merge. After the merge, watch the deploy from main and delete the branch. Use at the end of every coding session.
---

# Ship

The pipeline **(proposed, see `docs/DEPLOYMENT.md` once it exists)**: feature branch → PR → CI → Mridu merges when green → deploy from `main` → delete the branch. You never merge, deploy, apply infrastructure or publish by hand. Only Mridu merges (`CLAUDE.md` > Branch strategy).

If a workflow file named here does not exist yet, say so in the report. Do not invent one.

## 1. Before pushing

- `git status`: only intended changes. No `.dev.vars`, no secrets, no real addresses, no stray screenshots.
- Run locally: `pnpm typecheck`, `pnpm lint`, affected unit tests. If a script does not exist yet, say so.
- Add `pnpm test:workers`, `pnpm test:access` and `pnpm test:approval` if you touched core, api, mcp, auth or agents.
- Add `pnpm test:safeguards` if you touched sending, contacts, consent, billing limits or events.
- Add `pnpm size` if you touched the dashboard or the site.
- If you added a migration: `pnpm db:check`, and read the SQL once more. It must be additive.
- A docs-only change needs no test run. Check that links and file names in it are right.
- Do not push something that already fails locally.

## 2. Push and open the PR

```
git add -A && git commit -m "<type>: <what changed>"
git push -u origin HEAD
gh pr view --json number,url || gh pr create --fill --base main
```

The branch is named `<type>/<short-name>` and the PR title is a conventional commit line. Say in the PR body:

- If a migration is not additive. Mridu must not merge it before the `destructive-migration` label is added, which only a human adds. Tell the user.
- If `/v1`, `/compat` or an MCP tool changed. List the added fields, routes or tools. A removal or rename is not allowed.
- If you added a dependency, with its licence.
- If a rule, an open decision or a known conflict from `CLAUDE.md` came up, and what Mridu answered.

If the PR depends on another open PR, base it on that PR's branch and say so in the body.

## 3. Watch CI

```
gh run list --branch "$(git branch --show-current)" --limit 1 --json databaseId,status,conclusion
gh run watch <run-id> --exit-status
```

If there is no workflow yet, say so and go to step 5.

## 4. If a check fails (max 3 fix attempts per session)

1. `gh run view <run-id> --log-failed`. Read the first real error, not the last line.
2. Find the root cause. Reproduce locally with the single failing test (`pnpm vitest run <file>` or `pnpm exec playwright test <file>`).
3. Fix the code. Commit `fix(ci): <cause>`, push, watch again.
4. Count the attempt.

Rules:
- Never skip, delete or weaken a test, lower a size or coverage limit, loosen an access, approval or safeguard test, update snapshots or golden fixtures, edit workflow files, or add `continue-on-error` to get green. The guard hook blocks most of this anyway.
- If the access or approval tests fail, your change probably lets a key or a role do too much. Fix the code. If you think the test is wrong, stop and ask.
- If the migration check fails, generate the migration again with `pnpm db:generate`. Never edit a migration file by hand.
- Re-run a job only once, and only for an infrastructure error (runner timeout, network failure, registry outage). Say so when you do.
- If a test passes only on a retry, report it as flaky. Do not count it as fixed.

After 3 failed attempts, stop:
- `gh pr comment <number> --body "<failing job, error, what was tried, best hypothesis>"`
- Log the session with **Status: Blocked** and tell the user what is needed.

## 5. Hand the PR to Mridu

When CI is green (or there is no CI yet), stop and tell Mridu: "PR #<number> is ready to merge: <link>". Do not merge it and do not turn on auto-merge.

## 6. After Mridu merges: watch the deploy, then delete the branch

Do this now if Mridu merges while you are still working. Otherwise the next session does it first (`CLAUDE.md` > How a session runs, step 1).

```
gh pr view <number> --json state,mergedAt
gh run list --branch main --limit 1 --json databaseId,name,status,conclusion
gh run watch <run-id> --exit-status
```

- **Green** (or no deploy workflow exists yet, and you said so): delete the branch on GitHub and locally, then update `main`:
  ```
  git switch main && git pull --ff-only
  git push origin --delete <branch>
  git branch -d <branch>
  ```
- **Red:** keep the branch. Read `--log-failed`, start a new fix branch from `main`, and run this skill again. Delete both branches once the fix is deployed.

If another open PR was based on this branch, retarget it to `main` before you delete the branch.

## 7. Report

Tell the user: PR link and that it waits for Mridu to merge, number of fix attempts, CI result, deploy and branch state if merged, and anything left for them (a label to add, a secret to set, a flaky test, a conflict to settle).

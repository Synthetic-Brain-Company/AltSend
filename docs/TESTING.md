# Testing

**Status: Proposed.** This file says which tests exist, how to run them, and which rules protect them. The rules are in `CLAUDE.md` (rule 7, "Test integrity") and they win if this file differs. The commands match `package.json`.

## The kinds of test

| Kind | File name | Needs | What it proves |
|---|---|---|---|
| Unit | `*.test.ts` | Nothing | One function or one route with fakes. |
| Database | `*.db.test.ts` | Postgres, `DATABASE_URL` | Core functions and the real queries. |
| Runtime | `*.workers.test.ts` | Postgres, and the Cloudflare test runtime | A Worker with real bindings: R2, Durable Objects, a Hyperdrive binding. |
| Scan | `tests/*/*.test.ts` | Nothing | The source, read as text: who may call what, where a word may appear. |
| Access | `tests/access` | Postgres | Roles and key scopes, route by route, with the real app. |
| Approval | `tests/approval` | Postgres for some | That no route, tool or key sends a broadcast or releases a hold around the gate. |
| Contract | `tests/contract` and `apps/api/src/contract-app.test.ts` | Nothing | That the API facts file and the app agree. |
| Deploy | `tests/deploy` | Nothing | The CI workflows and the pull request checks. |

`tests/e2e` (journeys with Playwright) is empty. No journey test exists yet.

## Commands

```
pnpm typecheck              # every package, and the tests folder
pnpm lint                   # Biome
pnpm test                   # unit tests and scan tests
pnpm test:db                # database tests (set DATABASE_URL first)
pnpm test:workers           # runtime tests of the pipeline, api and edge Workers
pnpm test:access            # tests/access
pnpm test:approval          # tests/approval
pnpm test:safeguards        # packages/safeguards only (the safeguard scan tests run in `pnpm test`)
pnpm contract:check         # the API facts file
pnpm db:check               # the schema and the migrations agree
```

To run one file, use `pnpm exec vitest run path/to/file.test.ts`. Run a runtime test from the folder of its app, for example `cd apps/api && pnpm exec vitest run src/file.workers.test.ts`.

A local database for the tests: start Postgres, set `DATABASE_URL`, then run `pnpm db:migrate:local`.

## Rules for writing a test

- **Made-up data only.** People are at `example.com` and `example.org`. No real address, name or key, ever.
- **A test never calls SES, Polar or a model.** The runtime tests replace `fetch`. In a test environment the queue Workers can use the test outbox, which is on only when `ENV` is exactly `test` (D-143).
- **The CI database is shared.** Give every row a name that is unique for the run, and clean up in `afterAll`. Delete rows in the order of their links (approvals and pauses before accounts).
- **Never skip, delete or weaken a test.** Never lower a size or coverage limit, update a snapshot, loosen an access, approval or safeguard test or a lint rule, or add `continue-on-error`, unless Mridu says so in plain words. A hook (`.claude/hooks/guard.mjs`) refuses the words for a skipped or focused test.
- **A scan test that lists things exactly** gets the new item added on purpose, with a comment, and the pull request names it under "Old tests changed on purpose". The number of checks must not shrink. If an old scan test blocks a change, shape the code to fit it first.
- **Add a test with the code.** A fix starts with a test that shows the bug.

## How a piece is proved

For every piece of work, the order is: build, run the full checks, make a work-in-progress commit, run the pull request check scripts, then plant bugs on purpose. A bug is a small wrong change in the code (a check removed, a number changed, two names swapped). Each one must make at least one test fail, and the code goes back afterward. A bug that no test catches means a missing test: add it. The count of bugs and that all were caught go in the pull request.

## What CI runs

On each pull request:

- **Typecheck, lint, unit tests**
- **Database migrations and tests**
- **Workers build check**
- **Cloudflare runtime tests**
- Three checks that read the pull request: **Migration label check** (`destructive-migration`), **Migration edit check** (`approved-migration-edit`) and **Test change check** (`approved-test-change`). Each has a script that you can run on your own commits before you push:

```
node packages/db/src/check-migration-label.ts --base <sha> --head <sha> --label destructive-migration --has-label false
node packages/db/src/check-migration-edits.ts --base <sha> --head <sha> --label approved-migration-edit --has-label false
node tests/deploy/check-test-changes.ts --base <sha> --head <sha> --label approved-test-change --has-label false
```

Use the full commit IDs. The deploy job is skipped on pull requests and runs only from `main` (`docs/DEPLOYMENT.md`).

## Not built

- Journey tests with Playwright, and accessibility tests with axe-core (`tests/e2e` is empty).
- `pnpm size` for the dashboard and site budgets. The dashboard and site do not exist yet.
- Coverage limits. No coverage tool runs.
- `pnpm test:safeguards` runs `packages/safeguards` only. The scan tests of the safeguards in `tests/safeguards` run with `pnpm test`. Decide if the script should include them.

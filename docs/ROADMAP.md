# Roadmap

**Status: Proposed.** This is a draft built only from `CLAUDE.md`. No planning document was in the repo when Phase 0 started. Mridu must confirm or change the phases and their order.

| Phase | Name | What it covers | State |
|---|---|---|---|
| 0 | Scaffold | pnpm workspace, Turborepo, strict TypeScript, Biome, Vitest, the folders from the repo map, starter docs | Done and merged (PR 3) |
| 1 | Foundations | `packages/ids` with `generateId(prefix)`, `packages/db` with Drizzle and the first additive migrations, local Postgres, CI workflows, the other `pnpm` scripts from `CLAUDE.md` | Done and merged: ids, db with one `accounts` table, `compose.yaml`, CI workflow (PR 4). `db:seed` and a schema drift check were added after PR 4. `pnpm dev` moves to Phase 2, because it needs the apps |
| 2 | Send path | Transactional send in `packages/core`, separate queues, SES through the rate-limiter Durable Object, SES events | In progress. Tables for domains, contacts, suppressions, messages and the activity log (D-005, proposed). Done: first transactional send in `packages/core` (D-006, proposed). Done: suppressing an address (D-007, proposed). Done: storing an opt-in (D-008, proposed). Done: the raw email builder in `packages/email` (D-009). Done: the SES client in `packages/email` (D-010). Done: the send limiter rules in `packages/safeguards` (D-011). Done: recording delivery, bounce and complaint events in `packages/core` (D-012). Done: auto-pause rules in `packages/safeguards` (D-013). Done: stream pauses, stored and checked by the transactional send (D-014). Done: counting complaints and pausing a stream, `checkAutoPause` (D-015). Done: the transactional bounce check and the auto-pause numbers (D-019). Done: sender identities, `createSenderIdentity` (D-020). Done: sending with a sender identity (D-021). Done: the from name in the email builder (D-022). Done: refusing text-direction characters in a from name (D-023). Done: the unsubscribe link and the marketing guard (D-024). Done: changing the unsubscribe secret without breaking old links (D-026). Done: the free-mailbox list in a settings table (D-027). Done: the send functions read that table themselves (D-028). Done: the send limiter Durable Object in `apps/pipeline` (D-029). Done: the queue job logic `deliverMessage` in `packages/core` (D-030). Done: the body store and the R2 body write in `sendTransactional` (D-031). Done: the queue Worker in `apps/pipeline` (D-032). Done: the sweep for saved emails that no job has reached, and for claims that nobody finished (D-036, proposed). Done: the SES event path, the edge Worker and the pipeline queue that saves the news (D-037, proposed). Done: the OpenTofu setup for the SES event path in `infra/` (D-038, proposed; not applied). Done: the OpenTofu state setting, a private R2 bucket (D-038, settled). Done: the CI job for `infra/` (D-039, proposed; `plan` and `apply` wait for the setup in `docs/DEPLOYMENT.md`). Done: the deploy job for the Workers (D-040, proposed; it stays off until `DEPLOY_ENABLED` is set, and that waits for the Hyperdrive binding). Done: the Hyperdrive binding with a placeholder ID (D-041, proposed; the real ID is Mridu's to make, and the deploy job stops while the placeholder is there). Done: the CI job that updates the live database, which waits for approval and stops on migrations that delete data (D-042, proposed; it stays off until Mridu does the setup). Done: the pull request check for the `destructive-migration` label (D-043, proposed; it stops a merge only after Mridu makes it a required check). Done: the pull request check for edits to a migration that is already in main (D-044, proposed; it stops a merge only after Mridu makes it a required check). Done: the pull request check for changes that can weaken the tests (D-046, proposed; the same). Done: a deleted workflow file needs the same label (D-047, proposed). Done: CI type-checks the `tests` folder (D-048, proposed). Done: the 5-minute auto-pause job (D-049, proposed). Next: the edge Worker address, telling an owner when a stream pauses, lifting a pause, and the marketing queue |
| 3 | Safeguards and broadcasts | Consent, suppression, auto-pause, warm-up caps, broadcasts, the approval gate | Not started |
| 4 | API and MCP | `/v1`, `/switch`, agent keys, the 8 MCP tools | In progress. Done: API keys and the checked send in `packages/core` (D-034, proposed). Done: the API door with one route, `POST /v1/emails` (D-035, proposed, contract in `docs/API.md`). Done: reading one email, `GET /v1/emails/{id}`, with the new `emails:read` scope (D-054, proposed). Done: an SES account block pauses the stream, `ses_block` (D-053, proposed). Done: lifting a pause in `packages/core`, owner or admin only (D-052, proposed). Done: the unsubscribe page, `/unsubscribe/<token>` in the same Worker (D-051, proposed). Next: a way to make a key, more routes, `/switch`, the MCP tools |
| 5 | Billing | Polar, active contacts, plan limits | Not started |
| 6 | Dashboard and site | React dashboard, Astro site and docs | Not started |

## Not set up yet

These scripts from `CLAUDE.md` do not exist. Each needs a package that is not installed. Each is added by the phase that needs it.

- `pnpm dev`: Phase 2, with the first app. It needs Hono and Wrangler, which need approval.
- `pnpm test:workers`, `pnpm test:access`, `pnpm test:approval`: when the first tests for those areas exist.
- `pnpm test:e2e`: needs Playwright. Phase 6.
- `pnpm size`: needs the dashboard and site. Phase 6.

## Scripts that exist

- `pnpm typecheck`, `pnpm lint`, `pnpm format`, `pnpm test`.
- `pnpm db:generate`, `pnpm db:migrate:local`, `pnpm db:check`, `pnpm db:seed`: run in `packages/db`. They read `DATABASE_URL` from `packages/db/.dev.vars` or the environment.
- `pnpm db:pending` and `pnpm db:migrate:production`: run only by the database CI job (D-042). They read `DATABASE_URL` from the environment only. Nobody runs them against the live database by hand.
- `db:check` checks the migration folder and fails when `src/schema.ts` has a change with no migration.
- `db:seed` adds made-up accounts. It is safe to run twice and refuses a database that is not on this machine.
- `pnpm test:db`: every test named `*.db.test.ts`. They need a migrated Postgres. `pnpm test` skips them.
- `pnpm test:safeguards`: the unit tests in `packages/safeguards`.

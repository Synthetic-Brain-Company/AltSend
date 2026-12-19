# Roadmap

**Status: Proposed.** This is a draft built only from `CLAUDE.md`. No planning document was in the repo when Phase 0 started. Mridu must confirm or change the phases and their order.

| Phase | Name | What it covers | State |
|---|---|---|---|
| 0 | Scaffold | pnpm workspace, Turborepo, strict TypeScript, Biome, Vitest, the folders from the repo map, starter docs | Done and merged (PR 3) |
| 1 | Foundations | `packages/ids` with `generateId(prefix)`, `packages/db` with Drizzle and the first additive migrations, local Postgres, CI workflows, the other `pnpm` scripts from `CLAUDE.md` | In progress. Done: ids, db with one `accounts` table, `compose.yaml`, CI workflow (not yet run on GitHub). Left: `db:seed`, `dev` |
| 2 | Send path | Transactional send in `packages/core`, separate queues, SES through the rate-limiter Durable Object, SES events | Not started |
| 3 | Safeguards and broadcasts | Consent, suppression, auto-pause, warm-up caps, broadcasts, the approval gate | Not started |
| 4 | API and MCP | `/v1`, `/resend`, agent keys, the 8 MCP tools | Not started |
| 5 | Billing | Polar, active contacts, plan limits | Not started |
| 6 | Dashboard and site | React dashboard, Astro site and docs | Not started |

## Not set up yet

These scripts from `CLAUDE.md` do not exist. Each needs a package that is not installed. Each is added by the phase that needs it.

- `pnpm dev`: Phase 1 and later, with the apps.
- `pnpm test:workers`, `pnpm test:access`, `pnpm test:approval`, `pnpm test:safeguards`: when the first tests for those areas exist.
- `pnpm test:e2e`: needs Playwright. Phase 6.
- `pnpm size`: needs the dashboard and site. Phase 6.
- `pnpm db:seed`: needs a seed script with made-up data. Phase 1.

## Scripts that exist

- `pnpm typecheck`, `pnpm lint`, `pnpm format`, `pnpm test`.
- `pnpm db:generate`, `pnpm db:migrate:local`, `pnpm db:check`: run in `packages/db`. They read `DATABASE_URL` from `packages/db/.dev.vars` or the environment. `db:check` only checks the migration folder is consistent. It does not yet detect a schema change with no migration.
- `pnpm test:db`: tests that need a migrated Postgres. `pnpm test` skips them.

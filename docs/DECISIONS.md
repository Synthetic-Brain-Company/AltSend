# Decisions

**Status: Confirmed** for each entry below, as marked. Newest at the top. Mridu settles conflicts and open decisions. Record the answer here and remove the matching line from `CLAUDE.md`.

## D-004: First table is `accounts`, with one migration

**Date:** 2026-12-19
**Status:** Proposed. Not yet reviewed by Mridu.

No schema document exists yet. To prove migrations work, `packages/db` has one table: `accounts` with `id` (`acc_` ID), `name` and `created_at`. It is the root of tenant isolation, so every later table links to it. Mridu must confirm the columns before more tables follow. The migration only creates a table, so it is additive.

Biome skips `packages/db/migrations`. Drizzle writes those files and nobody edits them by hand.

## D-003: Database packages and local Postgres

**Date:** 2026-12-19
**Status:** Confirmed by Mridu in the session.

Approved for `packages/db`, exact versions: `drizzle-orm` 0.45.4 (Apache-2.0), `postgres` 4.3.0 (Unlicense), `drizzle-kit` 0.31.11 (MIT, dev only). Local Postgres comes from `compose.yaml`. CI uses a Postgres service container.

## D-002: Biome checks code and config, not Markdown

**Date:** 2026-12-19
**Status:** Proposed. Not yet reviewed by Mridu.

Biome 2 also formats Markdown. It wanted to rewrite tables in `CLAUDE.md`, `AGENTS.md` and the skill files. Those files are the rules, so we do not reformat them as a side effect of a lint run. `biome.json` skips `*.md`. The guard hook folder `.claude/hooks` is skipped too.

## D-001: Phase 0 scope and first dev dependencies

**Date:** 2026-12-19
**Status:** Confirmed by Mridu in the session.

`docs/ROADMAP.md` did not exist, so Phase 0 had no written scope. Mridu chose: scaffold plus starter docs, with no `packages/ids` code yet.

Mridu approved five root dev dependencies, pinned to exact versions: `typescript`, `turbo`, `@biomejs/biome`, `vitest`, `@types/node`. No runtime packages were added.

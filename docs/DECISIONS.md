# Decisions

**Status: Confirmed** for each entry below, as marked. Newest at the top. Mridu settles conflicts and open decisions. Record the answer here and remove the matching line from `CLAUDE.md`.

## D-002: Biome checks code and config, not Markdown

**Date:** 2026-12-19
**Status:** Proposed. Not yet reviewed by Mridu.

Biome 2 also formats Markdown. It wanted to rewrite tables in `CLAUDE.md`, `AGENTS.md` and the skill files. Those files are the rules, so we do not reformat them as a side effect of a lint run. `biome.json` skips `*.md`. The guard hook folder `.claude/hooks` is skipped too.

## D-001: Phase 0 scope and first dev dependencies

**Date:** 2026-12-19
**Status:** Confirmed by Mridu in the session.

`docs/ROADMAP.md` did not exist, so Phase 0 had no written scope. Mridu chose: scaffold plus starter docs, with no `packages/ids` code yet.

Mridu approved five root dev dependencies, pinned to exact versions: `typescript`, `turbo`, `@biomejs/biome`, `vitest`, `@types/node`. No runtime packages were added.

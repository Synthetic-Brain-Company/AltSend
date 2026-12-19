# Session log

One entry per working session, newest at the top. At the start of a session, read the last 2 entries only. The `log-session` skill adds entries.

---

## Session 01: Phase 0 scaffold (branch `claude/inspiring-babbage-pyqg5m`)

**Date:** 2026-12-19
**Scope:** Start Phase 0. `docs/ROADMAP.md` did not exist, so Mridu chose the scope: scaffold plus starter docs, no `packages/ids` code.
**Done:**
- Root files: `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json` (strict), `biome.json`, `.gitignore`, `pnpm-lock.yaml`.
- Every folder from the repo map in `CLAUDE.md`: 5 apps, 10 packages, `infra/`, `tests/{e2e,access,approval,safeguards,fixtures}`. Each workspace has a `package.json`, a `tsconfig.json` and an empty `src/index.ts`. Folders with no code have a `.gitkeep`.
- `apps/api/.dev.vars.example` with `ENV=development` only.
- Working scripts: `pnpm typecheck`, `pnpm lint`, `pnpm format`, `pnpm test`.
- Docs: `docs/ROADMAP.md`, `docs/DECISIONS.md`, `docs/GLOSSARY.md`, this log. All start with a status line.
- No migrations. No API or MCP change.
- Five root dev dependencies, approved by Mridu, exact versions: `typescript` 7.1.2, `turbo` 2.11.17, `@biomejs/biome` 2.6.11, `vitest` 5.1.2, `@types/node` 26.6.12. No licence check was done.

**Decisions:** D-001 (scope and dependencies, confirmed) and D-002 (Biome skips Markdown, proposed) in `docs/DECISIONS.md`.
**Checked:**
- `pnpm install` / `pnpm add -D -E -w ...`: ok, 46 packages added.
- `pnpm typecheck`: 15 of 15 workspace tasks pass.
- `pnpm lint`: 51 files checked, no errors.
- `pnpm test`: no test files exist, so it exits 0 because of `--passWithNoTests`. This proves nothing yet.
- Not run: `test:workers`, `test:access`, `test:approval`, `test:safeguards`, `test:e2e`, `size`, `db:*`. These scripts do not exist. See "Not set up yet" in `docs/ROADMAP.md`.
- Hit a problem on the way: the first `biome.json` linted `CLAUDE.md`, `AGENTS.md` and the skills as Markdown and failed. Fixed by skipping `*.md` (D-002). Also replaced the deprecated `recommended` field with `preset`.

**Not done:**
- No PR opened. The session rules say to open one only when asked. Mridu must say if one should open.
- Branch name `claude/inspiring-babbage-pyqg5m` does not follow `<type>/<short-name>` from `CLAUDE.md`. The session fixed it. Mridu must decide if a rename is needed before the PR.
- `docs/ROADMAP.md` is my draft from `CLAUDE.md`. Mridu must confirm the phases.
- No CI workflow exists yet. Phase 1.
- Known conflicts and open decisions in `CLAUDE.md` are still open.

**Status:** Complete

---

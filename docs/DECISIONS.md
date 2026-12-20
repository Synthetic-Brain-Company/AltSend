# Decisions

**Status: Confirmed** for each entry below, as marked. Newest at the top. Mridu settles conflicts and open decisions. Record the answer here and remove the matching line from `CLAUDE.md`.

## D-005: Tables for the send path

**Date:** 2026-12-20
**Status:** Proposed. Mridu said to go with the agent's defaults. Please review the columns once.

No schema document exists, so the agent chose these. Added in migration `0001`, which only creates types, tables, constraints and one index.

| Table | Prefix | Columns beyond `id`, `account_id`, `created_at` |
|---|---|---|
| `domains` | `dom_` | `name`, `status` (pending, verified, failed) |
| `contacts` | `ctc_` | `email`, `subscription_status` (never_subscribed, subscribed, unsubscribed) |
| `suppressions` | `sup_` | `email`, `reason` (unsubscribe, bounce, complaint, manual) |
| `messages` | `msg_` | `domain_id`, `contact_id`, `stream`, `from_address`, `subject`, `status`, `idempotency_key` |
| `activity_log_entries` | `act_` | `actor_type` (person, agent, key, system), `actor_id`, `action`, `target_type`, `target_id` |

Rules the database enforces:
- Every table links to an account. `messages` link to a domain and a contact by account and ID together, so a message cannot point at another account's data.
- Emails and domain names must be lower case, so a different spelling cannot get around a suppression.
- One contact, one suppression and one domain name per account. One idempotency key per account.
- No link deletes rows: removing an account with data is refused. Deleting data goes through the approval gate.

Open questions for Mridu:
1. Is a suppression per account (as built) or shared by all accounts?
2. Where does the message body live: in Postgres or in R2? This PR stores no body. Queue jobs carry IDs only.
3. Consent records (`cns_`), lists (`lst_`), templates, broadcasts and events are not built yet.
4. Are the status lists right? Adding a value later is additive. Removing one is not.

## D-004: First table is `accounts`, with one migration

**Date:** 2026-12-19
**Status:** Confirmed by Mridu in the session (2026-12-20), as built: `id`, `name`, `created_at`.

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

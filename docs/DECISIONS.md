# Decisions

**Status: Confirmed** for each entry below, as marked. Newest at the top. Mridu settles conflicts and open decisions. Record the answer here and remove the matching line from `CLAUDE.md`.

## D-008: Storing an opt-in

**Date:** 2026-12-22
**Status:** Proposed. Mridu said to go with the agent's defaults. Please review once.

`recordOptIn` in `packages/core` stores a person's yes to marketing mail. `CLAUDE.md` says marketing goes only to contacts with a stored opt-in, so this is the base for that rule.

- A new table, `consents` (`cns_` IDs). One row per opt-in: the contact, a source (`api`, `form`, `import` or `dashboard`), an optional short note and the time. Rows are only added, never changed. The contact must belong to the same account, and the database enforces it.
- `recordOptIn` makes the contact if needed, marks it `subscribed`, saves one consent row and logs `contact.subscribed`. The log names rows by ID and holds no address.
- It is safe to repeat. A contact that is already subscribed gets no second row. Five calls at once make one row.
- **A suppressed address is refused** with `recipient_suppressed`. This follows "nothing re-adds a suppressed address". It also means a person who unsubscribed cannot opt in again through this function.
- The note has a limit of 500 characters, from a constant in core. It is for text like "ticked the box on the sign-up page". It must not hold a message body, an IP address or other personal data.
- The migration is additive: one new type and one new table.

Open questions for Mridu:
1. A person who unsubscribed wants to come back. This needs the way to lift a suppression (D-007 question 1). It must go through the approval gate.
2. Is a note enough proof of consent? The planning notes mention double opt-in and consent proof. Hosted sign-up forms are not built (see "Open decisions" in `CLAUDE.md`). A later change can add a confirmed-at time or a link to the confirm email.
3. A suppression made at the same moment as an opt-in could leave a subscribed contact who is also suppressed. Sending checks the suppression list anyway, so no mail goes out. A later change can lock the row to close the gap.
4. Same as D-006 question 3: who may call this is not checked yet.

## D-007: Suppressing an address

**Date:** 2026-12-20
**Status:** Proposed. Mridu said to go with the agent's defaults. Please review once.

`suppressAddress` in `packages/core` stops all mail to one address in one account. Reasons: unsubscribe, bounce, complaint, manual. It is safe to repeat. Five calls at once make one suppression. The first reason stays.

- An unsubscribe also marks an existing contact as unsubscribed. It does not create a contact. A bounce, a complaint or a manual block leaves the contact status alone.
- The activity log gets `address.suppressed` and, when a contact really changed, `contact.unsubscribed`. Entries name rows by ID and hold no address.
- **Nothing removes a suppression.** No function for it exists. `CLAUDE.md` says nothing re-adds a suppressed address, and deleting data goes through the approval gate.

Open questions for Mridu:
1. How does a suppression get lifted, for example when a person asks to be added back? It must go through the approval gate. It needs a design first.
2. A bounce usually is not forever (a full mailbox). Should a bounce suppression expire, or only hard bounces suppress? The bounce rules belong to the SES events work.
3. Same as D-006 question 3: who may call this is not checked yet.

## D-006: First transactional send in `packages/core`

**Date:** 2026-12-20
**Status:** Proposed. Mridu said to go with the agent's defaults. Please review once.

`sendTransactional(db, config, input)` accepts one email: it checks it, saves a queued message and a contact, and writes an activity entry, all in one transaction. It does not call SES or a queue, and it stores no body yet.

It refuses only for these reasons. Each has a stable code and names the field: `invalid_email`, `invalid_subject`, `sender_domain_not_allowed` (free mailbox), `sender_domain_not_found` (another account's domain looks the same), `sender_domain_not_verified`, `recipient_suppressed`. Plans, contact limits and marketing rules never stop it.

The same idempotency key in one account returns the same message, with `duplicate: true`. Five sends at once with one key make one message.

Open questions for Mridu:
1. **Free-mailbox list.** The list is not in the code. The caller passes it as config. Where does it live: a settings table, a Worker variable, or a file? Which domains are on it?
2. **Unsubscribe and transactional mail.** `CLAUDE.md` says an unsubscribe suppresses the address, and a suppressed address stops transactional mail. So a person who unsubscribes from marketing gets no password reset. Is that intended? A contact marked unsubscribed but with no suppression still gets transactional mail today.
3. **Who may call it.** This function trusts the account and actor it is given. Roles and key scopes arrive with auth. No door may call it before that.
4. **Stream auto-pause** is not checked yet. It needs the bounce and complaint data.
5. **Body, queue and SES** come in later PRs.

Also in this PR: `packages/db`, `packages/safeguards` and `packages/core` get an `exports` entry, and `packages/db` re-exports `and` and `eq` from Drizzle, so `core` needs no new dependency.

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

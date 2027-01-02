# Session log

One entry per working session, newest at the top. At the start of a session, read the last 2 entries only. The `log-session` skill adds entries.

---

## Session 155: Three small known gaps (branch `feat/known-gaps`)

**Date:** 2027-01-02
**Scope:** Piece 5 of the round D-151 to D-155.
**Done:**
- A signed-in person takes back their own approval request with the cookie. It only ends a request.
- A repeat of `POST /v1/keys` with the same `Idempotency-Key` gets `409 key_already_created` and makes no second key. Migration `0044`.
- Old "not done here yet" comments fixed where the code now does the thing.
- Docs: API, AI agents, D-155.
**Not done / open:** four questions. See D-155.
**Old tests changed on purpose:** None.
**Next:** Mridu merges PRs 156 and this one in order. Then the next five.

---

## Session 154: Clean-up of old sign-in rows, and invite-only sign-up (branch `feat/sign-in-housekeeping`)

**Date:** 2027-01-02
**Scope:** Piece 4 of the round D-151 to D-155. It answers two open points of D-139.
**Done:**
- A timed job that deletes old sessions, rate limit counts, links and invites once they ended more than `SIGN_IN_RETENTION_DAYS` ago. Off until the setting is set. Counts only in the log.
- The setting `AUTH_SIGN_UP` (`open` or `invite_only`). With `invite_only`, only an address with an open invite can sign up. The answer is `403 sign_up_closed`.
- Docs: API, deployment, security, glossary, D-154.
**Not done / open:** the dashboard words, and four questions. See D-154.
**Old tests changed on purpose:** None.
**Next:** D-155.

---

## Session 153: Team invites and choosing an account (branch `feat/team-invites`)

**Date:** 2027-01-02
**Scope:** Piece 3 of the round D-151 to D-155. It builds what D-149 left open: a way to bring a second person into an account.
**Done:**
- Four routes for a person: invite, list, end, accept. The token is in the email only, and saved as a hash. An invite never makes an owner. Fixed words in the email. 20 invites a day for each account.
- `X-Account-Id` picks one of the accounts of a person. `GET /v1/me` lists them. An account that is not the person's gets `404 not_found`.
- A fix in piece 2, pushed to its branch: the routes for a person worked only while the email check was off. Now they work with it on too.
- Migration `0043` (`member_invites`), additive. Docs: API, deployment, security, glossary, D-153.
**Not done / open:** the dashboard pages, and six questions. See D-153.
**Old tests changed on purpose:** yes, each named in D-153. Nothing was removed or weakened.
**Next:** D-154.

---

## Session 152: Our own mail: reset of a password and check of an email address (branch `feat/system-mail`)

**Date:** 2027-01-02
**Scope:** Piece 2 of the round D-151 to D-155. It answers open question 1 of D-139.
**Done:**
- System mail (`sendSystemMail`): an email from one account of ours, through the same checks, queue and limiter as any transactional send. Off until `SYSTEM_MAIL_ACCOUNT_ID` and `SYSTEM_MAIL_FROM` are set.
- Reset of a password by email (three routes under `/auth`) and an optional check of the email address (`AUTH_REQUIRE_EMAIL_CHECK`, two routes). The answer to a reset request is the same for every address.
- A fix in the same piece: the database connection now closes after the work that runs after the answer.
- Docs: API, deployment, security, glossary, D-152.
**Not done / open:** the dashboard page for the reset link, and five questions. See D-152.
**Old tests changed on purpose:** None.
**Next:** D-153.

---

## Session 151: The marketing bounce rule per send (branch `feat/marketing-bounce-rule`)

**Date:** 2027-01-02
**Scope:** Piece 1 of the round D-151 to D-155. It builds the rule of D-016 item 6 that was missing.
**Done:**
- The marketing stream now pauses when one broadcast has 4% hard bounces, with at least 200 emails behind the rate. Each broadcast is judged alone, and the worst one decides. The transactional check did not change.
- New tests: 32 database tests in core, 6 runtime tests through the real timer.
- Docs: safeguards, deliverability and runbooks now say it is built. D-151, glossary, roadmap.
**Not done / open:** the pause record does not name the broadcast, and three small questions. See D-151.
**Old tests changed on purpose:** None.
**Next:** D-152.

---

## Session 150: The four owner docs (branch `docs/four-owner-docs`)

**Date:** 2027-01-01
**Scope:** Piece 5 of the round D-146 to D-150. Docs only.
**Done:**
- `docs/ARCHITECTURE.md`, `docs/DELIVERABILITY.md`, `docs/RUNBOOKS.md` and `docs/AI_AGENTS.md`, each with a status line and a "not built" list.
- Read every claim from the code or a decision. Fixed five wrong claims that I had first written from memory.
- Found one wrong line in `docs/SAFEGUARDS.md` (the bounce rule per send for marketing is not built) and corrected it.
- D-150, roadmap.
**Not done / open:** five questions in D-150. `docs/SCREENS.md` and `docs/PRD.md` are still missing. The stale comment in `check-auto-pause.ts` is not changed.
**Next:** a new round. The marketing bounce rule per send is the best next fix.

---

## Session 149: The team routes (branch `feat/team-routes`)

**Date:** 2027-01-01
**Scope:** Piece 4 of the round D-146 to D-150. It builds the first routes that change who has access to an account.
**Done:**
- Three routes for a signed-in owner or admin: list the people, change a role, remove a person (`/v1/team/members`). No key can call them.
- An admin cannot touch an owner. The last owner cannot be demoted or removed, even when two owners try at the same moment (one transaction, owners locked).
- New error codes `member_not_found`, `invalid_role`, `last_owner`. Contract, `docs/API.md` and `contract/` updated.
- New tests: 38 database tests in core, 28 route tests, 6 tests with a real sign-in, 4 runtime tests through the real Worker, 10 scan tests, and the generic access tests now cover the three routes.
- D-149, glossary, roadmap.
**Not done / open:** an invite (a second person can only be added with a database change), a choice between two accounts, stopping the keys of a removed person. See D-149.
**Old tests changed on purpose:** 52 test files got three unused stubs. `contract-app.test.ts` got three table entries. `route-access.db.test.ts` got the kind `team`. `person-access.db.test.ts` got the three routes and a sample body (approved by Mridu). `lists.test.ts` was not changed: the new names were shaped to fit it. See D-149.
**Next:** D-150.

---

## Session 148: An email when a stream pauses (branch `feat/pause-alert`)

**Date:** 2027-01-01
**Scope:** Piece 3 of the round D-146 to D-150. It builds the alert of D-016 item 1 and D-018 item 3.
**Done:**
- A timed job tells the owners and admins of an account once for each pause. It claims the pause first, gives it back if no email could be sent, and goes through the send limiter.
- New column `stream_pauses.alerted_at` (migration 0042, additive).
- Four optional settings, and the job is off until `PAUSE_ALERT_FROM` is set.
- New tests: 24 database tests in core, 25 settings tests, 7 runtime tests through the real timer, 10 scan tests.
- D-148, deployment doc, safeguards doc, glossary, example settings.
**Not done / open:** the dashboard banner, a second email when nobody reacts, an opt-out. See D-148.
**Mridu must do:** verify a sending domain in SES and set `PAUSE_ALERT_FROM` and `PAUSE_ALERT_BATCH_SIZE` in Cloudflare before the first deploy.
**Next:** D-149.

---

## Session 147: Transactional first, and a cap for each account (branch `feat/send-priority`)

**Date:** 2027-01-01
**Scope:** Piece 2 of the round D-146 to D-150. It builds items 4 and 5 of D-018.
**Done:**
- The limiter leaves reserved slots of the burst to transactional mail (`MARKETING_RESERVED_SLOTS`).
- The limiter holds one account's marketing at a daily number (`MARKETING_ACCOUNT_DAILY_CAP`). The count is saved together with the slot, and only for a send that was allowed.
- Both settings are optional, read for marketing only, and a mistake in them never stops a transactional send.
- The marketing queue passes the account. Core changed by one word in two lists.
- New tests: pure rules, the settings, the Durable Object, the marketing queue in the real runtime, and a scan that keeps both rules for marketing only.
- D-147, deployment doc, safeguards doc, glossary, example settings.
**Not done / open:** a cap for each account on transactional mail (rule 3), a clean-up of old counts. See D-147.
**Mridu must do:** pick the two numbers and set them in Cloudflare before the first deploy, if wanted.
**Next:** D-148.

---

## Session 146: A person changes things with the cookie (branch `feat/person-writes`)

**Date:** 2027-01-01
**Scope:** Piece 1 of the round D-146 to D-150. Mridu said yes to changing two old access tests.
**Done:**
- Every route that changes something now takes the cookie, with the write scopes of the role. The log and approval requests name the person.
- `PERSON_WRITE_SCOPES`, `writerFor`, `actorOf`, `asPerson` in core. Three routes moved to the one caller check.
- Old tests changed on purpose: `person-reads-app.test.ts` and `person-reads.db.test.ts`, one each. Seven old approval scan tests stayed as they were.
- New tests: 13 core, 11 route, 16 access (every role on every write route), 3 runtime.
- D-146, `docs/API.md`, security, glossary, roadmap, contract file.
**Not done / open:** withdraw by a person, a person route for keys with `keys:write`, four eyes. See D-146.
**Next:** D-147.

---

## Session 145: Opens and clicks in the stats (branch `feat/stats-engagement`)

**Date:** 2026-12-31
**Scope:** Piece 5 of the round D-141 to D-145. Stacked on piece 4 (session 144).
**Done:**
- `GET /v1/stats?include=engagement` adds four numbers (opened, clicked, and the two likely-machine numbers), in the whole answer, each day and each stream. Without `include`, nothing changes.
- The queries are in `record-engagement.ts`. No old test was changed.
- Tests: 10 database tests, 5 route tests, 3 runtime tests.
- D-145, `docs/API.md`, the contract file, roadmap.
**Not done / open:** a rate, and the base of a rate. See D-145.
**Next:** the round is done. Open: MCP server (needs two packages), Polar billing (needs decisions).

---

## Session 144: The owner docs (branch `docs/owner-docs`)

**Date:** 2026-12-31
**Scope:** Piece 4 of the round D-141 to D-145. Docs only. Stacked on piece 3 (session 143).
**Done:**
- `docs/SAFEGUARDS.md`, `docs/SECURITY.md`, `docs/TESTING.md` and `docs/BILLING.md`, each with a status line and each claim read from the code or from a decision.
- D-144, roadmap.
**Not done / open:** the billing questions (seven, in `docs/BILLING.md`), and the first-broadcast review, which has no design. See D-144.
**Next:** D-145.

---

## Session 143: A test outbox (branch `feat/test-outbox`)

**Date:** 2026-12-31
**Scope:** Piece 3 of the round D-141 to D-145. Stacked on piece 2 (session 142). No new package, no migration.
**Done:**
- A test outbox: when `ENV` is exactly `test`, both queue paths save the raw email in R2 and do not call SES. `GET /test/outbox/{message ID}` reads it, only in that environment.
- Scan tests keep it out of production: one check, no committed config or workflow sets `ENV`, a fixed list of files.
- Tests: 8 email package tests, 4 sender tests, 4 door tests, 3 door tests in the runtime, 4 queue Worker tests and 2 marketing queue tests in the runtime, 7 scan tests.
- Docs: D-143, DEPLOYMENT.md, glossary, roadmap.
**Not done / open:** the domain check still needs SES. See the open questions in D-143.
**Next:** D-144.

---

## Session 142: Opens and clicks in the results of a broadcast (branch `feat/broadcast-engagement`)

**Date:** 2026-12-31
**Scope:** Piece 2 of the round D-141 to D-145. Stacked on piece 1 (session 141). No new package, no migration, no setting.
**Done:**
- `GET /v1/broadcasts/{id}/results` has a new field `engagement`: `opened`, `clicked`, `likelyMachineOpened`, `likelyMachineClicked`. It counts emails, not events, and keeps programs apart (D-136).
- Contract table, bundle, API.md, roadmap.
- Tests: 6 new tests with a real database. Three old tests that list the answer exactly got the new item (named in D-142 and in the PR).
**Not done / open:** stats still leave out opens and clicks. See the open questions in D-142.
**Next:** D-143.

---

## Session 141: A signed-in person may read (branch `feat/person-reads`)

**Date:** 2026-12-31
**Scope:** Piece 1 of the next "Pick next five" round (D-141 to D-145). It starts from `main`, after PR 141 and PR 142 were merged. No new package, no migration, no setting.
**Done:**
- A person with the sign-in cookie may call 40 of the 42 GET routes. The role gives the read scopes (`packages/core/src/person-scopes.ts`).
- The contract table, the API bundle and API.md say which routes. A key in the header always wins, and a cookie never opens a route that writes.
- Tests: 6 core, 11 route tests with fakes, 11 with a real database, 1 in the Cloudflare runtime. A flaky test in the sign-in piece was fixed in PR 141.
- Docs: D-141, API.md, glossary, roadmap.
**Not done / open:** the MCP server needs two packages (`agents` 0.39.0 and `@modelcontextprotocol/sdk` 1.32.3). Mridu said yes, but the install command was denied, so nothing was added. See the open questions in D-141.
**Next:** D-142.

---

## Session 140: A person approves, rejects and lifts a pause (branch `feat/person-approvals`)

**Date:** 2026-12-31
**Scope:** Piece 2 of "Pick next five." (D-139 to D-143). Stacked on piece 1 (session 139). No new package, no migration, no setting.
**Done:**
- `POST /v1/approvals/{id}/approve`, `POST /v1/approvals/{id}/reject` and `POST /v1/streams/pauses/{id}/lift`: routes for a signed-in person, owner or admin only. A key gets `401 not_signed_in`. Core checks the role and the account.
- Core `liftPauseAs`: lifts one pause by its ID, in one statement.
- Contract table, the many `*-app.test.ts` fakes, and API.md.
- Tests: 13 core tests with a real database, 27 route tests, 3 Workers tests, and `person-access.db.test.ts` now uses a real target for each route.
- Docs: D-140, API.md, roadmap.
**Not done / open:** the dashboard still has no read routes for a person (every read route needs a key). See the open questions in D-140.
**Next:** D-141, the MCP server with its eight tools.

---

## Session 139: Sign-in with Better Auth (branch `feat/sign-in`)

**Date:** 2026-12-31
**Scope:** Piece 1 of "Pick next five." (D-139 to D-143). Starts from `main`. Mridu approved three packages: Better Auth, the Cloudflare Agents SDK and Polar. Only Better Auth is added here.
**Done:**
- `packages/auth`: settings reader, `createAuth` (email and password, 12 to 128 characters, 7-day sessions, rate limit in Postgres, telemetry off, our ID prefixes), workspace creation with a lock, and `personFromRequest` (cookie, trusted `Origin` for calls that change things, role from `members`).
- Migration 0041 (additive): `user`, `session`, `account`, `verification`, `rate_limit`, `members`, type `member_role`. Prefixes `ses_`, `aut_`, `vrf_`, `rlm_`.
- `/auth` door in `apps/api/src/auth-app.ts` with four open routes and our error shape. `GET /v1/me`. New codes `not_signed_in`, `invalid_origin`, `invalid_credentials`, `too_many_requests`. The contract table has `roles` for person routes.
- Tests: settings, a real-database test of sign-up, sign-in, rate limit, role and origin, a Workers test in workerd, app tests, and `tests/access/person-access.db.test.ts`.
- Docs: D-139, API.md, DEPLOYMENT.md (3 settings), GLOSSARY, ROADMAP (and its stale "Not set up yet" list).
**Not done / open:** no email check, no reset by email, open sign-up, no job that cleans old rate limit rows, one workspace per person. See the open questions in D-139.
**Next:** D-140, the person routes that approve or reject a request and lift a pause.

---

## Session 138: Access tests for every route (branch `feat/access-tests`)

**Date:** 2026-12-31
**Scope:** Piece 5 of "Pick next five." (D-134 to D-138). Stacked on piece 4 (session 137).
**Done:**
- `pnpm test:access` and `tests/access/route-access.db.test.ts`: for every route in the contract table, with the real app, real keys, real core and a real Postgres: 401 for a missing, bad, unknown or revoked key; 403 for each missing scope and for a key with only an unrelated scope; a key with the right scopes passes; another account's resource is 404 with the same answer as a missing one; no data of account B changes.
- Docs: D-138, the roadmap.
- Break tests: 19 planted mistakes. 13 caught by the new file. 6 hidden by a second check in another layer (caught by the Workers tests).

**Packages:** none. **Migrations:** none. **Workflow files:** none. **API changes:** none.
**Decisions:** D-138 (Proposed).
**Not done:** the public doors `/t/*` and `/unsubscribe/*`, roles, MCP tools (not built yet).
**Mridu must do:** answer the open questions in D-138.

---

## Session 137: A preview of a template (branch `feat/template-preview`)

**Date:** 2026-12-31
**Scope:** Piece 4 of "Pick next five." (D-134 to D-138). Stacked on piece 3 (session 136).
**Done:**
- `packages/core`: `previewTemplateAs` fills a template with the values that the caller gives, through the same function as a send. It sends nothing, saves nothing and writes no log entry.
- `apps/api`: the route `POST /v1/templates/{id}/preview`, its dependency, its method guard, the contract entry and the answer.
- Docs: `docs/API.md`, D-137, the roadmap.
- Tests: core (database, 13), route with fakes (31), route in the Workers runtime (5). Every old route test got one throwing fake, and the two lists in the contract test got one row each.
- Break tests: 23 planted mistakes, 23 caught.

**Packages:** none. **Migrations:** none. **Workflow files:** none. **API changes:** one new route. Additive.
**Decisions:** D-137 (Proposed).
**Not done:** a preview from a real contact, an HTML view, a list of the names that a template uses.
**Mridu must do:** answer the open questions in D-137.

---

## Session 136: Open and click tracking (branch `feat/engagement-tracking`)

**Date:** 2026-12-31
**Scope:** Piece 3 of "Pick next five." (D-134 to D-138). Stacked on piece 2 (session 135).
**Done:**
- `packages/db`: migration 0040 adds the values `opened` and `clicked` to `email_event_type` and the column `email_events.likely_machine` (additive).
- `packages/email`: `tracking.ts` builds and reads the signed open and click links and adds tracking to HTML. Same host and secrets as the unsubscribe link.
- `packages/safeguards`: `machine-activity.ts` marks a request that looks like a program, and reads its two settings.
- `packages/core`: `recordEngagement` saves one event for a marketing email. The marketing delivery job can call a function that adds tracking, after the placeholders and before the footer. Stats and the events of one email leave opens and clicks out. Event search shows them with `likelyMachine`.
- `apps/api`: the routes `GET /t/o/<token>` and `GET /t/c/<token>` on their own door and settings. `GET /v1/events` has the new types, the field `likelyMachine` and the filter `likelyMachine`.
- `apps/pipeline`: `TRACKING_ENABLED` (off by default) turns tracking on in the marketing queue.
- Docs: `docs/API.md`, `docs/DEPLOYMENT.md`, `docs/GLOSSARY.md`, D-136, the roadmap, a comment in the `api` Worker config.
- Tests: links (unit, 67), the mark (unit, 44), recorder (database, 11), reads (database, 9), delivery job (5 more), routes with fakes (24), settings (3 and 13), event query (12), the routes in the Workers runtime (14), the marketing queue with tracking in the Workers runtime (5), a scan test (13). Nine old exact event shapes got one field (named in D-136).
- Break tests: 97 planted mistakes, 92 caught. The other 5 give the same result as the real code (see the PR).

**Packages:** none. **Migrations:** 0040, additive. **Workflow files:** none. **API changes:** two new values of `type`, one new field and one new filter on `GET /v1/events`. Two public link routes outside `/v1`. Additive.
**Decisions:** D-136 (Proposed).
**Not done:** a switch per account or broadcast, opens and clicks in stats, a "top links" view, tracking in plain text, a dashboard view.
**Mridu must do:** answer the open questions in D-136. Ask a lawyer about tracking before you set `TRACKING_ENABLED`. Make sure the tracking host also routes `/t/*` to the `api` Worker.

---

## Session 135: Soft-bounce rule (branch `feat/soft-bounce-suppression`)

**Date:** 2026-12-31
**Scope:** Piece 2 of "Pick next five." (D-134 to D-138). Stacked on piece 1 (session 134).
**Done:**
- `packages/db`: migration 0039 adds the value `soft_bounce` to `suppression_reason` (additive).
- `packages/core`: `soft-bounce-rule.ts` (the settings reader and the count), `recordEmailEvent` runs the rule after a soft bounce is saved, `suppressAddress` knows the new reason and its scope `marketing`.
- `apps/pipeline`: the SES news job reads `SOFT_BOUNCE_LIMIT` and `SOFT_BOUNCE_WINDOW_DAYS`. A bad value turns the rule off for the batch and is counted in the log.
- `apps/api`: `soft_bounce` is a reason in `GET /v1/suppressions` and in the contract.
- Docs: `docs/API.md`, `docs/DEPLOYMENT.md`, `docs/GLOSSARY.md`, D-135, the roadmap.
- Tests: reader (unit, 27), rule (database, 16), pipeline in the Workers runtime (10), a scan test (8), and two exact reason lists got one row.

**Packages:** none. **Migrations:** 0039, additive. **Workflow files:** none. **API changes:** one new value of `reason`. Additive.
**Decisions:** D-135 (Proposed).
**Not done:** blocking all mail, freeing an address, a dashboard view.
**Mridu must do:** answer the open questions in D-135. Set the two settings when you want the rule on.

---

## Session 134: A reply-to and tags on emails (branch `feat/email-options`)

**Date:** 2026-12-31
**Scope:** Piece 1 of "Pick next five." (D-134 to D-138). It comes from `main`, and the next four are stacked on it.
**Done:**
- `packages/db`: migration 0038 adds `messages.reply_to` and `messages.tags` (additive), with two checks.
- `packages/email`: the MIME builder writes a `Reply-To` header and refuses a bad address.
- `packages/core`: `email-options.ts` checks the reply-to and the tags once for every door. `sendTransactional` saves them. `deliverMessage` sends the header. The email views and the list filter `tag` use them. New error codes `invalid_reply_to` and `invalid_tags`.
- `apps/api`: `replyTo` and `tags` on `POST /v1/emails` and the batch, `tag` on `GET /v1/emails`, the contract and the answers.
- Docs: `docs/API.md`, `docs/GLOSSARY.md`, D-134, the roadmap.
- Tests: option checks (unit), MIME, send, delivery, list and view (database), route tests.
- Old tests changed on purpose: fixtures and exact-shape tests that list the fields of an email (named in D-134).

**Packages:** none. **Migrations:** 0038, additive. **Workflow files:** none. **API changes:** two new body fields, one new query field, two new fields in the answer, two new error codes. All additive.
**Decisions:** D-134 (Proposed).
**Not done:** a default reply-to on a sender, a reply-to on a broadcast, attachments, CC and BCC. A change of plan: I dropped the Idempotency-Key idea for this round, because the send and broadcast routes already have one, and the rest need a design talk first.
**Mridu must do:** answer the open questions in D-134.

---

## Session 133: Merging two contacts (branch `feat/contact-merge`)

**Date:** 2026-12-31
**Scope:** Piece 5 of "Pick next five." (D-129 to D-133). Stacked on piece 4 (session 132).
**Done:**
- `packages/core`: `mergeContactsAs` in `contact-changes.ts`, with the approval kind `merge_data` for one pair. New error code `invalid_merge`.
- `apps/api`: `POST /v1/contacts/{id}/merge`, the contract entry, and the answers.
- Docs: `docs/API.md`, `docs/GLOSSARY.md`, D-133, the roadmap.
- Tests: core database tests (24), route tests (10), a scan test for the approval (10), and the contract test.
- One exact list changed on purpose: the routes that change contacts in `tests/approval/contact-changes.test.ts`.

**Packages:** none. **Migrations:** none. **Workflow files:** none. **API changes:** one new route, additive.
**Decisions:** D-133 (Proposed).
**Not done:** merging a contact that has emails or an opt-in, merging many pairs, an MCP tool.
**Mridu must do:** answer the open questions in D-133.

---

## Session 132: The marketing warm-up schedule (branch `feat/warmup-schedule`)

**Date:** 2026-12-31
**Scope:** Piece 4 of "Pick next five." (D-129 to D-133). Stacked on piece 3 (session 131).
**Done:**
- `packages/safeguards`: `marketingCapForDay`, the schedule in `trySendSlot`, and the checks of the config.
- `apps/pipeline`: `readMarketingWarmUp` (two new settings), and the limiter object reads the schedule for a marketing send only.
- Docs: `docs/DEPLOYMENT.md` (two new settings), `docs/GLOSSARY.md`, D-132, the roadmap.
- Tests: pure rules (19), settings (28), the real limiter object (10), a scan test (8).

**Packages:** none. **Migrations:** none. **Workflow files:** none. **API changes:** none.
**Decisions:** D-132 (Proposed).
**Not done:** a route or screen for today's cap, a schedule per customer domain, an automatic step back.
**Mridu must do:** answer the open questions in D-132. Pick the numbers, and set `MARKETING_WARMUP_START` and `MARKETING_WARMUP_DAILY_CAPS` in the `pipeline` Worker before the first marketing send.

---

## Session 131: The marketing ceiling (branch `feat/marketing-ceiling`)

**Date:** 2026-12-31
**Scope:** Piece 3 of "Pick next five." (D-129 to D-133). Stacked on piece 2 (session 130).
**Done:**
- `packages/core`: `marketing-ceiling.ts` (the reader of the setting, the month start and the count), the filter in `saveMessages` for the send now and the scheduled send, and `skippedByCeiling` in both results.
- `apps/api`: the setting is read in the send route (scope first, before the approval); the send answer has `skippedByCeiling`. `apps/pipeline`: the scheduled send job reads the same setting.
- Docs: `docs/API.md`, `docs/DEPLOYMENT.md` (new setting), `docs/GLOSSARY.md`, D-131, the roadmap.
- Tests: unit (15), core database (18), a Workers test for the send route (5), a Workers test for the timed job (6), a scan test (9).

**Packages:** none. **Migrations:** none. **Workflow files:** none. **API changes:** additive (one answer field).
**Decisions:** D-131 (Proposed).
**Not done:** the ceiling is not shown to the person who approves, no override, the first-broadcast review and the free-plan card rule.
**Mridu must do:** answer the open questions in D-131. Set `MARKETING_CEILING_PER_MONTH` (the plan is `30`) in both the `api` and the `pipeline` Worker when you want the ceiling on.

---

## Session 130: Pull back a send time (branch `feat/schedule-pullback`)

**Date:** 2026-12-31
**Scope:** Piece 2 of "Pick next five." (D-129 to D-133). Stacked on piece 1 (session 129).
**Done:**
- `packages/core`: `pullBackSendTimeAs` and the list filter `schedule` in `broadcasts.ts`.
- `apps/api`: `DELETE /v1/broadcasts/{id}/schedule`, the query field `schedule`, the contract table (83 routes).
- Docs: `docs/API.md`, D-130, the roadmap.
- Tests: core database tests (13), route tests (16), a Workers test (4), a scan test (13), and the two exact route lists updated on purpose.

**Packages:** none. **Migrations:** none. **Workflow files:** none. **API changes:** additive (one route, one query field).
**Decisions:** D-130 (Proposed).
**Not done:** a status `scheduled`, a filter on the time itself, the first-broadcast review and the free-plan card rule.
**Mridu must do:** answer the open questions in D-130.

---

## Session 129: Delete a template and a segment (branch `feat/template-segment-delete`)

**Date:** 2026-12-30
**Scope:** Piece 1 of "Pick next five." (D-129 to D-133). Mridu said yes to changing the two old "no delete yet" tests.
**Done:**
- `packages/core`: `delete-template-segment.ts` (`deleteTemplateAs`, `deleteSegmentAs`), the error code `segment_in_use`.
- `apps/api`: `DELETE /v1/templates/{id}` and `DELETE /v1/segments/{id}`, the contract table and text (82 routes).
- Docs: `docs/API.md`, D-129, the roadmap.
- Tests: core database tests (21), route tests (13), a Workers test (5), a scan test, and the two old scan tests replaced on purpose.

**Packages:** none. **Migrations:** none. **Workflow files:** none. **API changes:** additive (two routes, one error code).
**Decisions:** D-129 (Proposed).
**Not done:** a delete of a broadcast (kept as a record), the first-broadcast review and the free-plan card rule.
**Mridu must do:** answer the open questions in D-129.

---

## Session 128: Account and limits (branch `feat/account-limits`)

**Date:** 2026-12-30
**Scope:** Piece 5 of "Pick next five. but make bigger commits." It is stacked on piece 4 (session 127).
**Done:**
- Migration `0037` (additive): `words_deleted_at` on `broadcasts`.
- `packages/core`: `account.ts` (`getAccountAs`, `getLimitsAs`, `getSendingAs`), the scope `account:read`, `countChangesToday` (one count that the daily limit and the limits read share), `readStreamStatuses` (shared with `getStreamsAs`), `deleteOldBroadcastWords`, the field `wordsDeleted` on every broadcast answer, and `broadcast_words_deleted` for a copy or a preview of a wiped broadcast.
- `apps/api`: `GET /v1/account`, `GET /v1/account/limits`, `GET /v1/account/sending`, the error code, and the contract table, answers and text (80 routes).
- `apps/pipeline`: the words cleanup job in the timer (after the scheduled send), off until `MARKETING_WORDS_RETENTION_DAYS` is set, with a settings reader. The timer now runs its last jobs from one list, `LATER_JOBS`.
- Docs: `docs/API.md`, D-128, the glossary, the roadmap, `docs/DEPLOYMENT.md`.
- Tests: core database tests for the reads and for the cleanup, route tests, settings tests, two Workers tests (the API door and the timer job), and two scan tests that read the source.

**Packages:** none. **Migrations:** `0037` (additive). **Workflow files:** none. **API changes:** additive (three routes, one scope, one field on every broadcast answer, one error code).
**Decisions:** D-128 (Proposed).
**Not done:** plan numbers (billing), a delete of a broadcast, the first-broadcast review and the free-plan card rule.
**Mridu must do:** answer the open questions in D-128. To turn the cleanup on, set `MARKETING_WORDS_RETENTION_DAYS` (suggest `90`, after a talk with a lawyer) and `BODY_CLEANUP_BATCH_SIZE` on the pipeline Worker.
**Status:** Complete

---

## Session 127: Scheduled broadcasts (branch `feat/scheduled-broadcasts`)

**Date:** 2026-12-30
**Scope:** Piece 4 of "Pick next five. but make bigger commits." It is stacked on piece 3 (session 126).
**Done:**
- Migration `0036` (additive): `scheduled_for` and `schedule_approval_id` on `broadcasts`, a check, and a partial index. The list of statuses is not changed.
- `packages/core`: `scheduledFor` on `createBroadcastDraftAs` and `updateBroadcastDraftAs` (a time with a zone, in the future, part of the revision, ends an arming when it changes), `zoned-time.ts` (shared with the segment rules, and now strict about days and hours), `scheduleBroadcastAs` (arms a draft with the approval of a person), `releaseDueBroadcasts` (the timed start, too-late rule, waits for a verified domain and an unpaused marketing stream), `saveMessages` (the one place that makes the emails, shared with the send), the time in the approval text, and `broadcast_scheduled` for a call that sends a timed draft now.
- `apps/api`: `POST /v1/broadcasts/{id}/schedule`, `scheduledFor` on create and change, `scheduledFor` and `scheduleApproved` on every broadcast answer, one error code, and the contract table, answers and text (77 routes).
- `apps/pipeline`: the scheduled send job in the timer, off until `SCHEDULED_SEND_MAX_LATE_HOURS` is set, with a settings reader.
- Docs: `docs/API.md`, D-127, the glossary, the roadmap, `docs/DEPLOYMENT.md`.
- Tests: core database tests (the time on a draft, arming, each refusal, the timed start, too late, waiting, many runs at once, other accounts), time unit tests, route tests, settings tests, two Workers tests (the API door and the timer job), and a scan test that reads the source.

**Packages:** none. **Migrations:** `0036` (additive). **Workflow files:** none. **API changes:** additive (one route, one field on create and change, two fields on every broadcast answer, one error code).
**Decisions:** D-127 (Proposed).
**Not done:** a status `scheduled`, a filter for armed drafts, a way to pull back an approval before the time, the first-broadcast review and the free-plan card rule.
**Mridu must do:** answer the open questions in D-127. To turn the job on, set `SCHEDULED_SEND_MAX_LATE_HOURS` (suggest `24`) and `SCHEDULED_SEND_BATCH_SIZE` (suggest `20`) on the pipeline Worker.
**Status:** Complete

---

## Session 126: Segments (branch `feat/segments`)

**Date:** 2026-12-30
**Scope:** Piece 3 of "Pick next five. but make bigger commits." It is stacked on piece 2 (session 125).
**Done:**
- Migration `0035` (additive): the `segments` table, and `segment_id` and `audience_rule` on `broadcasts`.
- `packages/core`: `segment-rule.ts` (the checks, the SQL, and the safe read of a saved rule), `segments.ts` (save, list, read, change and count), `load-segment.ts`; a segment on `createBroadcastDraftAs` and `updateBroadcastDraftAs` with a copy of the rule; the rule in the audience of the count and of the send; the copy in `duplicateBroadcastAs`; a `segmentId` filter on `listContactsAs`.
- `apps/api`: five `/v1/segments` routes, `segmentId` on the broadcast routes and on `GET /v1/contacts`, two scopes, two error codes, and the contract table, answers and text (76 routes).
- Docs: `docs/API.md`, D-126, the glossary.
- Tests: rule unit tests, core database tests (save, read, change, count, each kind of condition, other accounts, limit, idempotency), draft and send tests (the rule is copied, a later change does not widen it, a damaged rule fails, suppressed people are never reached), route tests, a Workers test, and a scan test that reads the source.

**Packages:** none. **Migrations:** `0035` (additive). **Workflow files:** none. **API changes:** additive (five routes, one field on broadcasts and one query, two scopes, two error codes).
**Decisions:** D-126 (Proposed).
**Not done:** a segment delete, OR, scheduled broadcasts (D-127).
**Mridu must do:** answer the open questions in D-126. Nothing else.
**Status:** Complete

---

## Session 125: Templates and placeholders (branch `feat/templates`)

**Date:** 2026-12-30
**Scope:** Piece 2 of "Pick next five. but make bigger commits." It is stacked on piece 1 (session 124).
**Done:**
- Migration `0034` (additive): the `templates` table.
- `packages/email`: the placeholder engine (`{{name}}` and `{{name|fallback}}`, with escaping for HTML and for a subject line).
- `packages/core`: `templates.ts` (save, list, read, change, and fill a template for one send), `load-template.ts`, `placeholders.ts`, `personalize.ts`; a template on `sendTransactionalAs` and on `createBroadcastDraftAs`; the fallback rule on drafts; filling the words per contact in `deliver-marketing.ts`; the fallbacks in the preview.
- `apps/api`: four `/v1/templates` routes, `templateId` and `values` on `POST /v1/emails`, `templateId` on `POST /v1/broadcasts`, two scopes, three error codes, and the contract table, answers and text (71 routes).
- Docs: `docs/API.md`, D-125.
- Tests: engine unit tests, core database tests (save, read, change, other accounts, limit, send, draft, preview), delivery tests (each contact gets only their own details, escaping, no header injection), route tests, a Workers test, and a scan test that reads the source.

**Packages:** none. **Migrations:** `0034` (additive). **Workflow files:** none. **API changes:** additive (four routes, three fields, two scopes, three error codes).
**Decisions:** D-125 (Proposed).
**Not done:** a template delete, a visual editor, segments (D-126).
**Mridu must do:** answer the open questions in D-125. Nothing else.
**Status:** Complete

---

## Session 124: First name, last name and custom fields on a contact (branch `feat/contact-details`)

**Date:** 2026-12-30
**Scope:** Piece 1 of "Pick next five. but make bigger commits." One bigger pull request for one feature.
**Done:**
- Migration `0033` (additive): `first_name`, `last_name` and `attributes` on `contacts`, and two checks.
- `packages/core`: `contact-details.ts` (the checks and the merge), `contact-update.ts` (`changeContactDetailsAs` and the shared write), details in `upsertContactAs` and `importContactsAs` (and in the approval fingerprint), and the three fields on the contact reads.
- `apps/api`: `PATCH /v1/contacts/{id}`, the three fields on `POST /v1/contacts` and on every import row, two new error codes, and the contract table, answers and text (67 routes).
- Docs: `docs/API.md`, D-124.
- Tests: unit tests for the checks, database tests for create, change, import, read, other accounts and the daily limit, route tests, a Workers test, and a scan test that reads the source.

**Packages:** none. **Migrations:** `0033` (additive). **Workflow files:** none. **API changes:** additive (one route, three fields, two error codes).
**Decisions:** D-124 (Proposed).
**Not done:** filtering by a detail (D-126), using a name in an email (D-125).
**Mridu must do:** answer the four open questions in D-124. Nothing else.
**Status:** Complete

---

## Session 123: A facts file about the API (branch `feat/api-contract`)

**Date:** 2026-12-30
**Scope:** "Make the API facts file", for the docs repo `altsend-docs`. It was written before sessions 118 to 122 were merged. The branch was then brought up to date with them.
**Done:**
- `apps/api/src/contract/`: a table of the 66 `/v1` routes (64 when it was first written), the answer shapes, the customer text, and the builder.
- `contract/`: six built files. `pnpm contract:build`, `contract:check` and `contract:copy`.
- `apps/api/src/app.ts`: the request rules are now exported. No route changed.
- `packages/core`: two numbers and the auto-pause numbers are now exported. No behavior changed.
- Tests: `apps/api/src/contract-app.test.ts` and `tests/contract/bundle.test.ts`.
- After sessions 118 to 122 were merged: the branch was brought up to date with `main`, the table got `POST /v1/emails/batch` and `PATCH /v1/keys/{id}`, and the answer shapes got `broadcastId`, `expiresAt`, the preview `footer`, and the stats `days` and `byStream`. The number of this session and of D-123 were changed from 120, because 120 was taken.
- Docs: D-120, one line in `docs/API.md`, the repo map in `CLAUDE.md`.

**Checked:** `pnpm typecheck` 15 of 15 tasks. `pnpm lint` clean. `pnpm test` 3089 of 3089. `pnpm test:workers` 723 of 723. `pnpm test:db` 1664 of 1664. `wrangler deploy --dry-run` builds. I broke the table on purpose in seven ways (scope, second scope, error code, answer field, status, daily limit, path) and the tests caught each one.
**Packages:** none. **Migrations:** none. **Workflow files:** none. **API changes:** none.
**Decisions:** D-123 (Proposed).
**Not done:** the job that sends the files to the docs repo after a deploy. The `planned` status for a route that must not be shown yet.
**Mridu must do:** nothing more. The routes of sessions 118 to 122 are in the table.
**Status:** Complete

---

## Session 122: A background check of pending sending domains (branch `feat/domain-check`)

**Date:** 2026-12-30
**Scope:** The fifth of five pieces that Mridu asked for with "Pick next five" after PR 119 was merged. It starts from the branch of piece 4 (`feat/stats-over-time`). Merge them in order, each with a merge commit.
**Done:**
- `packages/core/src/recheck-domains.ts`: `recheckPendingDomains`. Asks SES (with `get` only) about pending domains and saves the answer.
- `packages/email`: `identityState`, the one rule for `verified`, `pending` or `failed`. `apps/api/src/domain-identity.ts` uses it.
- `apps/pipeline`: the job `runDomainCheckJob` as the fifth job of the timer, and the settings `DOMAIN_CHECK_MAX_AGE_HOURS` and `DOMAIN_CHECK_BATCH_SIZE`. It is off until they are set.
- Tests: core database tests (16), settings tests (20), Workers tests (8), a source scan (9).
- Docs: D-122, `docs/DEPLOYMENT.md`, `docs/GLOSSARY.md`, `docs/ROADMAP.md`.

**Test strength:** 48 deliberate bugs were put into the new code, one at a time. All 48 were caught (42 by the plain tests, 6 only by the Workers tests).

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none.
**Existing tests changed on purpose:** none.
**Decisions:** D-122 (Proposed). Three open questions.
**Mridu must do:** nothing for deploy. To turn the check on, set `DOMAIN_CHECK_MAX_AGE_HOURS` (I suggest `168`) and `DOMAIN_CHECK_BATCH_SIZE` (I suggest `50`) on `altsend-pipeline`. The SES settings that the queue already needs must be there too.

---

## Session 121: Stats by day and by stream (branch `feat/stats-over-time`)

**Date:** 2026-12-30
**Scope:** The fourth of five pieces that Mridu asked for with "Pick next five" after PR 119 was merged. It starts from the branch of piece 3 (`feat/unsubscribe-footer`). Merge them in order, each with a merge commit.
**Done:**
- `packages/core/src/read-stats.ts`: `interval: "day"` and `groupBy: "stream"`. One shared filter function for emails.
- `apps/api`: the two query options on `GET /v1/stats`.
- `packages/db`: exports the `SQL` type.
- Tests: core database tests (18), route tests (8), a Workers test (4), a source scan (8).
- Docs: `docs/API.md` and D-121.

**Test strength:** 38 deliberate bugs were put into the new code, one at a time. All 38 were caught (35 by the plain tests, 3 only by the Workers tests).

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none.
**Existing tests changed on purpose:** none.
**Decisions:** D-121 (Proposed). Three open questions.
**Mridu must do:** nothing for deploy.

---

## Session 120: A visible unsubscribe link in every marketing email (branch `feat/unsubscribe-footer`)

**Date:** 2026-12-30
**Scope:** The third of five pieces that Mridu asked for with "Pick next five" after PR 119 was merged. It starts from the branch of piece 2 (`feat/batch-send`). Merge them in order, each with a merge commit.
**Done:**
- `packages/email/src/footer.ts`: the footer (text and HTML), and `mime.ts` adds it whenever it adds the `List-Unsubscribe` headers.
- `packages/core/src/broadcast-tools.ts`: the preview has a `footer` field, with a placeholder for the link.
- Tests: footer unit tests (17), a database test for the HTML part, a preview test, a source scan (7).
- Docs: `docs/API.md` and D-120.

**Test strength:** 34 deliberate bugs were put into the new code, one at a time. All 34 were caught (all by the plain tests).

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none.
**Existing tests changed on purpose:** the exact words of a sent marketing email (`deliver-marketing.db.test.ts`, `marketing-queue.workers.test.ts`) and the exact shape of a preview (three tests). `tests/safeguards/marketing-delivery.test.ts` was not changed. See D-120.
**Decisions:** D-120 (Proposed). Three open questions.
**Mridu must do:** nothing for deploy.

---

## Session 119: Batch send and a broadcast link on emails (branch `feat/batch-send`)

**Date:** 2026-12-30
**Scope:** The second of five pieces that Mridu asked for with "Pick next five" after PR 119 was merged. It starts from the branch of piece 1 (`feat/key-settings`). Merge them in order, each with a merge commit.
**Done:**
- `apps/api/src/app.ts`: `POST /v1/emails/batch` (up to 100 emails, one answer for each, one `Idempotency-Key` for the batch).
- `packages/core`: `broadcastId` in the email read and in the email list.
- Tests: route tests (19), a Workers test (8), a source scan (10), database tests for the broadcast link (6).
- Docs: `docs/API.md` and D-119.

**Test strength:** 44 deliberate bugs were put into the new code, one at a time. All 44 were caught (all by the plain tests).

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none.
**Existing tests changed on purpose:** the exact shape of an email read or list, in `get-message.db.test.ts` (two tests), `list-messages.db.test.ts`, `get-email-app.test.ts` and `list-emails-app.test.ts`, and the fixtures of five list route tests. See D-119.
**Decisions:** D-119 (Proposed). Three open questions.
**Mridu must do:** nothing for deploy.

---

## Session 118: Key settings (branch `feat/key-settings`)

**Date:** 2026-12-30
**Scope:** The first of five pieces that Mridu asked for with "Pick next five" after PR 119 was merged. It starts from `main`. Merge them in order, each with a merge commit.
**Done:**
- `packages/core/src/key-control.ts`: `changeKeyAs` (rename a key, or set an earlier stop time) and the stop time in `createKeyAs`. A caller that stops can make only keys that stop no later. A swap by such a caller gives the new key the same time.
- `packages/core/src/api-keys.ts`: the caller carries `expiresAt`. A new key can be saved with one. The answer of a new key has it.
- `packages/core/src/list-keys.ts`: `expiresAt` in the key reads.
- `apps/api`: `PATCH /v1/keys/{id}`, and `expiresAt` on `POST /v1/keys`.
- Tests: core database tests (25), route tests (19), a Workers test (8), a source scan (14).
- Docs: `docs/API.md` and D-118. D-117 has a note that its third question is done.

**Test strength:** 56 deliberate bugs were put into the new code, one at a time. All 56 were caught.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none (the column came with D-117).
**Existing tests changed on purpose:** the exact shape of a key read (six tests and the route fixtures), the exact list of key routes in `tests/approval/key-control.test.ts`, and two route tests that listed PATCH on `/v1/keys/{id}` as a method with no route. See D-118.
**Decisions:** D-118 (Proposed). Three open questions.
**Mridu must do:** nothing for deploy.

## Session 117: Rotate an API key (branch `feat/key-rotation`)

**Date:** 2026-12-29
**Scope:** The fifth of five pieces that Mridu asked for with "Pick next five". It starts from the branch of PR 118. Merge them in order, each with a merge commit.
**Done:**
- `packages/db`: the column `api_keys.expires_at`. Migration `0032` only adds it.
- `packages/core/src/api-keys.ts`: a key that has expired is refused with `key_expired`.
- `packages/core/src/key-control.ts`: `rotateKeyAs`. It makes the new key with `createKeyAs`, so no new key is stronger than the caller, then stops the old key at once or at a given time.
- `apps/api`: `POST /v1/keys/{id}/rotate` and the error codes `key_expired`, `key_not_active` and `invalid_key_expiry`.
- Tests: core database tests (14), route tests (15), a Workers test (4), a source scan (9).
- Docs: `docs/API.md` and D-117.

**Test strength:** 39 deliberate bugs were put into the new code, one at a time. 38 were caught at once. One survived: the check that the old key was not revoked between the read and the update. It only matters in a race, and the answer is the same, so I left it. It is named in D-117.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** one, additive (`0032_closed_mattie_franklin.sql`, one `ADD COLUMN` line). I read the SQL.
**Existing tests changed on purpose (one file):** `tests/approval/key-control.test.ts` (the exact key route list). See D-117.
**Decisions:** D-117 (Proposed). Three open questions.
**Mridu must do:** nothing for deploy.

## Session 116: Broadcast tools (branch `feat/broadcast-tools`)

**Date:** 2026-12-29
**Scope:** The fourth of five pieces that Mridu asked for with "Pick next five". It starts from the branch of PR 117. Merge them in order, each with a merge commit.
**Done:**
- `packages/core/src/broadcast-tools.ts`: `duplicateBroadcastAs` (copy into a new draft, with an Idempotency-Key) and `previewBroadcastAs` (read only).
- `packages/core/src/lists.ts`: `listContactListsAs`, the lists of one contact.
- `packages/core/src/broadcasts.ts`: the `senderId` and `listId` filters on the broadcast list.
- `apps/api`: `POST /v1/broadcasts/{id}/duplicate`, `GET /v1/broadcasts/{id}/preview`, `GET /v1/contacts/{id}/lists`, and the two new query fields.
- Tests: core database tests (23), route tests (17), a Workers test (5), a source scan (13).
- Docs: `docs/API.md` and D-116.

**Test strength:** 58 deliberate bugs were put into the new code, one at a time. 52 were caught at once. Six survived. Four needed a new test (an ID that cannot be ours must not reach the database, twice; the preview message must hold none of the words; a full last page must give no cursor), and I added them. Two are equal in effect and stay: the early return for a known Idempotency-Key (the unique-key handler gives the same answer), and the account part of one join (the link table is already limited to the account, and the database forces the same account).

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none.
**Existing tests changed on purpose (two files):** `tests/approval/broadcast-draft.test.ts` and `tests/safeguards/broadcast-filter.test.ts` (each has an exact route list). See D-116.
**Decisions:** D-116 (Proposed). Three open questions.
**Mridu must do:** nothing for deploy.

## Session 115: Cancel a broadcast (branch `feat/broadcast-cancel`)

**Date:** 2026-12-29
**Scope:** The third of five pieces that Mridu asked for with "Pick next five". It starts from the branch of PR 116. Merge them in order, each with a merge commit.
**Done:**
- `packages/db`: the broadcast status `cancelled`. Migration `0031` only adds the value.
- `packages/core/src/broadcast-cancel.ts`: `cancelBroadcastAs`. The waiting emails fail with `broadcast_cancelled`, the broadcast becomes `cancelled`, one log entry.
- `packages/core/src/deliver-marketing.ts`: an email of a cancelled broadcast fails before anything is built or claimed.
- `apps/api`: `POST /v1/broadcasts/{id}/cancel`, the new error code `broadcast_not_sending`, and the list filter takes `cancelled`.
- Tests: core database tests (16), route tests (10), a Workers test (4), a source scan (10). Two of the core tests run a cancel at the same moment as a delivery and as the end of the broadcast.
- Docs: `docs/API.md` and D-115.

**Test strength:** 32 deliberate bugs were put into the new code, one at a time. 30 were caught at once. Two survived (one is nearly equal in effect), so I added tests for both. All 32 are caught now.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** one, additive (`0031_reflective_squadron_sinister.sql`, one `ADD VALUE` line). I read the SQL.
**Existing tests changed on purpose (two files):** `tests/approval/broadcast-draft.test.ts` and `tests/safeguards/broadcast-filter.test.ts` (each has an exact route list). See D-115.
**Decisions:** D-115 (Proposed). Three open questions.
**Mridu must do:** nothing for deploy.

## Session 114: Approval expiry and withdrawal (branch `feat/approval-expiry`)

**Date:** 2026-12-29
**Scope:** The second of five pieces that Mridu asked for with "Pick next five". It starts from the branch of PR 115. Merge them in order, each with a merge commit.
**Done:**
- `packages/db`: two new approval statuses, `expired` and `withdrawn`. Migration `0030` only adds the two values.
- `packages/core/src/approvals.ts`: `withdrawApprovalAs` and `expireApprovals`. The status list of `openApproval` is narrowed to the two open ones. `decideApprovalAs` says why a request that ended cannot be decided.
- `apps/api`: `POST /v1/approvals/{id}/withdraw`, and the `status` filter takes the new values.
- `apps/pipeline`: the setting `APPROVAL_TTL_HOURS` and the expiry job as the fourth job of the timer. It is off until the setting is set.
- Tests: core database tests (25), route tests (12), setting tests (15), two Workers tests (5 and 4), a source scan (10).
- Docs: `docs/API.md`, `docs/DEPLOYMENT.md`, `docs/GLOSSARY.md` and D-114.

**A bug found by my own tests:** the first version of the expiry query put a date straight into raw SQL, and it failed. It now uses the query builder and a time text.
**Test strength:** 45 deliberate bugs were put into the new code, one at a time. 40 were caught at once. Five survived, so I added tests for each. All 45 are caught now.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** one, additive (`0030_equal_mauler.sql`, two `ADD VALUE` lines). I read the SQL.
**Existing tests changed on purpose (three files):** `tests/approval/approval-gate.test.ts`, `tests/approval/contact-changes.test.ts` and `tests/safeguards/body-cleanup.test.ts`. See D-114.
**Decisions:** D-114 (Proposed). Four open questions.
**Mridu must do:** nothing for deploy. To turn the expiry on, set `APPROVAL_TTL_HOURS` on `altsend-pipeline` (I recommend `168`).

## Session 113: Sender control (branch `feat/sender-control`)

**Date:** 2026-12-29
**Scope:** The first of five pieces that Mridu asked for with "Pick next five" (the second round of that name). It starts from `main` after PR 114. Merge them in order, each with a merge commit.
**Done:**
- `packages/core/src/sender-control.ts`: `createSenderAs`, `renameSenderAs` and `deleteSenderAs`. Removing goes through the approval gate. A rename is refused under an open send request.
- `packages/core/src/open-send-approval.ts`: the look-up for that rule.
- `apps/api`: `POST /v1/senders`, `PATCH /v1/senders/{id}` and `DELETE /v1/senders/{id}`, with the new error code `sender_in_use`.
- Tests: core database tests (41), route tests (41), a Workers test (7), a source scan (9).
- Docs: `docs/API.md` and D-113.

**Test strength:** 55 deliberate bugs were put into the new code, one at a time. All 55 were caught.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none.
**Existing tests changed on purpose (five files):** `apps/api/src/list-senders-app.test.ts`, `apps/api/src/list-senders.workers.test.ts`, `apps/api/src/get-sender-app.test.ts`, `apps/api/src/get-sender.workers.test.ts` and `tests/approval/contact-changes.test.ts`. See D-113.
**Decisions:** D-113 (Proposed). Three open questions.
**Not done:** a change of the address of a sender, a default sender.
**Mridu must do:** nothing for deploy.

## Session 112: Contact list filters (branch `feat/contact-filters`)

**Date:** 2026-12-29
**Scope:** The fifth of five pieces that Mridu asked for with "Pick next five". It starts from `feat/bulk-block` (PR 113). Merge them in order, each with a merge commit.
**Done:**
- `packages/core/src/read-contacts.ts`: `listId` and `blocked` filters in `listContactsAs`.
- `apps/api`: the `listId` and `blocked` queries on `GET /v1/contacts`.
- Tests: core database tests (12), route tests (21), a Workers test (5), a source scan (6).
- Docs: `docs/API.md` and D-112.

**Test strength:** 22 deliberate bugs were put into the new code, one at a time. All 22 were caught.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none.
**Existing test changed on purpose (one):** `tests/approval/lists.test.ts`. The list of files that may read list members now has `read-contacts.ts`. The test still refuses any other file.
**Decisions:** D-112 (Proposed). Three open questions.
**Not done:** a list filter on emails, a filter by block reason, the lists of a contact in its answer.
**Mridu must do:** nothing for deploy.

## Session 111: Bulk address control (branch `feat/bulk-block`)

**Date:** 2026-12-29
**Scope:** The fourth of five pieces that Mridu asked for with "Pick next five". It starts from `feat/broadcast-emails` (PR 112). Merge them in order, each with a merge commit.
**Done:**
- `packages/core/src/address-bulk.ts`: `blockAddressesAs` and `unsubscribeContactsAs`, 1 to 500 each, all input checked first, each address through `suppressAddress`.
- `apps/api`: `POST /v1/suppressions/import` and `POST /v1/contacts/unsubscribe`.
- Tests: core database tests (27), route tests (24), a Workers test (5), a source scan (7).
- Docs: `docs/API.md` and D-111.

**Test strength:** 33 deliberate bugs were put into the new code, one at a time. All 33 were caught.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none.
**Existing tests changed on purpose (two):** `tests/approval/contact-changes.test.ts` and `tests/safeguards/address-control.test.ts`. Each is a list of routes. Each now has the new route. Both still refuse any other route.
**Decisions:** D-111 (Proposed). Three open questions.
**Not done:** removing a block, a bulk block by contact ID, an import from a file.
**Mridu must do:** nothing for deploy.

## Session 110: Broadcast filter (branch `feat/broadcast-emails`)

**Date:** 2026-12-29
**Scope:** The third of five pieces that Mridu asked for with "Pick next five". It starts from `feat/body-retention` (PR 111). Merge them in order, each with a merge commit.
**Done:**
- `packages/core`: a `broadcastId` filter in `listMessagesAs`, `searchEventsAs` and `getStatsAs`.
- `apps/api`: the `broadcastId` query on `GET /v1/emails`, `GET /v1/events` and `GET /v1/stats`.
- Tests: core database tests (12), route tests (27), a Workers test (5), a source scan (5).
- Docs: `docs/API.md` and D-110.

**Test strength:** 18 deliberate bugs were put into the new code, one at a time. All 18 were caught. One of them (the account check inside the sub-query of the event search) cannot change an answer, because the outer query is already in the account. A source test catches it.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none.
**Existing tests changed on purpose:** none.
**Decisions:** D-110 (Proposed). Three open questions.
**Not done:** the broadcast ID in an email's answer, a filter on a list.
**Mridu must do:** nothing for deploy.

## Session 109: Body cleanup (branch `feat/body-retention`)

**Date:** 2026-12-29
**Scope:** The second of five pieces that Mridu asked for with "Pick next five". It starts from `feat/manual-suppression` (PR 110). Merge them in order, each with a merge commit.
**Done:**
- `packages/db`: `messages.body_deleted_at` and an index for the cleanup. Migration `0029` (one new column, one new index; the SQL was read).
- `packages/core`: `deleteOldBodies`, and `BodyEraser` with `createR2BodyEraser` (kept apart from the body store).
- `apps/pipeline`: the settings `BODY_RETENTION_DAYS` and `BODY_CLEANUP_BATCH_SIZE`, and the cleanup job as the third job of the timer. It is off until the days are set.
- Tests: core database tests (17), eraser tests (6), settings tests (22), a Workers test (6), a source scan (12).
- Docs: `docs/DEPLOYMENT.md`, `.dev.vars.example`, D-109.

**Test strength:** 35 deliberate bugs were put into the new code, one at a time. All 35 were caught.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** `0029`, additive.
**Existing tests changed on purpose:** none.
**Decisions:** D-109 (Proposed). Three open questions.
**Not done:** marketing bodies, a field that tells a customer that a body is gone.
**Mridu must do:** nothing for deploy. To turn the cleanup on, set `BODY_RETENTION_DAYS` and `BODY_CLEANUP_BATCH_SIZE` on `altsend-pipeline`. Decide the days first.

## Session 108: Address control (branch `feat/manual-suppression`)

**Date:** 2026-12-29
**Scope:** The first of five pieces that Mridu asked for with "Pick next five". It starts from `main` (PRs 105 to 109 are merged). Merge the five in order, each with a merge commit.
**Done:**
- `packages/core/src/address-control.ts`: `blockAddressAs` and `unsubscribeContactAs`. Both go through `suppressAddress`.
- `apps/api`: `POST /v1/suppressions` and `POST /v1/contacts/{id}/unsubscribe`. The method answer of `/v1/suppressions` now says `GET, POST`.
- Tests: core database tests (26), route tests (19), a Workers test (5), a source scan (9).
- Docs: `docs/API.md` and D-108.

**Test strength:** 50 deliberate bugs were put into the new code, one at a time. All 50 were caught.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none.
**Existing tests changed on purpose:** `tests/approval/contact-changes.test.ts` (the exact list of contact routes that change data now has the unsubscribe route), `apps/api/src/list-suppressions-app.test.ts` and `apps/api/src/list-suppressions.workers.test.ts` (`POST /v1/suppressions` was a `405` and is a real route now, so they expect `Allow: GET, POST` and use `PUT`, `DELETE` and `PATCH` for the `405`).
**Decisions:** D-108 (Proposed). Three open questions.
**Not done:** removing a block (by the rule, nothing re-adds an address), a block of many addresses.
**Mridu must do:** nothing for deploy.

## Session 107: Broadcast results (branch `feat/broadcast-results`)

**Date:** 2026-12-29
**Scope:** The fifth of five pieces that Mridu asked for with "Pick next five". It starts from `feat/marketing-delivery` (PR 108). Merge them in order, each with a merge commit.
**Done:**
- `packages/db`: the broadcast status `sent`. Migration `0028` (one additive statement; the SQL was read).
- `packages/core/src/broadcast-results.ts`: `finishBroadcastOfMessage` and `finishBroadcastsOfMessages` (a broadcast turns `sent` when no email is queued), and `getBroadcastResultsAs` (counts and failure codes, read only).
- `packages/core`: the marketing delivery job and the marketing stuck-claim sweep finish the broadcast.
- `apps/api`: `GET /v1/broadcasts/:id/results` and the list filter `status=sent`.
- Tests: core database tests (25), route tests (10), a Workers test (4), a source scan (7), and a new check for each of the four list statuses.
- Docs: `docs/API.md`, D-107, the glossary and the roadmap.

**Test strength:** 39 deliberate bugs were put into the new code, one at a time. All 39 were caught. A few were caught by the source scans only (for example the account checks inside the finishing statement, which the database keys already protect).

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** `0028`, additive.
**Existing tests changed on purpose:** `tests/approval/broadcast-draft.test.ts` (the exact list of broadcast routes now has the results route) and `apps/api/src/broadcasts-app.test.ts` (`status=sent` is no longer an example of a bad status).
**Decisions:** D-107 (Proposed). Three open questions.
**Not done:** the first-broadcast review and the free-plan card rule (both still missing, and both are in CLAUDE.md, rule 4), opens and clicks, a timeout for a long `sending`, rates.
**Mridu must do:** nothing new for deploy. The migration runs with the database job.

## Session 106: Marketing delivery (branch `feat/marketing-delivery`)

**Date:** 2026-12-29
**Scope:** The fourth of five pieces that Mridu asked for with "Pick next five". It starts from `feat/broadcast-send` (PR 107, merged). Merge the five in order, each with a merge commit.
**Done:**
- `packages/core/src/deliver-message.ts`: the last steps moved into `claimAndSend`, shared by both streams. A SES block now pauses the stream of the email that met it. `failBeforeSend` is exported.
- `packages/core/src/deliver-marketing.ts`: `deliverMarketingMessage`. Words from the broadcast, a second check of suppression, opt-in, domain and sender, the unsubscribe link and headers, the marketing pause, the marketing slot.
- `packages/core/src/sweep-queued.ts`: an optional `stream` (default transactional) for both sweep functions.
- `apps/pipeline`: the marketing queue reader, `MARKETING_QUEUE` producer, `MARKETING_QUEUE_NAME`, a dead-letter queue, the new settings (`marketing-settings.ts`), and the sweep for both streams.
- Tests: core database tests (29 and 3), settings tests (14), a Workers test for the queue (19) and one for the sweep (5), `tests/safeguards/marketing-delivery.test.ts` (13, source scan).
- Docs: D-106, `docs/DEPLOYMENT.md`, the glossary, the roadmap, `.dev.vars.example`.

**Test strength:** 57 deliberate bugs were put into the new code one at a time, and 3 more into the settings reader. 46 were caught at first. Seven of the other 11 were real gaps (the sender name, the date, the exact failure code of the builder, stamping a held job so the sweep does not add another, the exact unsubscribe link, the message when both streams fail, and the old secrets). A test was added for each, and all seven are caught now. The other 4 cannot change an answer: three joins that repeat an account check that the composite keys already make (D-105), and a check that the claim step does again with the same answer.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none.
**Existing tests changed on purpose:** none.
**Decisions:** D-106 (Proposed). Three open questions.
**Not done:** results and the `sent` status (D-107), review and card rules, a visible unsubscribe line and address, a Workflow for huge sends.
**Mridu must do:** make the queue `altsend-marketing-dlq`. Add `UNSUBSCRIBE_SECRET` (the same value as on `altsend-api`), `UNSUBSCRIBE_BASE_URL` (the tracking host) and, if you rotated the secret, `UNSUBSCRIBE_PREVIOUS_SECRETS` to `altsend-pipeline`. Without them the marketing queue throws and its jobs wait.

## Session 105: Broadcast send (branch `feat/broadcast-send`)

**Date:** 2026-12-29
**Scope:** The third of five pieces that Mridu asked for with "Pick next five". It starts from `feat/usage-counts` (PR 106). Merge the five in order, each with a merge commit.
**Done:**
- `packages/core/src/broadcast-send.ts`: `sendBroadcastAs`. One transaction: lock the draft, check the draft, the domain and the marketing pause, use the approval, save one queued marketing email per person, set the status `sending`, write the activity log. Nobody left means a rollback, so the approval is free again.
- `packages/core/src/broadcasts.ts`: `audienceCondition`, one rule for the count and the send. A broadcast that is `sending` cannot be dropped.
- `packages/db`: status `sending`, `messages.broadcast_id`, a unique index on `(broadcast_id, contact_id)`, a unique key `(account_id, id)` on broadcasts. Migration `0027` (additive; the SQL was read, and the statements were put in the right order by hand).
- `apps/api`: `POST /v1/broadcasts/:id/send`, scope `broadcasts:send`, the queue binding `MARKETING_QUEUE`, batches of 100.
- Tests: core database tests (25), route tests (18), a Workers test (5), `tests/approval/broadcast-send.test.ts` (12).
- Docs: `docs/API.md`, `docs/DEPLOYMENT.md` (a fifth queue), D-105, the glossary and the roadmap.

**Test strength:** 71 deliberate bugs were put into the new code one at a time. 60 were caught at first. Four of the 11 that were not caught were real gaps (another account's pause stopping a send, every draft of the account turning to `sending`, a wrong revision in the answer, and a person who already had an email). A test was added for each, and the four are caught now. The other 7 cannot change an answer: the ID pattern is only a shortcut before the database lookup (2), the domain and sender links are also locked by foreign keys (2), a chunk of 1 only makes the insert slower (1), and two of my edits were empty.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** `0027`, additive.
**Existing tests changed on purpose:** `apps/api/src/broadcasts-app.test.ts` (the `/send` route is no longer expected to be missing), `packages/core/src/api-keys.db.test.ts` (its example of an unknown scope is now `broadcasts:approve`), `packages/core/src/broadcasts.db.test.ts` (one log query is now scoped to its own account, because it failed at random next to other tests), and `tests/approval/broadcast-draft.test.ts`. Its old text said that no route sends, that no `broadcasts:send` scope exists, and that nothing uses the broadcast approval. Those facts changed by design. Four assertions now say exactly where the approval is opened and used, which routes exist, and which scopes exist. Nothing was skipped or deleted. Each app test file that builds the dependencies got two throwing fakes (`sendBroadcast`, `enqueueMarketing`).
**Decisions:** D-105 (Proposed). Three open questions.
**Not done:** the delivery of the emails (D-106), a sweep for emails that no job picked up, results, review and card rules, a Workflow for huge sends.
**Mridu must do:** make the queue `altsend-marketing` in Cloudflare before the first deploy of the API Worker. Without it the deploy fails.

## Session 104: Usage counts (branch `feat/usage-counts`)

**Date:** 2026-12-29
**Scope:** The second of five pieces that Mridu asked for with "Pick next five". It starts from `feat/audience-lists` (PR 105). Merge the five in order, each with a merge commit.
**Done:**
- `packages/core/src/usage.ts`: `getUsageAs` counts the active contacts and the emails of a calendar month (UTC) from the send records, in total and for each stream, with a limit, what remains and whether it is over.
- `packages/db`: an index on `messages (account_id, sent_at)`. Migration `0026` (additive, one `CREATE INDEX`; the SQL was read).
- `apps/api`: `GET /v1/usage`, the scope `usage:read`, the setting `ACTIVE_CONTACTS_LIMIT` (optional), the error code `invalid_month`, and an optional clock in the app dependencies for the default month.
- `tests/safeguards/usage.test.ts`: usage is read only, and the send code and the two other Workers do not know about it.
- Docs: `docs/API.md`, D-104, the glossary, the roadmap and `.dev.vars.example`.

**Test strength:** 54 deliberate bugs were put into the new code one at a time. 51 were caught. Of the 3 that were not caught, 2 cannot change an answer: a short year such as `26-12` also fails the 2020 to 2200 range check, and the scope check in the Worker entry file is a second lock behind the route (the route checks first). The third showed that a database fault could be reported as a bad setting. The wiring was changed so that only the read of the setting is in the `try` block.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** `0026`, additive.
**Existing tests:** none removed, skipped or weakened. Changed on purpose: each app test file that builds the dependencies got one throwing fake (`getUsage`). That is a type change, not a test change.
**Decisions:** D-104 (Proposed). Three open questions.
**Not done:** plans, prices, per-plan limits, Polar, a warning near a limit, and any screen. Mridu has to add `ACTIVE_CONTACTS_LIMIT` in Cloudflare if a limit should show. Without it the route shows no limit.

## Session 103: Audience lists (branch `feat/audience-lists`)

**Date:** 2026-12-29
**Scope:** The first of five pieces that Mridu asked for with "Pick next five" (audience lists, usage counts, broadcast send, marketing delivery, marketing safeguards and results). It starts from `main` after the contact changes (PR 104). Merge the five in order, each with a merge commit.
**Done:**
- `packages/db`: the `lists` and `list_members` tables and a nullable `broadcasts.list_id`. Migration `0025` (additive; the SQL was read).
- `packages/core/src/lists.ts`: make or find, page, read, rename, delete with approval, add contacts, take one off, page the contacts of a list.
- `packages/core/src/broadcasts.ts`: the optional list on a draft, and a send request that counts only the people on the list. `packages/core/src/contact-changes.ts`: the optional list on an import, part of the approval fingerprint.
- `apps/api`: eight `/v1/lists` routes, the `listId` field on broadcasts and import, `addedToList` on the import answer, the scopes `lists:read` and `lists:write`, and five error codes (`invalid_list`, `list_not_found`, `list_name_taken`, `list_in_use`, `invalid_list_members`).
- `tests/approval/lists.test.ts`: a list is deleted in one place only, after an approval was used, and a list holds no consent.
- Docs: `docs/API.md`, D-103, the glossary and the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** `0025`, additive.
**Existing tests:** none removed or skipped. Changed on purpose, because a shape grew or a second file now does the same kind of thing: (1) each app test file that builds the dependencies got eight throwing fakes for the list routes; (2) `apps/api/src/broadcasts-app.test.ts`: the sample draft has `listId: null`; (3) `packages/core/src/broadcasts.db.test.ts`: the list of keys of a broadcast summary now has `listId`; (4) `apps/api/src/contact-changes-app.test.ts`, `apps/api/src/contact-changes.workers.test.ts` and `packages/core/src/contact-changes.db.test.ts`: the import answer has `addedToList: 0`; (5) `tests/approval/contact-changes.test.ts`: the kind `delete_data` is now opened in two files (`contact-changes.ts` and `lists.ts`) and the fingerprint call has the list as a fourth value. Both checks are as strict as before: they name every file that is allowed.
**Decisions:** D-103 (Proposed). Three open questions.
**Test strength:** 170 deliberate breaks of the code. 162 were caught by the quick tests. 12 were first missed. For 4 of them I added tests: a name with a DEL or C1 control character, taking a contact off one list while it stays on another, a suppressed address that is already a contact in an import with a list, and the list in the approval text of a big import. Eight change nothing you can see, because a second check covers the same thing: the account filter on a list delete, on the broadcast check and on the list page (the list is checked first, and IDs are unique), the share lock on add (a foreign key still refuses a deleted list), the same-account join (a foreign key), the ID shape checks in the broadcast code (the database check finds nothing), and the extra "same list" check on a change.
**Not done:** a list in the send (the next pieces), segments, and any screen.

## Session 102: Contact changes (branch `feat/contact-changes`)

**Date:** 2026-12-29
**Scope:** The last of five separate pull requests that Mridu ordered (approval gate, domain setup, key control, broadcast drafts, contact changes). It starts from `feat/broadcast-draft` (PR 103). Merge them in order, each with a merge commit.
**Done:**
- `packages/core/src/contact-changes.ts`: `importContactsAs` (up to 1,000 addresses at once, more needs an approval for a fingerprint of the list) and `deleteContactAs` (needs an approval; a contact with emails or a stored opt-in is kept).
- `apps/api`: `POST /v1/contacts/import`, `DELETE /v1/contacts/{id}`, the scope `contacts:delete`, and two error codes (`invalid_import`, `contact_has_history`).
- `tests/approval/contact-changes.test.ts`: a contact is deleted in one place only, after an approval was used, and no route approves.
- Docs: `docs/API.md`, D-102, the glossary and the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none.
**Existing tests:** none removed, skipped or weakened. Changed on purpose: (1) each of the 47 app test files that build the dependencies got two throwing fakes (`importContacts`, `deleteContact`); (2) `apps/api/src/read-contacts-app.test.ts`: the test "answers 404 not_found for another method on this path" listed `DELETE`. That method is now a real route, so the list is `POST` and `PUT`, and `DELETE` has its own tests in `contact-changes-app.test.ts`. The other methods still answer 404.
**Decisions:** D-102 (Proposed). Three open questions.
**Test strength:** 84 deliberate breaks of the code. 71 were caught by the quick tests at once. 13 were first missed. For 8 of them I added tests: the largest list (10,000), a suppression in another account, the fields of the delete log entry, a failure in the middle of an import (nothing is saved, and the approval stays good), an opt-in that appears just before a delete, and a contact that is deleted at the same moment. Five change nothing you can see, because a second check covers the same case: the `subscribe` flag in the fingerprint (the note already differs), the chunk size (one statement would still fit the limit at 10,000), the shape check of the contact ID (the database finds nothing anyway), the first look for the contact (the second look does the same), and the account filter on the delete (the look before it has the filter).
**Not done:** merge of contacts, edit of a contact, import from a file, and any screen.

## Session 101: Broadcast drafts (branch `feat/broadcast-draft`)

**Date:** 2026-12-29
**Scope:** The fourth of five separate pull requests that Mridu ordered (approval gate, domain setup, key control, broadcast drafts, contact changes). It starts from `feat/key-control` (PR 102). Merge them in order, each with a merge commit.
**Done:**
- `packages/db`: the `broadcasts` table, the status type, and a unique rule on `sender_identities (account_id, id)`. Migration `0024` (additive; the SQL was read and reordered by hand because the generated file put the foreign key before the rule it needs).
- `packages/core/src/broadcasts.ts`: `createBroadcastDraftAs`, `listBroadcastsAs`, `getBroadcastAs`, `updateBroadcastDraftAs`, `discardBroadcastAs`, `requestBroadcastSendAs`. The request goes through the approval gate and names the revision.
- `apps/api`: `POST /v1/broadcasts`, `GET /v1/broadcasts`, `GET`, `PATCH` and `DELETE /v1/broadcasts/{id}`, `POST /v1/broadcasts/{id}/request-send`, the scopes `broadcasts:read` and `broadcasts:write`, and four error codes (`invalid_broadcast`, `broadcast_not_found`, `broadcast_not_draft`, `broadcast_no_recipients`).
- `tests/approval/broadcast-draft.test.ts`: draft code never touches the queue, SES or the mail builder, and no route sends, approves or releases.
- Docs: `docs/API.md`, D-101, the glossary and the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** `0024` (additive, SQL read).
**Existing tests:** none removed, skipped or weakened. Changed on purpose: (1) each of the 43 app test files that build the dependencies got six throwing fakes (`approvals-app.test.ts`, `domain-setup-app.test.ts` and `key-control-app.test.ts` by hand); (2) `tests/approval/key-control.test.ts` (from PR 102): the pattern `deps\.(resume|update)` became `deps\.(resume|updateKey)`, because `deps.updateBroadcast` now exists. The check is the same for keys.
**Decisions:** D-101 (Proposed). Three open questions.
**Test strength:** 96 deliberate breaks of the code. 91 were caught by the quick tests at once. One was missed (a change of the name alone did not make a new revision), so I added a test and it is caught now. Four do not change behavior, because another check covers the same case: the sender ID shape is checked before the database in two places and the database finds no sender anyway, the early lookup of an Idempotency-Key is backed by the unique rule, and the account filter on the update is backed by the locked read just before it.
**Not done:** the send itself (marketing queue, Workflow, unsubscribe headers), the first-broadcast review and the card check, lists and segments, and any screen.

## Session 100: Key control (branch `feat/key-control`)

**Date:** 2026-12-29
**Scope:** The third of five separate pull requests that Mridu ordered (approval gate, domain setup, key control, broadcast drafts, contact changes). It starts from `feat/domain-setup` (PR 101). Merge them in order, each with a merge commit.
**Done:**
- `packages/db`: three columns on `api_keys` (`paused_at`, `approval_mode`, `daily_write_limit`), a range check, and the enum. Migration `0023` (additive, SQL read).
- `packages/core/src/key-control.ts`: `createKeyAs`, `revokeKeyAs`, `pauseKeyAs`, `checkWriteLimit`, and two person-only functions with no route: `resumeKeyAs` and `updateKeyControlsAs`.
- `packages/core/src/api-keys.ts`: the scope `keys:write`, the controls on the key caller, and `authenticateApiKey` refuses a paused key with `key_paused` on every route.
- The daily limit is checked in contact writes, domain writes and key creation. Sending email is never checked. A key that is `blocked` cannot ask for approval (`removeDomainAs`).
- `apps/api`: `POST /v1/keys`, `DELETE /v1/keys/{id}`, `POST /v1/keys/{id}/pause`, and four error codes (`invalid_approval_mode`, `invalid_key_limit`, `key_paused`, `key_limit_reached`).
- `tests/approval/key-control.test.ts`: no door resumes a key or changes a limit, a key cannot make a stronger key, and the limit never touches a send.
- Docs: `docs/API.md`, D-100, the glossary and the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** `0023` (additive, SQL read).
**Existing tests:** none removed, skipped or weakened. Changed on purpose, because the shapes changed: (1) the 43 app test files that build the dependencies got three throwing fakes (`approvals-app.test.ts` and `domain-setup-app.test.ts` by hand); (2) the key read shape gained `pausedAt`, `approvalMode` and `dailyWriteLimit`, so these were updated: `api-keys.db.test.ts`, `get-key.db.test.ts`, `list-keys.db.test.ts`, `get-key-app.test.ts`, `list-keys-app.test.ts`, `list-keys-time-app.test.ts`, `get-key.workers.test.ts`, `list-keys.workers.test.ts`; (3) `/v1/keys` now allows `POST` and a key can be deleted, so the method examples in `list-keys-app.test.ts`, `get-key-app.test.ts`, `list-keys.workers.test.ts` and `get-key.workers.test.ts` changed from `POST` and `DELETE` to `PUT`, and the expected `Allow` header is `GET, POST`.
**Decisions:** D-100 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 2278 passed, `pnpm test:db` 1150 passed, `pnpm test:workers` all pass (api 503, pipeline 85, edge 9), `pnpm test:approval` 33 passed, `pnpm db:check` no drift.
**Test strength:** 74 deliberate breaks of the code. 71 were caught by the quick tests. One was missed at first (a limit-only change that reset the mode), so I added a test for it and it is caught now. Two are changes that do not alter behavior, because another check covers the same case: the scope list is made unique again inside `createApiKey`, and the key read before an update is already limited to the account.
**Not done:** no resume or limit-change route (sign-in is not built), no automatic pause, no screen.

## Session 99: Domain setup (branch `feat/domain-setup`)

**Date:** 2026-12-29
**Scope:** The second of five separate pull requests that Mridu ordered (approval gate, domain setup, key control, broadcast drafts, contact changes). It starts from `feat/approval-gate` (PR 100). Merge PR 100 first, then this one, with a merge commit.
**Done:**
- `packages/email/src/ses-identity.ts`: three SES calls for a domain identity: make (Easy DKIM), read, delete. One request each, no retry of their own, no secret in any error.
- `packages/db`: the status `removed` for a domain, and two columns, `dkim_tokens` and `checked_at`. Migration `0022` (additive, SQL read).
- `packages/core/src/domain-setup.ts`: `addDomainAs`, `verifyDomainAs`, `getDomainRecordsAs`, `removeDomainAs`, and `dkimRecords`. Removing a domain uses the approval gate (`domain_change`, D-098). A lock for the name stops two accounts from taking the same domain at once.
- `apps/api`: `POST /v1/domains`, `POST /v1/domains/{id}/verify`, `GET /v1/domains/{id}/dns-records`, `DELETE /v1/domains/{id}`, the scope `domains:write`, three error codes, and the SES settings in `domain-identity.ts`. The status filter of the domain list accepts `removed`.
- `tests/approval/domain-gate.test.ts`: only one function sets `removed` or deletes the identity in SES, and it calls the gate first.
- Docs: `docs/API.md`, D-099, the glossary, the roadmap, and the SES settings for the API Worker in `docs/DEPLOYMENT.md`.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** `0022` (additive, SQL read). New error codes: `invalid_domain`, `domain_taken`, `domain_service_unavailable`.
**Existing tests:** none removed, skipped or weakened. Two kinds of change, both because the routes changed on purpose. (1) Each of the 43 test files that build the app dependencies got four throwing fakes. (2) `apps/api/src/read-domains-app.test.ts` and `apps/api/src/read-domains.workers.test.ts` used `POST` (and `DELETE` on one path) as the example of a method that is not allowed. Those methods now exist, so the examples are `PUT` and `PATCH`, and the `Allow` header now says `GET, POST`. The same cases are still tested.
**Decisions:** D-099 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 2211 passed, `pnpm test:db` 1089 passed, `pnpm test:workers` all pass (api 494, pipeline 85, edge 9), `pnpm test:approval` 21 passed, `pnpm db:check` no drift.
**Test strength:** 63 deliberate breaks of the code. 58 were caught by the quick tests on the first run. Four were caught only by the slower Worker tests, so I tightened two tests (a re-added domain must start a new check, and a check must save the new tokens) and made a third check that SES is not called for a removed domain. All three are then caught by the quick tests. One could not change an answer and is caught only by the Worker tests: asking again for a domain that is already removed is answered by the early check, and without it the same answer comes from the re-read after the approval fails. One break had a pattern that matched three places, so I made it exact and it was caught. I also found, while writing the tests, that two calls at once with one approval could leave a second, useless request for a domain that was already removed. That is fixed and tested.
**Not done:** no automatic re-check of pending domains, no email to the owner, and no screen (the dashboard is not built).

---

## Session 98: The approval gate (branch `feat/approval-gate`)

**Date:** 2026-12-29
**Scope:** The first of five separate pull requests that Mridu ordered (approval gate, domain setup, key control, broadcast drafts, contact changes). Mridu also asked for bigger pull requests and no more tiny ones, so the unfinished fifth read filter (D-097) is inside this one. It starts from `main` with PRs 96 to 99 merged.
**Done:**
- `packages/db`: the table `approval_requests` with two enums, and the migration `0021` (additive).
- `packages/core/src/approvals.ts`: `openApproval`, `decideApprovalAs`, `useApproval`, `listApprovalsAs`, `getApprovalAs`.
- `apps/api`: `GET /v1/approvals` and `GET /v1/approvals/{id}`, the new scope `approvals:read`, four new error codes.
- `tests/approval` and `pnpm test:approval`.
- D-097: `liftedSince` and `liftedUntil` on `GET /v1/streams/pauses`.
- Docs: `docs/API.md`, D-097, D-098, the glossary, the roadmap. I also fixed the round wording in D-093 to D-096 and in sessions 94 to 97: they said "seventh round" and should say "eighth round".

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** `0021` (additive, SQL read). New error codes: `approval_required`, `approval_not_found`, `approval_already_decided`, `invalid_approval`.
**Existing tests:** none removed, skipped, loosened or changed. Each test file that builds the app dependencies got two throwing fakes for the new reads. That is the only change to old tests.
**Decisions:** D-097 and D-098 (Proposed). Six open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 2103 passed, `pnpm test:db` 1034 passed, `pnpm test:workers` all pass (api 487, pipeline 85, edge 9), `pnpm test:approval` 15 passed, `pnpm db:check` no drift.
**Test strength:** 59 deliberate breaks of the code. 56 were caught on the first run. Three survived: a missing test (an approval for one kind of subject could run another kind with the same ID), which I fixed and then caught, and two that cannot change an answer: the "is it a person" check (a key has no role, so the role check already refuses it) and the ID shape check on a decision (a bad ID finds no row and gets the same not-found answer). Both stay as second locks.

---

## Session 97: The emails that failed with one code (branch `feat/emails-by-failure`)

**Date:** 2026-12-29
**Scope:** The fourth of five stacked pieces (eighth round). It starts from `feat/activity-by-actor` (PR 98). Merge PRs 96, 97 and 98 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/list-messages.ts`: `failureCode` in `listMessagesAs`, an exact match.
- `apps/api`: the `failureCode` query field on `GET /v1/emails`, checked by shape, not by a list.
- Docs: the query table in `docs/API.md`, D-096, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. No new error code.
**Existing tests:** none removed, skipped, loosened or changed, and none touched. The new tests are in new files.
**Decisions:** D-096 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 2032 passed, `pnpm test:db` 969 passed, `pnpm test:workers` all pass (api 466), `pnpm db:check` no drift.
**Test strength:** 19 deliberate breaks, all caught (including nine changes to the shape of the code).

---

## Session 96: The entries of one actor (branch `feat/activity-by-actor`)

**Date:** 2026-12-29
**Scope:** The third of five stacked pieces (eighth round). It starts from `feat/consents-by-source` (PR 97). Merge PRs 96 and 97 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/read-activity.ts`: `actorId` in `readActivityAs`, an exact match.
- `apps/api`: the `actorId` query field on `GET /v1/activity`, with the same safe shape as the other text filters.
- Docs: the query table in `docs/API.md`, D-095, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. No new error code.
**Existing tests:** none removed, skipped, loosened or changed, and none touched. The new tests are in new files.
**Decisions:** D-095 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 2013 passed, `pnpm test:db` 961 passed, `pnpm test:workers` all pass (api 455), `pnpm db:check` no drift.
**Test strength:** 14 deliberate breaks, all caught. (One break, a prefix match, first failed only because a helper was not imported. I made it a real prefix match through `sql` and ran it again. It was caught.)

---

## Session 95: The consent records from one source (branch `feat/consents-by-source`)

**Date:** 2026-12-29
**Scope:** The second of five stacked pieces (eighth round). It starts from `feat/pauses-by-reason` (PR 96). Merge PR 96 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/list-consents.ts`: `source` in `listConsentsAs`.
- `apps/api`: the `source` query field on `GET /v1/contacts/{id}/consents`, with the four names only.
- Docs: the query table in `docs/API.md`, D-094, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. No new error code.
**Existing tests:** none removed, skipped, loosened or changed, and none touched. The new tests are in new files.
**Decisions:** D-094 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 2000 passed, `pnpm test:db` 953 passed, `pnpm test:workers` all pass (api 446), `pnpm db:check` no drift.
**Test strength:** 14 deliberate breaks. 13 caught. One survived: removing the account check from the record query. It cannot change an answer, because the contact is looked up in the caller's account first and the database ties each record to a contact of the same account. The check stays as a second lock, as in D-089.

---

## Session 94: The pauses with one reason (branch `feat/pauses-by-reason`)

**Date:** 2026-12-29
**Scope:** The first of five stacked pieces (eighth round). It starts from `main`, with PRs 91 to 95 merged.
**Done:**
- `packages/core/src/list-pauses.ts`: `reason` in `listPausesAs`.
- `apps/api`: the `reason` query field on `GET /v1/streams/pauses`, with the three names only.
- Docs: the query table in `docs/API.md`, D-093, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. No new error code.
**Existing tests:** none removed, skipped, loosened or changed, and none touched. The new tests are in new files.
**Decisions:** D-093 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1985 passed, `pnpm test:db` 946 passed, `pnpm test:workers` all pass (api 437), `pnpm db:check` no drift.
**Test strength:** 12 deliberate breaks, all caught.

---

## Session 93: The events of one stream (branch `feat/events-by-stream`)

**Date:** 2026-12-29
**Scope:** The fifth of five stacked pieces (seventh round). It starts from `feat/stats-by-contact` (PR 94). Merge PRs 91 to 94 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/search-events.ts`: `stream` in `searchEventsAs`. The events are those of the emails in that stream. The emails are looked up in the caller's account only.
- `apps/api`: the `stream` query field on `GET /v1/events`, with the two names only.
- Docs: the query table in `docs/API.md`, D-092, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. No new error code.
**Existing tests:** none removed, skipped, loosened or changed, and none touched. The new tests are in new files.
**Decisions:** D-092 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1971 passed, `pnpm test:db` 939 passed, `pnpm test:workers` all pass (api 428), `pnpm db:check` no drift.
**Test strength:** 12 deliberate breaks. 11 caught. One survived: removing the account check inside the email sub-query. It cannot change an answer, because the event query is already limited to the account. It stays as a second lock, as in D-086.

---

## Session 92: The numbers of one contact (branch `feat/stats-by-contact`)

**Date:** 2026-12-29
**Scope:** The fourth of five stacked pieces (seventh round). It starts from `feat/stats-by-stream` (PR 93). Merge PRs 91 to 93 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/read-stats.ts`: `contactId` in `getStatsAs`. The emails are those sent to that contact. The events are those of these emails. It works with `domainId` and `stream`.
- `apps/api`: the `contactId` query field on `GET /v1/stats`, with the shape of a contact ID.
- Docs: the query table in `docs/API.md`, D-091, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. No new error code.
**Existing tests:** none removed, skipped, loosened or changed, and none touched. The new tests are in new files.
**Decisions:** D-091 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1959 passed, `pnpm test:db` 930 passed, `pnpm test:workers` all pass (api 419), `pnpm db:check` no drift.
**Test strength:** 16 deliberate breaks. 15 caught. One survived: removing the account check inside the event sub-query. It cannot change an answer, because the event query is already limited to the account. It stays as a second lock, as in D-087 and D-090.

---

## Session 91: The numbers of one stream (branch `feat/stats-by-stream`)

**Date:** 2026-12-29
**Scope:** The third of five stacked pieces (seventh round). It starts from `feat/consents-time-range` (PR 92). Merge PRs 91 and 92 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/read-stats.ts`: `stream` in `getStatsAs`. The emails are those in that stream. The events are those of these emails. It works with `domainId`.
- `apps/api`: the `stream` query field on `GET /v1/stats`, with the two names only.
- Docs: the query table in `docs/API.md`, D-090, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. No new error code.
**Existing tests:** none removed, skipped, loosened or changed, and none touched. The new tests are in new files.
**Decisions:** D-090 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1946 passed, `pnpm test:db` 923 passed, `pnpm test:workers` all pass (api 412), `pnpm db:check` no drift.
**Test strength:** 13 deliberate breaks. 12 caught. One survived: removing the account check inside the event sub-query. It cannot change an answer, because the event query is already limited to the account. It stays as a second lock, as in D-087.

---

## Session 90: A time range on the consent list (branch `feat/consents-time-range`)

**Date:** 2026-12-29
**Scope:** The second of five stacked pieces (seventh round). It starts from `feat/domains-time-range` (PR 91). Merge PR 91 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/list-consents.ts`: `since` and `until` in `listConsentsAs`, on the time the record was made.
- `apps/api`: the two query fields on `GET /v1/contacts/{id}/consents`, with the same time rules as the other lists.
- Docs: the query table in `docs/API.md`, D-089, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. No new error code.
**Existing tests:** none removed, skipped, loosened or changed, and none touched. The new tests are in new files.
**Decisions:** D-089 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1933 passed, `pnpm test:db` 916 passed, `pnpm test:workers` all pass (api 405), `pnpm db:check` no drift.
**Test strength:** 18 deliberate breaks. 17 caught. One survived: removing the account check from the record query. It cannot change an answer, because the contact is looked up in the caller's account first and the database ties each record to a contact of the same account. The check stays as a second lock.

---

## Session 89: A time range on the domain list (branch `feat/domains-time-range`)

**Date:** 2026-12-29
**Scope:** The first of five stacked pieces (seventh round). It starts from `main`, with PRs 86 to 90 merged.
**Done:**
- `packages/core/src/read-domains.ts`: `since` and `until` in `listDomainsAs`, on the time the domain was added.
- `apps/api`: the two query fields on `GET /v1/domains`, with the same time rules as the other lists.
- Docs: the query table in `docs/API.md`, D-088, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. No new error code.
**Existing tests:** none removed, skipped, loosened or changed, and none touched. The new tests are in new files.
**Decisions:** D-088 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1907 passed, `pnpm test:db` 910 passed, `pnpm test:workers` all pass (api 394), `pnpm db:check` no drift.
**Test strength:** 17 deliberate breaks, all caught. (Five patterns matched three places the first time. I made them exact and ran them again.)

---

## Session 88: The numbers of one domain (branch `feat/stats-by-domain`)

**Date:** 2026-12-29
**Scope:** The fifth of five stacked pieces (sixth round). It starts from `feat/events-by-domain` (PR 89). Merge PRs 86 to 89 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/read-stats.ts`: `domainId` in `getStatsAs`. The emails are those sent from that domain. The events are those of these emails. The emails are looked up in the caller's account only.
- `apps/api`: the `domainId` query field on `GET /v1/stats`, with the shape of a domain ID.
- Docs: the query table in `docs/API.md`, D-087, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. No new error code.
**Existing tests:** none removed, skipped, loosened or changed, and none touched. The new tests are in three new files.
**Decisions:** D-087 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1881 passed, `pnpm test:db` 904 passed, `pnpm test:workers` all pass (api 383), `pnpm db:check` no drift.
**Test strength:** 18 deliberate breaks. 17 caught. One survived: removing the account check inside the email sub-query. It cannot change an answer, because the event query is already scoped to the account and an event and its email are always in one account (the same as D-079 and D-086). It stays as a second lock. One more survived at first (a regex with no `^` at the start). I added a test for an ID with text in front of it, and the break is now caught.

---

## Session 87: The events of one domain (branch `feat/events-by-domain`)

**Date:** 2026-12-29
**Scope:** The fourth of five stacked pieces (sixth round). It starts from `feat/emails-by-domain` (PR 88). Merge PRs 86, 87 and 88 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/search-events.ts`: `domainId` in `searchEventsAs`. The events are those of the emails sent from that domain, looked up in the caller's account only.
- `apps/api`: the `domainId` query field on `GET /v1/events`, with the shape of a domain ID.
- Docs: the query table in `docs/API.md`, D-086, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. No new error code.
**Existing tests:** none removed, skipped, loosened or changed, and none touched. The new tests are in three new files.
**Decisions:** D-086 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1868 passed, `pnpm test:db` 898 passed, `pnpm test:workers` all pass (api 376), `pnpm db:check` no drift.
**Test strength:** 16 deliberate breaks. 15 caught. One survived: removing the account check inside the email sub-query. It cannot change an answer, because the event query is already scoped to the account and an event and its email are always in one account (the same as D-079). It stays as a second lock.

---

## Session 86: The emails of one domain (branch `feat/emails-by-domain`)

**Date:** 2026-12-29
**Scope:** The third of five stacked pieces (sixth round). It starts from `feat/pauses-time-range` (PR 87). Merge PRs 86 and 87 first, then this one, each with a merge commit.
**Done:**
- `packages/db`: one new index on `messages` (`account_id`, `domain_id`, `created_at`, `id`), and migration `0020`.
- `packages/core/src/list-messages.ts`: `domainId` in `listMessagesAs`.
- `apps/api`: the `domainId` query field on `GET /v1/emails`. It must have the shape of a domain ID.
- Docs: the query table in `docs/API.md`, D-085, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** one new (`0020`, one `CREATE INDEX`, additive). No new error code.
**Existing tests:** none removed, skipped, loosened or changed, and none touched. The new tests are in three new files.
**Decisions:** D-085 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1856 passed, `pnpm test:db` 890 passed, `pnpm test:workers` all pass (api 367), `pnpm db:check` no drift.
**Test strength:** 17 deliberate breaks, all caught (3 of them on the index, caught by `pnpm db:check`).

---

## Session 85: A time range on the pause history (branch `feat/pauses-time-range`)

**Date:** 2026-12-29
**Scope:** The second of five stacked pieces (sixth round). It starts from `feat/senders-time-range` (PR 86). Merge PR 86 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/list-pauses.ts`: `since` and `until` in `listPausesAs`, on the time the pause began.
- `apps/api`: the two query fields on `GET /v1/streams/pauses`, with the same time rules as the other lists.
- Docs: the query table in `docs/API.md`, D-084, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. No new error code.
**Existing tests:** none removed, skipped, loosened or changed, and none touched. The new tests are in three new files.
**Decisions:** D-084 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1843 passed, `pnpm test:db` 882 passed, `pnpm test:workers` all pass (api 358), `pnpm db:check` no drift.
**Test strength:** 17 deliberate breaks, all caught.

---

## Session 84: A time range on the sender list (branch `feat/senders-time-range`)

**Date:** 2026-12-29
**Scope:** The first of five stacked pieces (sixth round). It starts from `main`, with PRs 81 to 85 merged.
**Done:**
- `packages/core/src/list-senders.ts`: `since` and `until` in `listSendersAs`, on the time the sender was made.
- `apps/api`: the two query fields on `GET /v1/senders`, with the same time rules as the other lists.
- Docs: the query table in `docs/API.md`, D-083, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. No new error code.
**Existing tests:** none removed, skipped, loosened or changed, and none touched. The new tests are in three new files.
**Decisions:** D-083 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1817 passed, `pnpm test:db` 876 passed, `pnpm test:workers` all pass (api 347), `pnpm db:check` no drift.
**Test strength:** 17 deliberate breaks, all caught.

---

## Session 83: A time range on the API key list (branch `feat/keys-time-range`)

**Date:** 2026-12-29
**Scope:** The fifth and last of five stacked pieces (fifth round). It starts from `feat/suppressions-time-range` (PR 84). Merge PRs 81, 82, 83 and 84 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/list-keys.ts`: `since` and `until` in `listKeysAs`, on the time the key was made.
- `apps/api`: the two query fields on `GET /v1/keys`, with the same time rules as the other lists.
- Docs: the query table in `docs/API.md`, D-082, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. No new error code.
**Existing tests:** none removed, skipped, loosened or changed, and none touched. The new tests are in three new files.
**Decisions:** D-082 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1791 passed, `pnpm test:db` 870 passed, `pnpm test:workers` all pass (api 336), `pnpm db:check` no drift.
**Test strength:** 17 deliberate breaks, all caught.

---

## Session 82: A time range on the suppression list (branch `feat/suppressions-time-range`)

**Date:** 2026-12-29
**Scope:** The fourth of five stacked pieces (fifth round). It starts from `feat/contacts-time-range` (PR 83). Merge PRs 81, 82 and 83 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/list-suppressions.ts`: `since` and `until` in `listSuppressionsAs`, on the time the entry was made.
- `apps/api`: the two query fields on `GET /v1/suppressions`, with the same time rules as the other lists.
- Docs: the query table in `docs/API.md`, D-081, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. No new error code.
**Existing tests:** none removed, skipped, loosened or changed, and none touched. The new tests are in three new files.
**Decisions:** D-081 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1765 passed, `pnpm test:db` 863 passed, `pnpm test:workers` all pass (api 325), `pnpm db:check` no drift.
**Test strength:** 17 deliberate breaks, all caught.

---

## Session 81: A time range on the contact list (branch `feat/contacts-time-range`)

**Date:** 2026-12-29
**Scope:** The third of five stacked pieces (fifth round). It starts from `feat/events-by-contact` (PR 82). Merge PRs 81 and 82 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/read-contacts.ts`: `since` and `until` in `listContactsAs`, on the time the contact was made.
- `apps/api`: the two query fields on `GET /v1/contacts`, with the same time rules as the other lists.
- Docs: the query table in `docs/API.md`, D-080, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. No new error code.
**Existing tests:** none removed, skipped, loosened or changed, and none touched. The new tests are in three new files.
**Decisions:** D-080 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1739 passed, `pnpm test:db` 857 passed, `pnpm test:workers` all pass (api 314), `pnpm db:check` no drift.
**Test strength:** 17 deliberate breaks, all caught. (An 18th break used a column that does not exist. It proved nothing, so it is not counted.)

---

## Session 80: The events of one contact (branch `feat/events-by-contact`)

**Date:** 2026-12-29
**Scope:** The second of five stacked pieces (fifth round). It starts from `feat/emails-by-contact` (PR 81). Merge PR 81 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/search-events.ts`: `contactId` in `searchEventsAs`. The events are those of the emails to that contact, looked up in the caller's account only.
- `apps/api`: the `contactId` query field on `GET /v1/events`, with the shape of a contact ID.
- Docs: the query table in `docs/API.md`, D-079, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. No new error code.
**Existing tests:** none removed, skipped, loosened or changed, and none touched. The new tests are in three new files.
**Decisions:** D-079 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1713 passed, `pnpm test:db` 851 passed, `pnpm test:workers` all pass (api 303), `pnpm db:check` no drift.
**Test strength:** 15 deliberate breaks. 14 caught. One survived: removing the account check inside the email sub-query. It cannot change an answer, because the event query is already scoped to the account and an event and its email are always in one account. It stays as a second lock.

---

## Session 79: The emails of one contact (branch `feat/emails-by-contact`)

**Date:** 2026-12-29
**Scope:** The first of five stacked pieces (fifth round). It starts from `main`, with PRs 76 to 80 merged.
**Done:**
- `packages/db`: one new index on `messages` (`account_id`, `contact_id`, `created_at`, `id`), and migration `0019`.
- `packages/core/src/list-messages.ts`: `contactId` in `listMessagesAs`.
- `apps/api`: the `contactId` query field on `GET /v1/emails`. It must have the shape of a contact ID.
- Docs: the query table in `docs/API.md`, D-078, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** one new (`0019`, one `CREATE INDEX`, additive). No new error code.
**Existing tests:** none removed, skipped, loosened or changed, and none touched. The new tests are in three new files.
**Decisions:** D-078 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, db tests and workers tests pass. `pnpm test` 1701 passed, `pnpm test:db` 843 passed, `pnpm test:workers` all pass (api 294), `pnpm db:check` no drift.
**Test strength:** 17 deliberate breaks, all caught (3 of them on the index, caught by `pnpm db:check`).

---

## Session 78: A time range on the email list (branch `feat/emails-time-range`)

**Date:** 2026-12-28
**Scope:** The fifth and last of five stacked pieces (fourth round). It starts from `feat/activity-time-range` (PR 79). Merge PRs 76, 77, 78 and 79 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/list-messages.ts`: `since` and `until` in `listMessagesAs`, on the time the email was made.
- `apps/api`: the two query fields on `GET /v1/emails`, with the same time rules as `GET /v1/events`. The time check moved above the email query in `app.ts`, because the email query now uses it.
- Docs: the query table in `docs/API.md`, D-077, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. No new error code.
**Existing tests:** none removed, skipped, loosened or changed, and none touched. The new tests are in three new files.
**Decisions:** D-077 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1688 passed, `pnpm test:db` 835 passed, `pnpm test:workers` all pass (api 284), `pnpm db:check` no drift.
**Test strength:** 18 deliberate breaks, all caught.

---

## Session 77: A time range on the activity log (branch `feat/activity-time-range`)

**Date:** 2026-12-28
**Scope:** The fourth of five stacked pieces (fourth round). It starts from `feat/read-pause` (PR 78). Merge PRs 76, 77 and 78 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/read-activity.ts`: `since` and `until` in `readActivityAs`.
- `apps/api`: the two query fields on `GET /v1/activity`, with the same time rules as `GET /v1/events`.
- Docs: the query table in `docs/API.md`, D-076, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. No new error code.
**Existing tests:** none removed, skipped, loosened or changed, and none touched. The new tests are in three new files.
**Decisions:** D-076 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1662 passed, `pnpm test:db` 829 passed, `pnpm test:workers` all pass (api 274), `pnpm db:check` no drift.
**Test strength:** 18 deliberate breaks, all caught.

---

## Session 76: Reading one stream pause (branch `feat/read-pause`)

**Date:** 2026-12-28
**Scope:** The third of five stacked pieces (fourth round). It starts from `feat/read-event` (PR 77). Merge PRs 76 and 77 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/list-pauses.ts`: `getPauseAs`, next to the list. Scope `emails:read`.
- New error code `pause_not_found` (404).
- `apps/api`: `GET /v1/streams/pauses/{id}`.
- Docs: the route in `docs/API.md`, D-075, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none.
**Existing tests:** none removed, skipped, loosened or changed. Sixteen test files got one more fake dependency (`getPause`), and `apps/api/src/errors.test.ts` got one more line that checks the status of the new code. Those only add.
**Decisions:** D-075 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1636 passed, `pnpm test:db` 822 passed, `pnpm test:workers` all pass (api 264), `pnpm db:check` no drift.
**Test strength:** 21 deliberate breaks, all caught.

---

## Session 75: Reading one email event (branch `feat/read-event`)

**Date:** 2026-12-28
**Scope:** The second of five stacked pieces (fourth round). It starts from `feat/read-activity-entry` (PR 76). Merge PR 76 first, then this one, with a merge commit.
**Done:**
- `packages/core/src/search-events.ts`: `getEventAs`, next to the search. Scope `emails:read`.
- New error code `event_not_found` (404).
- `apps/api`: `GET /v1/events/{id}`.
- Docs: the route in `docs/API.md`, D-074, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none.
**Existing tests:** none removed, skipped, loosened or changed. Fifteen test files got one more fake dependency (`getEvent`), and `apps/api/src/errors.test.ts` got one more line that checks the status of the new code. Those only add.
**Decisions:** D-074 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1616 passed, `pnpm test:db` 814 passed, `pnpm test:workers` all pass (api 255), `pnpm db:check` no drift.
**Test strength:** 19 deliberate breaks, all caught.

---

## Session 74: Reading one activity entry (branch `feat/read-activity-entry`)

**Date:** 2026-12-28
**Scope:** The first of five stacked pieces (fourth round). It starts from `main`, which has all of round 3.
**Done:**
- `packages/core/src/read-activity.ts`: `getActivityEntryAs`, next to the list. Scope `activity:read`.
- New error code `activity_not_found` (404).
- `apps/api`: `GET /v1/activity/{id}`.
- Docs: the route in `docs/API.md`, D-073, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none.
**Existing tests:** none removed, skipped, loosened or changed. Fourteen test files got one more fake dependency (`getActivityEntry`), and `apps/api/src/errors.test.ts` got one more line that checks the status of the new code. Those only add.
**Decisions:** D-073 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1596 passed, `pnpm test:db` 806 passed, `pnpm test:workers` all pass (api 247), `pnpm db:check` no drift.
**Test strength:** 19 deliberate breaks, all caught.

---

## Session 73: Reading one API key (branch `feat/read-key`)

**Date:** 2026-12-28
**Scope:** The fifth and last of five stacked pieces (third round). It starts from `feat/read-suppression` (PR 74). Merge PRs 71, 72, 73 and 74 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/list-keys.ts`: `getKeyAs`, next to the list. Scope `keys:read`. The query names each column, so the hash is never read.
- `apps/api`: `GET /v1/keys/{id}`.
- Docs: the route in `docs/API.md`, D-072, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. No new error code: `key_not_found` already exists.
**Existing tests:** none removed, skipped, loosened or changed. Fourteen test files got one more fake dependency (`getKey`), which only adds.
**Decisions:** D-072 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1576 passed, `pnpm test:db` 798 passed, `pnpm test:workers` all pass (api 238), `pnpm db:check` no drift.
**Test strength:** 20 deliberate breaks, all caught.

---

## Session 72: Reading one suppression (branch `feat/read-suppression`)

**Date:** 2026-12-28
**Scope:** The fourth of five stacked pieces (third round). It starts from `feat/read-sender` (PR 73). Merge PRs 71, 72 and 73 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/list-suppressions.ts`: `getSuppressionAs`, next to the list. Scope `contacts:read`.
- `apps/api`: `GET /v1/suppressions/{id}`.
- A new error code, `suppression_not_found` (404), in core and in the API status map.
- Docs: the route in `docs/API.md`, D-071, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none.
**Existing tests:** none removed, skipped, loosened or changed. Thirteen test files got one more fake dependency (`getSuppression`), and `apps/api/src/errors.test.ts` got one more line that checks the status of the new code. Those only add.
**Decisions:** D-071 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1556 passed, `pnpm test:db` 789 passed, `pnpm test:workers` all pass (api 229), `pnpm db:check` no drift.
**Test strength:** 19 deliberate breaks, all caught.

---

## Session 71: Reading one sender identity (branch `feat/read-sender`)

**Date:** 2026-12-28
**Scope:** The third of five stacked pieces (third round). It starts from `feat/list-pauses` (PR 72). Merge PRs 71 and 72 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/list-senders.ts`: `getSenderAs`, next to the list. Scope `domains:read`.
- `apps/api`: `GET /v1/senders/{id}`.
- Docs: the route in `docs/API.md`, D-070, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. No new error code: `sender_not_found` already exists.
**Existing tests:** none removed, skipped, loosened or changed. Thirteen test files got one more fake dependency (`getSender`), which only adds.
**Decisions:** D-070 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1536 passed, `pnpm test:db` 779 passed, `pnpm test:workers` all pass (api 222), `pnpm db:check` no drift.
**Test strength:** 17 deliberate breaks, all caught. Two of my breaks first matched nothing, because Biome had reflowed those lines. I fixed the two patterns and ran them again, and both are caught.

---

## Session 70: The history of stream pauses (branch `feat/list-pauses`)

**Date:** 2026-12-28
**Scope:** The second of five stacked pieces (third round). It starts from `feat/read-consents` (PR 71). Merge PR 71 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/list-pauses.ts`: `listPausesAs`, newest first, one page at a time, filters `stream` and `status`. Scope `emails:read`.
- `apps/api`: `GET /v1/streams/pauses`.
- A new index on `stream_pauses` (account, time, ID) and its migration.
- Docs: the route in `docs/API.md`, D-069, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none.
**Migrations:** `0018_robust_silver_samurai.sql`, one `CREATE INDEX`. I read the SQL. It is additive.
**Existing tests:** none removed, skipped, loosened or changed. Twelve test files got one more fake dependency (`listPauses`), which only adds.
**Decisions:** D-069 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1516 passed, `pnpm test:db` 772 passed, `pnpm test:workers` all pass (api 215), `pnpm db:check` no drift.
**Test strength:** 33 deliberate breaks, all caught.

---

## Session 69: Reading the consent records of a contact (branch `feat/read-consents`)

**Date:** 2026-12-28
**Scope:** The first of five stacked pieces (third round). It starts from `main`, after PRs 66 to 70 were merged.
**Done:**
- `packages/core/src/list-consents.ts`: `listConsentsAs`, newest first, one page at a time. Scope `contacts:read`.
- `apps/api`: `GET /v1/contacts/{id}/consents`.
- Docs: the route in `docs/API.md`, D-068, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. The table already has an index on the account and the contact.
**Existing tests:** none removed, skipped, loosened or changed. Eleven test files got one more fake dependency (`listConsents`), which only adds.
**Decisions:** D-068 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1477 passed, `pnpm test:db` 748 passed, `pnpm test:workers` all pass (api 200), `pnpm db:check` no drift.
**Test strength:** 32 deliberate breaks. 30 are caught. Two change nothing that anyone can see, so no test can catch them: removing the account filter on the consent query, and using the input contact ID instead of the checked one. The first holds because a foreign key stops a consent from pointing at a contact of another account. The second holds because both IDs are the same value at that point. I kept both lines as a second safety.

---

## Session 68: Listing API keys (branch `feat/list-keys`)

**Date:** 2026-12-28
**Scope:** The fifth and last of the five stacked pieces (second round). It starts from `feat/read-activity` (PR 69). Merge PRs 66, 67, 68 and 69 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/list-keys.ts`: `listKeysAs`, newest first, one page at a time, filter `status`. A new scope, `keys:read`. The query names each column, so the hash is never read.
- `apps/api`: `GET /v1/keys`.
- Docs: the route in `docs/API.md`, D-067, the glossary scope line, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. The table already has an index on the account.
**Existing tests:** none removed, skipped, loosened or changed. Twelve test files got one more fake dependency (`listKeys`), which only adds.
**Decisions:** D-067 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1441 passed, `pnpm test:db` 724 passed, `pnpm test:workers` all pass (api 187), `pnpm db:check` no drift.
**Test strength:** 30 deliberate breaks, all caught. One of my breaks first matched three places, so it was not a real test. I made it unique and ran it again, and it is caught.

---

## Session 67: Reading the activity log (branch `feat/read-activity`)

**Date:** 2026-12-28
**Scope:** The fourth of five stacked pieces (second round). It starts from `feat/list-senders` (PR 68). Merge PRs 66, 67 and 68 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/read-activity.ts`: `readActivityAs`, newest first, one page at a time, filters `actorType`, `action`, `targetType` and `targetId`. A new scope, `activity:read`.
- `apps/api`: `GET /v1/activity`.
- Docs: the route in `docs/API.md`, D-066, the glossary scope line, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. The table already has an index on the account and the time.
**Existing tests:** none removed, skipped, loosened or changed. Eleven test files got one more fake dependency (`readActivity`), which only adds.
**Decisions:** D-066 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1409 passed, `pnpm test:db` 700 passed, `pnpm test:workers` all pass (api 173), `pnpm db:check` no drift.
**Test strength:** 36 deliberate breaks, all caught. Two of my breaks first matched nothing, because Biome had wrapped those lines. I fixed the two patterns and ran them again, and both are caught.

---

## Session 66: Listing sender identities (branch `feat/list-senders`)

**Date:** 2026-12-28
**Scope:** The third of five stacked pieces (second round). It starts from `feat/read-streams` (PR 67). Merge PRs 66 and 67 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/list-senders.ts`: `listSendersAs`, newest first, one page at a time, filter `domainId`. Scope `domains:read`.
- `apps/api`: `GET /v1/senders`.
- Docs: the route in `docs/API.md`, D-065, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. An account has a few senders, and the table already has a key that starts with the account.
**Existing tests:** none removed, skipped, loosened or changed. Ten test files got one more fake dependency (`listSenders`), which only adds.
**Decisions:** D-065 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1368 passed, `pnpm test:db` 674 passed, `pnpm test:workers` all pass (api 158), `pnpm db:check` no drift.
**Test strength:** 26 deliberate breaks, all caught.

---

## Session 65: Reading the stream status (branch `feat/read-streams`)

**Date:** 2026-12-28
**Scope:** The second of five stacked pieces (second round). It starts from `feat/list-suppressions` (PR 66). Merge PR 66 first, then this one, each with a merge commit.
**Done:**
- `packages/core/src/read-streams.ts`: `getStreamsAs` says if each stream is running or paused, and why. Scope `emails:read`. Both streams are always in the answer.
- `apps/api`: `GET /v1/streams`. It takes no query.
- Docs: the route in `docs/API.md`, D-064, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none.
**Existing tests:** none removed, skipped, loosened or changed. Eight test files got one more fake dependency (`getStreams`), which only adds.
**Decisions:** D-064 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1336 passed, `pnpm test:db` 650 passed, `pnpm test:workers` all pass (api 145), `pnpm db:check` no drift.
**Test strength:** 18 deliberate breaks, all caught.

---

## Session 64: Listing suppressed addresses (branch `feat/list-suppressions`)

**Date:** 2026-12-28
**Scope:** The first of five stacked pieces ("Pick next five", second round). It starts from `main`. The next four branches start from this one, one after the other. Merge them in order, each with a merge commit.
**Done:**
- `packages/core/src/list-suppressions.ts`: `listSuppressionsAs`, newest first, one page at a time, filters `reason` and `scope`. Scope `contacts:read`.
- `apps/api`: `GET /v1/suppressions`.
- Migration `0017`: one index on `suppressions (account_id, created_at, id)`.
- Docs: the route in `docs/API.md`, D-063, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** `0017` (one additive `CREATE INDEX`; I read the SQL).
**Existing tests:** none removed, skipped, loosened or changed. Eight test files got one more fake dependency (`listSuppressions`), which only adds.
**Decisions:** D-063 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1323 passed, `pnpm test:db` 638 passed, `pnpm test:workers` all pass (api 139), `pnpm db:check` no drift.
**Test strength:** 31 deliberate breaks, all caught.
**Not checked:** a large table. The index is there, but I did not measure it.

---

## Session 63: Counting emails and events (branch `feat/read-stats`)

**Date:** 2026-12-28
**Scope:** The fifth and last of the stacked pieces ("Pick next five"). It starts from `feat/read-domains` (PR 64). Merge PRs 61, 62, 63, 64, then this one, each with a merge commit.
**Done:**
- `packages/core/src/read-stats.ts`: `getStatsAs` counts the emails by status and the SES events by type in a time. Scope `emails:read`. The time must be real, not empty and at most 92 days. New error code `invalid_window` (400).
- `apps/api`: `GET /v1/stats`. Both times are needed. There is no default time.
- Docs: the route in `docs/API.md`, D-062, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. The counts use the indexes from D-058 and D-060.
**Existing tests:** none removed, skipped, loosened or changed. Seven test files got one more fake dependency (`getStats`), which only adds.
**Decisions:** D-062 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1286 passed, `pnpm test:db` 614 passed, `pnpm test:workers` all pass (api 126), `pnpm db:check` no drift.
**Test strength:** 37 deliberate breaks, all caught. One break used a column that does not exist, so it failed for the wrong reason. I rewrote it with a real column, and it is caught.
**Not checked:** a large table. The counts use the existing indexes, but I did not measure them.

---

## Session 62: Reading sending domains (branch `feat/read-domains`)

**Date:** 2026-12-28
**Scope:** The fourth of the five stacked pieces ("Pick next five"). It starts from `feat/search-events` (PR 63). Merge PRs 61, 62, 63, then this one, each with a merge commit.
**Done:**
- `packages/core/src/read-domains.ts`: `listDomainsAs` (newest first, one page at a time, filter `status`) and `getDomainAs` (by ID). New scope `domains:read`. New error code `domain_not_found` (404).
- `apps/api`: `GET /v1/domains` and `GET /v1/domains/{id}`. An ID that cannot be one of ours is answered at the door, with no database call.
- Docs: the two routes in `docs/API.md`, D-061, the glossary scope line, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none. A customer has few domains, and the table already has an index that starts with the account, so I added no index.
**Existing tests:** none removed, skipped, loosened or changed. Six test files got two more fake dependencies (`listDomains`, `getDomain`), which only adds.
**Decisions:** D-061 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1264 passed, `pnpm test:db` 600 passed, `pnpm test:workers` all pass (api 114), `pnpm db:check` no drift.
**Test strength:** 39 deliberate breaks, all caught. One break that I wrote used a function that was not imported, so the test failed for the wrong reason. I rewrote that break and ran it again, and it is caught for the right reason.
**Not checked:** a large table. There is no index on purpose.

---

## Session 61: Searching email events (branch `feat/search-events`)

**Date:** 2026-12-28
**Scope:** The third of the five stacked pieces ("Pick next five"). It starts from `feat/read-contacts` (PR 62), so it uses the same cursor and page rules. Merge PR 61, then PR 62, then this one, each with a merge commit.
**Done:**
- `packages/core/src/search-events.ts`: `searchEventsAs`, newest first by when the event happened, one page at a time, filters `type`, `messageId`, `since` and `until`. Scope `emails:read`.
- `apps/api`: `GET /v1/events`, with times in one strict shape.
- Migration `0016`: one index on `email_events (account_id, occurred_at, id)`.
- Docs: the route in `docs/API.md`, D-060, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** `0016` (one additive `CREATE INDEX`; I read the SQL).
**Existing tests:** none removed, skipped, loosened or changed. Five test files got one more fake dependency (`searchEvents`), which only adds.
**Decisions:** D-060 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1215 passed, `pnpm test:db` 571 passed, `pnpm test:workers` all pass (api 96), `pnpm db:check` no drift.
**Test strength:** 40 deliberate breaks. Two real findings while writing the tests: JavaScript accepts `24:00:00` as a time, and it moves 30 February to 2 March. The door now refuses both. Four breaks survived at first (a looser range for the hour, minute, month and day in the time pattern). They were equivalent, because the round-trip check already refuses those times. So I removed those ranges from the pattern, and the breaks are gone. Every other break is caught.
**Not checked:** a large table. The index is there, but I did not measure it.

---

## Session 60: Reading contacts (branch `feat/read-contacts`)

**Date:** 2026-12-28
**Scope:** The second of the five stacked pieces ("Pick next five"). It starts from `feat/list-emails` (PR 61), so it uses the same cursor and page rules. Merge PR 61 first, with a merge commit.
**Done:**
- `packages/core/src/read-contacts.ts`: `listContactsAs` (newest first, one page at a time, filter by `subscriptionStatus`) and `getContactAs` (by ID). Scope `contacts:read`.
- `packages/core/src/cursor.ts`: the limit and cursor checks moved into one function, `readPage`, and the email list uses it too.
- `apps/api`: `GET /v1/contacts` and `GET /v1/contacts/{id}`. The wrong-method answer on `/v1/contacts` now says `Allow: GET, POST`.
- New scope `contacts:read` and new error code `contact_not_found` (404). None removed.
- Migration `0015`: one index on `contacts (account_id, created_at, id)`.
- Docs: the two routes in `docs/API.md`, D-059, the glossary scope line, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** `0015` (one additive `CREATE INDEX`; I read the SQL).
**Existing tests:** none removed or skipped. **One was changed on purpose:** `apps/api/src/contacts-app.test.ts` had a test that GET, PUT, DELETE and PATCH on `/v1/contacts` are `405` with `Allow: POST`. GET is now a real route, so the list is PUT, DELETE and PATCH, and `Allow` says `GET, POST`. New tests cover GET. Four test files also got two more fake dependencies, which only adds.
**Decisions:** D-059 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1163 passed, `pnpm test:db` 546 passed, `pnpm test:workers` all pass (api 79), `pnpm db:check` no drift. **Test strength:** 39 deliberate breaks. 38 were caught at first. One survived: removing the sort by ID for ties. With the new index, Postgres already gives ties in ID order, so the test passed by plan and by luck. I made the tie test use chosen IDs, made out of order, and read again with the index switched off. The break is now caught every time (four runs). The same weakness is in the email list test (PR 61), and I fix it there.
**Not checked:** a large table. The index is there, but I did not measure it.

---

## Session 59: Listing emails (branch `feat/list-emails`)

**Date:** 2026-12-28
**Scope:** Mridu said "Pick next five", and while I worked he said: "dont open PRs in a way that merging one creates conflicts in another. the merges should be clean without conflict if we merge in order." So the five pieces are a stack. Each branch starts from the one before it, and each PR is opened into `main`. Merged in order, with a merge commit, each one adds only its own change. This is the first of the five.
**Done:**
- `packages/core/src/list-messages.ts`: `listMessagesAs`, newest first, one page at a time, scope `emails:read`, filters `status` and `stream`, limit 1 to 100.
- `packages/core/src/cursor.ts`: the cursor (a time to the microsecond and an ID), made and read in one place, for the next pieces too.
- `apps/api`: `GET /v1/emails`. The query is checked as strictly as a body. The wrong-method answer now says `Allow: GET, POST`.
- Migration `0014`: one index on `messages (account_id, created_at, id)`.
- New error codes `invalid_limit` and `invalid_cursor` (400).
- Docs: the route in `docs/API.md`, D-058, the glossary term "Cursor", the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** `0014` (one additive `CREATE INDEX`; I read the SQL).
**Existing tests:** none removed or skipped. **Four were changed on purpose**, because `GET /v1/emails` is now a real route and not a `405`: `apps/api/src/app.test.ts`, `apps/api/src/contacts-app.test.ts`, `apps/api/src/get-email-app.test.ts` and `apps/api/src/worker.workers.test.ts`. Each said that GET on `/v1/emails` is refused with `Allow: POST`. Each now uses `PUT` and expects `Allow: GET, POST`. The check is the same: a wrong method is refused with the right `Allow` header. The same files also got one more fake dependency, which only adds.
**Decisions:** D-058 (Proposed). Three open questions.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 1119 passed, `pnpm test:db` 519 passed, `pnpm test:workers` all pass (api 64), `pnpm db:check` no drift. **Test strength:** 45 deliberate breaks. 42 caught at first. One survivor is equivalent (the database's composite keys already put the contact in the same account). Two showed real gaps in the cursor tests (a time with more or fewer than six digits, and standard base64 with padding). I added tests, and both are now caught. Later, in the contacts piece, the same break (removing the sort by ID for ties) survived sometimes, because the new index already gives ties in ID order. I made the tie test here deterministic too: chosen IDs, made out of order, and a second read with the index switched off. It is now caught every time (four runs).
**Not checked:** a large table. The index is there, but I did not measure it.

---

## Session 58: Dead-letter news is read again (branch `feat/dead-letter-replay`)

**Date:** 2026-12-28
**Scope:** The fifth of the five pieces that Mridu told me to pick ("You say. Pick the next 5 PRs and build"). It does not need the others, so it starts from `main`. The log and decision files will clash with the other pieces when they merge. I fix that by merging `main` into the branch.
**Done:**
- `apps/pipeline/wrangler.jsonc`: the pipeline Worker now reads `altsend-ses-events-dlq`, with 100 tries, 10 minutes apart. A new setting `SES_EVENTS_DEAD_LETTER_QUEUE_NAME` names it.
- `apps/pipeline/src/index.ts`: news from that queue is saved the same way as ordinary news, and its log line carries `deadLetter: true`.
- The transactional dead-letter queue stays unread on purpose: the sweep covers it (D-036).
- Docs: D-057, the queue line in `docs/DEPLOYMENT.md`, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none.
**Existing tests:** none removed, skipped or loosened, and none changed.
**Decisions:** D-057 (Proposed). Three open questions: the retry numbers, an alert, and the unread transactional queue.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 970 passed, `pnpm test:db` 412 passed, `pnpm test:workers` all pass (pipeline 78), `pnpm db:check` no drift.
**Test strength:** 17 deliberate breaks. All 17 caught.
**Not checked:** a real Cloudflare queue. The 100 tries and the 4 day rule come from the Cloudflare documentation.

---

## Session 57: Adding a contact (branch `feat/contacts-upsert`)

**Date:** 2026-12-28
**Scope:** The fourth of the five pieces that Mridu told me to pick ("You say. Pick the next 5 PRs and build"). It does not need the others, so it starts from `main`. The log, decision and API doc files will clash with the other pieces when they merge. I fix that by merging `main` into the branch.
**Done:**
- `packages/core`: `upsertContactAs`. It checks the scope, makes the contact as "never subscribed" or finds it, and logs `contact.created`. With `subscribe: true` it also records the opt-in through `recordOptIn` (source `api`), and it needs a second scope and a note. All checks come first, so a refused call changes nothing.
- `API_KEY_SCOPES` has two more scopes: `contacts:write` and `contacts:subscribe`. The old scope and old keys are untouched.
- `apps/api`: the route `POST /v1/contacts`. 201 when the contact is new, 200 when it was there. A small helper reads and checks a JSON body for the new route. The send route was not changed.
- Docs: D-056, the route in `docs/API.md`, the glossary entry for scope, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none.
**Existing tests:** none removed, skipped or loosened. `apps/api/src/app.test.ts` gets one more fake dependency (`upsertContact`), because the app now needs it. Nothing else in it changed.
**Decisions:** D-056 (Proposed). It touches consent, so it has four open questions: whether a key may record consent at all, whether agent keys should ever get that scope, whether a note is enough proof, and the missing `Idempotency-Key`.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 998 passed, `pnpm test:db` 437 passed, `pnpm test:workers` all pass (api 43), `pnpm db:check` no drift.
**Test strength:** 42 deliberate breaks. 40 were caught at first. Two showed real gaps (an empty note without `subscribe`, and the exact text of the 413 answer). I added tests, and all 42 are caught now.
**Not checked:** a real call from outside.

---

## Session 56: A reject and a delivery delay (branch `feat/ses-reject-events`)

**Date:** 2026-12-28
**Scope:** The third of the five pieces that Mridu told me to pick ("You say. Pick the next 5 PRs and build"). It does not need the others, so it starts from `main`. The log and decision files will clash with the other pieces when they merge. I fix that by merging `main` into the branch.
**Done:**
- A migration (`0013`) adds two values to the event type list: `reject` and `delivery_delay`. It only adds values. I read the SQL.
- `apps/edge`: `Reject` and `DeliveryDelay` are queued, with no text from SES. `Rendering Failure` stays dropped.
- `packages/core`: `recordEmailEvent` moves a `queued` or `sent` email to `failed` (code `ses_reject_event`) on a reject, and does not suppress the address. A delay is saved and changes nothing else. `parseSesEventJob` accepts both types.
- Docs: D-055, and three lines in D-037 and D-038 that said these were not built.

**Packages:** none. **Actions:** none. **Workflow files:** none.
**Migrations:** one, additive.
**Existing tests:** none removed, skipped or loosened. In `apps/edge/src/ses-events.test.ts` the list of ignored news lost two names (`Reject`, `DeliveryDelay`), because they are not ignored now. The same file has new tests for both, with the same checks and more. Nothing else in it changed.
**Decisions:** D-055 (Proposed). Three open questions: `failed` or a new status, only the first delay, and telling the customer.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 975 passed, `pnpm test:db` 434 passed, `pnpm test:workers` all pass (pipeline 72), `pnpm db:check` no drift.
**Test strength:** 21 deliberate breaks. All 21 caught.
**Not checked:** a real SES news item. The shapes of the two events come from the SES documentation.

---

## Session 55: Reading one email (branch `feat/get-email`)

**Date:** 2026-12-28
**Scope:** The second of the five pieces that Mridu told me to pick ("You say. Pick the next 5 PRs and build"). It does not need the first piece (PR 56), so it starts from `main`. The session numbers 54 and 55 follow the order I build in. The log and decision files will clash when the pieces merge. I fix that by merging `main` into the branch.
**Done:**
- `packages/core`: `getMessageAs`. It checks the new scope `emails:read`, takes the account from the key, and gives back one email with its events. No body and no SES ID. Another account's email gives `message_not_found`, the same as an email that does not exist.
- `API_KEY_SCOPES` has a second scope, `emails:read`. The old scope and old keys are untouched.
- `apps/api`: the route `GET /v1/emails/{id}`. It checks the key, then the ID shape, then asks core. `POST` and the other methods on that path get 405 with `Allow: GET`. The send route did not change.
- `packages/db` exports `asc`.
- Docs: D-054, the route in `docs/API.md`, the glossary entry for scope, the roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none.
**Existing tests:** none removed, skipped or loosened. `apps/api/src/app.test.ts` gets one more fake dependency (`get`), because the app now needs it. Nothing else in it changed.
**Decisions:** D-054 (Proposed). Three open questions: reads in the activity log, the recipient address in the answer, and the cap of 100 events.
**Checked:** lint clean, typecheck 15 of 15, `pnpm test` 992 passed, `pnpm test:db` 427 passed, `pnpm test:workers` all pass (api 39), `pnpm db:check` no drift. **Test strength:** 35 deliberate breaks. 32 caught at first. One was a real gap (an ID with text in front of it passed the shape check), and I added a test for it. Two are equivalent: the database already forces an event and a contact to belong to the same account as the email, so the extra account filters in two places change nothing today. I kept them as a second guard.
**Not checked:** a real call from outside.

---

## Session 54: An SES account block pauses the stream (branch `feat/ses-block-pause`)

**Date:** 2026-12-28
**Scope:** Mridu said "You say. Pick the next 5 PRs and build". I picked five pieces that do not need each other, so each one starts from `main`. This is the first. It builds D-018 item 7.
**Done:**
- `deliverMessage`: when SES answers with an error name on a list, the email is not failed. The claim is given back, the transactional stream is paused with the reason `ses_block`, and the email is held until a person lifts the pause (D-052). Before this, such an error would have failed every email for good.
- `apps/pipeline`: the new setting `SES_BLOCK_ERROR_TYPES` (required in the queue Worker, no default), read by `readSesBlockErrorTypes`. I recommend `AccountSuspendedException,SendingPausedException`.
- `assertDeliverMessageConfig` now checks the two waits by name, and checks the list of names.
- Docs: D-053, `docs/DEPLOYMENT.md` (the setting), D-018 item 7, roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none.
**Existing tests:** none removed, skipped or loosened. Two Workers test files (`queue-worker.workers.test.ts`, `sweep.workers.test.ts`) run the queue Worker, so I added the new setting to their settings. Nothing else in them changed.
**Decisions:** D-053 (Proposed). Three open questions: one shared SES account means each customer lifts its own pause, the list of two names, and no automatic lift.
**Checked:**
- Lint clean (187 files). Typecheck 15 of 15. `pnpm test`: 975 passed in 38 files (962 plus 13). `pnpm test:db`: 432 passed in 20 files (412 plus 20). `pnpm test:workers`: all pass, 71 in the pipeline Worker (3 new, in a new file).
- **Test strength:** 25 deliberate breaks. All 25 caught.
- **Not checked:** a real SES answer. The error name and the answer shape come from the SES documentation and D-018, not from a live call.

---

## Session 53: Lifting a pause (branch `feat/lift-pause`)

**Date:** 2026-12-28
**Scope:** I offered four next pieces. Mridu said "You say", then chose "Lift a pause" from the four options. It builds D-016 item 2 and D-018 item 11.
**Done:**
- `packages/core`: `liftStreamPause`. Only a person who is an owner or an admin may call it. A developer, a marketer and every key are refused with the new code `missing_role`. It lifts one stream of the caller's account, keeps the pause as history, and logs `stream.lifted.<stream>` by ID.
- `packages/core`: `PersonCaller` and the four roles (D-016). Nothing makes one in production yet, because sign-in is not built.
- `checkAutoPause` now counts only mail that SES took after the latest lift of that stream (the sent count and the 500-email bounce window). A complaint counts by its arrival time and not before the lift. The 30-day window still applies.
- `apps/api/src/errors.ts`: `missing_role` is 403. `packages/db`: `isNotNull` is exported. Comments in `schema.ts` and `pause-stream.ts` now say lifting exists.
- Docs: D-052, D-016 and D-018 notes, glossary, roadmap.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none (`pnpm db:check` says no drift; I changed one comment in `schema.ts`).
**Decisions:** D-052 (Proposed). Three open questions: a direct lift by an owner or admin is the approval, no written reason yet, and whether mail that waited during the pause counts after the lift.
**Checked:**
- Lint clean (184 files). Typecheck 15 of 15. `pnpm test`: 962 passed in 37 files (no new plain tests). `pnpm test:db`: 412 passed in 19 files (377 plus 35, in two new files). `pnpm test:workers`: all pass.
- **Test strength:** 32 deliberate breaks. All 32 caught. One break (the role check written without the kind check) first looked like a break that changes nothing, but a test with an unknown caller kind that carries the owner role catches it. One of my first breaks was badly written and failed for the wrong reason, so I wrote it again properly and it is caught.
- **Existing tests:** none changed, skipped or loosened. In `apps/api/src/errors.test.ts` I added one assertion (`missing_role` is 403) to an existing test.
- **Not checked:** a real run in Cloudflare. There is no route and no button, so nothing calls the lift yet.

---

## Session 52: The unsubscribe page (branch `feat/unsubscribe-page`)

**Date:** 2026-12-28
**Scope:** Mridu asked "Build the unsubscribe page". It is the route that D-024 left for later.
**Done:**
- `packages/core`: `findUnsubscribeTarget` and `unsubscribeByMessage`. They find the account and the address from the email ID in the link, then call `suppressAddress` with the reason `unsubscribe`. No rule is repeated, so D-017 applies as it is.
- `packages/email`: `checkUnsubscribeSecrets`, so a bad secret stops at start-up.
- `apps/api`: the route `/unsubscribe/<token>` in the same Worker. GET shows a page with a button and changes nothing. POST unsubscribes (the button, and a mail program's one-click). Bad link and missing email give the same 404 page. The pages load nothing and carry lock-down headers. `UNSUBSCRIBE_SECRET` and `UNSUBSCRIBE_PREVIOUS_SECRETS` are new settings, read by this route only.
- Docs: D-051, `docs/API.md`, `docs/DEPLOYMENT.md` (the two settings and the tracking host route), `docs/GLOSSARY.md`, `docs/ROADMAP.md`.

**Packages:** none new. `apps/api` now lists `@altsend/email`, a package of ours. **Actions:** none. **Workflow files:** none. **Migrations:** none. **Protected files:** none.
**Decisions:** D-051 (Proposed). Three open questions: the page lives in the `api` Worker, a button on the page, and no new actor type for a recipient.
**Checked:**
- Lint clean (180 files). Typecheck 15 of 15. `pnpm test`: 962 passed in 37 files (917 plus 45). `pnpm test:db`: 377 passed (360 plus 17). `pnpm test:workers`: all pass, 33 tests in the `api` Worker (15 of them new, in a new file). No existing test was changed.
- **Test strength:** 51 deliberate breaks. 7 were not caught the first time: 6 were real gaps in my tests (the done page was not checked for escaping, the button text, the heading, the two path rules in the Worker, and an address that cannot be suppressed). I wrote tests for them and all 6 are now caught. 1 changes nothing (the account check in a join that a unique ID and a database rule already cover). So 50 of 51 are caught.
- **Not checked:** a real run in Cloudflare, and a real mail program's one-click button. Nothing sends marketing mail yet, so no real link exists.
**Mistakes of mine, fixed before the commit:** my first test run used a path filter that pulled in a Workers-only file, so it failed for a reason unrelated to the code. I ran the right commands instead.

---

## Session 51: The auto-pause job (branch `feat/auto-pause-job`)

**Date:** 2026-12-25
**Scope:** I suggested four next pieces and Mridu chose "Auto-pause job" (D-018 item 13).
**Done:**
- `packages/core`: `findActiveStreams` (the streams with new mail, or a new hard bounce or complaint).
- `apps/pipeline`: `auto-pause.ts` (`runAutoPause`, `reportAutoPause`, the rules), `readAutoPauseJobConfig`, and the timer now runs the auto-pause job and then the sweep. Each runs even if the other fails.
- New setting `AUTO_PAUSE_LOOKBACK_MS` (no default; I recommend 900000). The rates and sample sizes stay in `packages/safeguards` and are not settings. D-049.
- `docs/DEPLOYMENT.md`: the setting is in the table. D-018 item 13 now says built.

**Packages:** none. **Actions:** none. **Workflow files:** none. **Migrations:** none.
**Protected file changed:** `apps/pipeline/vitest.config.ts` now runs the Workers test files one at a time (`fileParallelism: false`). The timer jobs look at every account in the shared test database, so two files at once judged each other's data. No test was skipped, removed or loosened. D-049 explains.
**Mistakes of mine, fixed before the commit:**
- My throwaway Postgres stopped when the worker restarted, and the Workers tests failed with "connection attempt failed". I restarted it and reran everything.
- One new type error in the settings test (a setting set to `undefined` is not the same as a missing one). Fixed.
- The first break run left 3 gaps in the Worker's report step. I moved that step into `auto-pause.ts`, tested it, and the breaks are caught.
**Decisions:** D-049 (Proposed). Three open questions: the 15 minute lookback, re-judging quiet streams, and an alert on a failed run.
**Checked:**
- Lint clean (172 files). Typecheck 15 of 15. `pnpm test`: 917 passed in 35 files (897 on `main`, plus 20: 16 for the job and its report, 4 for the setting). `pnpm test:db`: 360 passed (343 plus 17). `pnpm test:workers`: all 8 files pass, 15 of them new tests in the pipeline Worker.
- **Test strength:** 48 deliberate breaks. 47 caught. 1 changes nothing (the account check in a join that a unique ID already covers).
- **Not checked:** a real run in Cloudflare.

**Labels (Mridu's instruction, D-050):** the "Test change check" failed on PR 53, as I had said it would. Mridu answered "you add the labels now and in future". I created the three labels (`approved-test-change`, `approved-migration-edit`, `destructive-migration`), added `approved-test-change` to PR 53, and the check passed. I did not add `destructive-migration` to anything, because `CLAUDE.md` says only Mridu does. `CLAUDE.md` rule 7 said the opposite for the other two, so I asked. Mridu answered "Yes, change it", and rule 7 now says the agent adds `approved-test-change` and `approved-migration-edit` itself, with the limits in D-050. The comments in `migration-edit.yml` and `test-change.yml` and `docs/DEPLOYMENT.md` were updated to match (comments only).

**Not done:** telling an owner or admin when a stream pauses (D-018 item 3), lifting a pause and counting from the lift (D-018 item 11), an alert when the job fails, turning an SES account block into a pause.

**Status:** Complete. **Before the first deploy, Mridu must add `AUTO_PAUSE_LOOKBACK_MS` in the Cloudflare settings of `altsend-pipeline`.** Without it the auto-pause job fails on every run and no stream is judged.

---

## Session 50: The tests folder type-check (branch `ci/tests-typecheck`)

**Date:** 2026-12-24
**Scope:** Mridu asked for "the tests folder type-check" (D-046, question 3). No question was needed: it has one clear reading, and no new package was needed.
**Done:**
- `tests/tsconfig.json` (new): the strict base settings, plus the Node types and the `.ts` import ending. It includes every `.ts` file in the folder.
- Root `package.json`: a new script `typecheck:tests`, and `typecheck` now runs it after the packages. The CI job already runs `pnpm typecheck`, so **no workflow file changed**.
- 12 new tests (`tests/deploy/tests-typecheck.test.ts`): 5 read the wiring, 7 run the real compiler on small sample files. D-048.

**Packages:** none. **Actions:** none. **Workflow files:** none changed.
**Found on the way:** nothing broke. The 9 existing files in `tests/deploy` were already type-clean.
**Decisions:** D-048 (Proposed). One open question: type-checking the other scripts (I recommend no).
**Checked:**
- `pnpm typecheck` (as CI runs it) passes. Lint clean (167 files). `actionlint` clean. `pnpm test`: 897 passed in 34 files (885 on `main`, plus 12 new). I did not run `test:db` or `test:workers`, because nothing they use changed.
- **Test strength:** 22 deliberate breaks. 21 were caught at once. 1 got through, and it was my mistake (a setting in a place where TypeScript ignores it). The real version was caught. No old test changed.
- **Not checked:** a run of the new step in CI on GitHub.

**Not done:** a cache for the step, and a type-check for Workers tests under `tests/` (none exist). Making the three PR checks required (only Mridu can).

**Status:** Complete.

---

## Session 49: The workflow file delete check (branch `ci/workflow-delete-check`)

**Date:** 2026-12-24
**Scope:** Mridu asked for "the workflow file delete check" (D-046, question 2). I read it as: a pull request that deletes or renames a workflow file needs the label `approved-test-change`. I did not ask, because it has one clear reading. The one choice (any workflow file, not only the ones that run tests) is in D-047 so Mridu can change it.
**Done:**
- `tests/deploy/test-change-rules.ts`: a deleted, renamed or linked file in `.github/workflows` is now a reason. The stop message in `check-test-changes.ts` now says "tests, test settings or workflow files".
- 7 new tests. One old test lost one line, because it said the opposite (D-047 explains). D-047.
- `docs/DEPLOYMENT.md`: the "test change check" part now lists the new rule.

**Packages:** none. **Actions:** none new. **Workflow files:** none changed.
**A mistake of mine, fixed before the commit:** my first version of one new test had a leftover call and a line that could never fail. I rewrote it plainly before running the breaks.
**Decisions:** D-047 (Proposed). One open question: a label only for workflow files that run the tests (I recommend no).
**Checked:**
- `actionlint` clean. Lint clean (165 files). Typecheck 15 of 15. Hand type-check of the new files clean. `pnpm test`: 885 passed in 33 files (878 on `main`, plus 7 new). I did not run `test:db` or `test:workers`, because nothing they use changed.
- **Test strength:** 35 deliberate breaks. 34 matched. The first run caught 33, and 1 got through (the stop message was not tested). I added a check and it is caught now. No other old test changed.
- **Not checked:** a run on real GitHub.

**Not done:** making the checks required (only Mridu can). The `tests/` type-check in CI (D-046, question 3).

**Status:** Complete. It does not stop a merge until Mridu makes "Test change check" a required check.

---

## Session 48: The test change check (branch `ci/test-change-check`)

**Date:** 2026-12-23
**Scope:** Mridu asked for "the approved-test-change check" (D-043 question 3, D-044 question 2). Mridu chose, from my options, that it covers removed tests and looser settings.
**Done:**
- `.github/workflows/test-change.yml`: one job, "Test change check", on `pull_request_target`. Same safe shape as the two migration checks.
- `tests/deploy/check-test-changes.ts`: the script. `tests/deploy/test-change-rules.ts`: the rules (pure).
- 94 new tests in three files. 30 run the real script in small git repositories. D-046.
- `docs/DEPLOYMENT.md`: a new part, "The test change check".

**Packages:** none. **Actions:** none new.
**A hook blocked me, and I asked.** The guard hook stops the text of a skipped test from being written in any file under `tests/`. It first blocked a comment of mine in the rules file (I reworded it in plain words, which was a fair fix). My tests need that text as sample input. I asked Mridu, and Mridu agreed to build the samples from small parts. The hook is unchanged. This is in D-046 and in the pull request text.
**Found on the way:** `tests/` has no type-check in CI, so the existing tests and my new files are only checked when they run. I type-checked mine by hand with a temporary config (deleted). This is D-046, question 3.
**Decisions:** D-046 (Proposed). Three open questions: make it a required check, the label for a deleted workflow file, and a type-check for `tests/`.
**Checked:**
- `actionlint` clean. Lint clean (165 files). Typecheck 15 of 15. `pnpm test`: 878 passed in 33 files (784 on `main`, plus 94 new). I did not run `test:db` or `test:workers`, because nothing they use changed.
- **Test strength:** 159 deliberate breaks. First run: 147 caught, 12 got through. I added tests for 9 real gaps and removed 2 pieces of code that could never matter. After that: 153 breaks matched, 152 were caught and 1 got through (it changes nothing). No old test changed.
- **Not checked:** a run on real GitHub.

**Not done:** making it a required check (only Mridu can), a check of who added the label, a weaker check that keeps the same counts.

**Status:** Complete. It does not stop a merge until Mridu makes it a required check.

---

## Session 47: Safe file names in the migration check logs (branch `fix/label-check-safe-names`)

**Date:** 2026-12-23
**Scope:** Mridu asked for "the safe file names change" (D-044, question 3). The label check printed migration file names as they were. A name with a new line could add fake lines to the log.
**Done:**
- `shownName` in `packages/db/src/migration-check.ts`. Both migration check scripts use it. The private copy in the edit check is gone.
- A plain ASCII name is shown as it is. Any other name is in quotes, and every character outside printable ASCII is written as a code.
- 9 new tests. D-045.

**Packages:** none. **Actions:** none. **Workflow files:** none changed.
**Found on the way:** my first version used `JSON.stringify` for the quotes, as the edit check did. A new test showed that it leaves the DEL character and the right-to-left override raw inside the quotes. I changed the rule to write every non-ASCII character as a code. That changed the expected text in one old test of the edit check (an accented letter is now `\u00e9`). The new rule is stricter.
**My mistake:** my break script had a missing `/` in a path. Its restore step emptied `migration-check.ts` before it failed to read the backup. I had a good copy from before the breaks, restored it, fixed the script so it reads before it writes, and re-ran all 89 tests and all the breaks. Nothing was lost or committed in that state.
**Decisions:** D-045 (Proposed). One open question: other places that print text from a pull request (I found none).
**Checked:**
- Lint clean (159 files). Typecheck 15 of 15. `pnpm test`: 784 passed in 30 files (775 on `main`, plus 9 new). I did not run `test:db` or `test:workers`, because nothing they use changed.
- **Test strength:** 21 deliberate breaks. 19 failed a test at once. 2 survived, and both change nothing (the path there is a fixed plain text).
- **Not checked:** a run on real GitHub.

**Status:** Complete.

---

## Session 46: The migration edit check (branch `ci/migration-edit-check`)

**Date:** 2026-12-23
**Scope:** Mridu chose "the migration edit check" as the next piece, and answered one question with my recommendation: a label, `approved-migration-edit`, lets a pull request through. I built it on its own from `main`. The label check pull request (Session 45) was merged while I worked.
**Done:**
- `.github/workflows/migration-edit.yml`: one job, "Migration edit check", on `pull_request_target`. Same safe shape as the label check.
- `packages/db/src/check-migration-edits.ts`: the script. A changed, deleted, renamed or linked file in `packages/db/migrations` that is already in the base is a problem. The list file may only grow at the end.
- `journalProblems` in `packages/db/src/migration-check.ts`: the rule for the list file.
- 57 new tests in three files. 26 run the real script in small git repositories.
- `docs/DEPLOYMENT.md`: a new part, "The migration edit check". D-044.

**Packages:** none. **Actions:** none new.
**Guard notes:** the guard asks about the workflow path, as it should. I wrote the break script with the file tool. I made one wrong parameter name in two edit calls. I read the file each time to check the result, and it was right.
**Found on the way:** the label check pull request (Session 45) was merged while I worked, and its docs conflicted with mine (the same lines at the top of three docs and the end of one). I merged `main` into my branch (no rebase, no force-push) and kept both entries, newest first.
**Decisions:** D-044 (Proposed). Three open questions: make it a required check, the same check for `approved-test-change`, and safe printing of file names in the label check script.
**Checked:**
- `actionlint` clean. Lint clean (159 files). Typecheck 15 of 15. `pnpm test`: 775 passed in 30 files, after `main` was merged in (718 on `main`, plus 57 new). I did not run `test:db` or `test:workers` again, because nothing that they use changed.
- **Test strength:** 85 deliberate breaks. 82 failed a test at once. 3 survived: a file replaced by a link (a real gap, new test), a line that could never run (removed), and git run through a shell (a source test). After that, all 84 remaining breaks failed a test.
- No old test changed.
- **Not checked:** a run on real GitHub, and `drizzle-kit generate` end to end.

**Not done:** making it a required check (only Mridu can), the `approved-test-change` check, safe printing in the label check script.

**Status:** Complete. It does not stop a merge until Mridu makes it a required check.

---

## Session 45: The migration label check (branch `ci/migration-label-check`)

**Date:** 2026-12-23
**Scope:** Mridu chose "the label check" as the next piece, and answered one question with my recommendation: only check that the label is there, not who added it.
**Done:**
- `.github/workflows/migration-label.yml`: one job, "Migration label check", on `pull_request_target`. It reads the pull request's migration files with `git show` and runs none of them. No secret, no install, read-only rights, no path filter.
- `packages/db/src/check-migration-label.ts`: the script. It uses `findDestructive` from the database job, so the two use one rule. It compares with the merge base and prints only file names and rule names.
- 35 new tests in two files. 17 run the real script in small git repositories. 18 guard the workflow file.
- `docs/DEPLOYMENT.md`: a new part, "The migration label check", with the setup that only Mridu can do (make it a required check). D-043. D-042 question 2 marked as answered.

**Packages:** none. **Actions:** none new.
**Guard notes:** the guard asks about the workflow path, as it should. I wrote the break script with the file tool.
**Found on the way:** with `pull_request_target`, the new workflow does not check its own pull request, because GitHub uses the workflow from `main`. A required check that has a path filter would stay pending on other pull requests, so there is none. My first tests did not notice a switch to a two-dot compare, which blames a pull request for a file that only `main` changed. I added a test for it.
**Decisions:** D-043 (Proposed). Three open questions: make it a required check, a check for edits to a migration that already ran, and the same check for `approved-test-change`.
**Checked:**
- `actionlint` clean. Lint and typecheck clean. All test groups pass (numbers in the PR text).
- **Test strength:** 60 deliberate breaks. 56 failed a test at once. 4 survived or did not match: 3 real gaps (the merge base compare, other files in the migrations folder, `.sql` files elsewhere in `packages/db`), and one break text that did not match the formatted code. I added tests and fixed the text. Then all 60 failed a test.
- No old test changed.
- **Not checked:** a run on real GitHub (the event, the fetch of the pull request commits, the required check).

**Not done:** making it a required check (only Mridu can), a check of who added the label, a check for edits to a migration that already ran, the `approved-test-change` check.

**Status:** Complete. It does not stop a merge until Mridu makes it a required check.

---

## Session 44: The CI job that updates the live database (branch `ci/production-database-job`)

**Date:** 2026-12-23
**Scope:** Mridu chose "production database job" as the next piece, and answered two questions with my recommendations: wait for approval, and stop on migrations that delete or change data (only a manual start can allow them).
**Done:**
- `.github/workflows/database.yml`: a `review` job (no secret) that shows the new SQL, and a `migrate` job that waits for approval in the `database-production` environment, lists what is pending, applies it and checks that nothing is pending.
- `packages/db/src/migration-check.ts` (what is pending, what counts as data-deleting) and `packages/db/src/pending-migrations.ts` (the script). New scripts `db:pending` and `db:migrate:production`, in `packages/db` and at the root.
- 67 new tests in three files, one of which runs the real script against a real database, and one of which runs the review step in a git repository.
- `docs/DEPLOYMENT.md`: a new part, "Updating the live database", with setup steps, the flow for data-deleting migrations, failures and risks. D-042.

**Packages:** none. **Actions:** none new.
**Guard notes:** the guard blocked one command of mine that had the word for deleting a table in it (a search over the migrations). I did not work around it. I used the search tool instead. The guard asks about the workflow path, as it should. I wrote the break script with the file tool.
**Found on the way:** the update runs all pending migrations in one transaction. A failed migration leaves the database as it was (I checked this on a throwaway database). A tool error from `head` closing a pipe looked like a crash of my script. It was not.
**Decisions:** D-042 (Proposed). Four open questions: the order of a migration and its code, a label check on pull requests, a database user with fewer rights, and the database host.
**Checked:**
- A full rehearsal on an empty throwaway database. `actionlint` clean. Lint and typecheck clean. `pnpm test` 683 passed. `pnpm test:db` 343 passed. Workers tests 79 passed. I stopped the throwaway database.
- **Test strength:** 67 deliberate breaks. 63 failed a test at once. 4 survived: 3 were real gaps, and I added tests (all 3 now fail). One gives the same result as the original, so no test can tell.
- No old test changed.
- **Not checked:** a run on real GitHub, and a real Neon database.

**Not done:** the pull request check for the `destructive-migration` label, a backup before an update, a separate database user for the Workers, the public address of `edge` and `api`.

**Status:** Complete. It stays off until Mridu does the setup and sets `DATABASE_ENABLED`.

---

## Session 43: The Hyperdrive binding (branch `feat/hyperdrive-binding`)

**Date:** 2026-12-23
**Scope:** Mridu chose "Hyperdrive binding" as the next piece. I asked how to handle the ID from Cloudflare, and Mridu chose my recommendation: a placeholder now, the real ID later.
**Done:**
- `apps/api/wrangler.jsonc` and `apps/pipeline/wrangler.jsonc`: a `hyperdrive` binding named `HYPERDRIVE`, with an all-zero placeholder ID and the local address from `compose.yaml`. None in `edge`.
- `.github/workflows/deploy.yml`: a first step in the deploy job that stops while a placeholder ID is in either config.
- `apps/api/vitest.config.ts` and `apps/pipeline/vitest.config.ts`: a warning when `DATABASE_URL` is missing, and new comments.
- Two comments in `apps/api/src/index.ts` and `apps/pipeline/src/index.ts` that had become wrong.
- `tests/deploy/deploy-workflow.test.ts`: 15 new tests. One of them runs the step's script on sample files.
- `docs/DEPLOYMENT.md` step 5 rewritten: make the Hyperdrive config with caching off, then put its ID in two files. D-041.

**Packages:** none.
**Guard notes:** the guard asked about the `.github/workflows` path and the `vitest.config.ts` files, as it should. I wrote the break script with the file tool, because it holds the deploy command. I ran only dry runs.
**Found on the way:** once a binding is in the config, the Workers test runner will not start without a local database address. I added `localConnectionString`. The side effect is that the tests' own "DATABASE_URL is not set" message can no longer run. The two test configs print it as a warning now. That old check is dead code in four test files, and I left it in place.
**Decisions:** D-041 (Proposed). It answers D-032, question 1. Two open questions: the real ID, and what comes next.
**Checked:**
- Dry runs of `api` and `pipeline` build. Lint and typecheck: clean. `actionlint`: no problems.
- `pnpm test`: 626 passed. The Workers tests with a real throwaway database: 79 passed. I stopped that database.
- **Test strength:** 18 deliberate breaks. All 18 failed a test. None survived.
- No old test changed. One Biome note in my new test was fixed.
- **Not checked:** a real deploy, a real Hyperdrive config, and whether caching is off in Cloudflare.

**Not done:** the real ID, the production database job, the public address of `edge` and `api`.

**Status:** Complete. The placeholder is on purpose, and the deploy job stops while it is there.

---

## Session 42: The CI job that deploys the Workers (branch `ci/deploy-workers`)

**Date:** 2026-12-23
**Scope:** Mridu chose "Workers deploy job" as the next piece. Mridu answered two questions with my recommendations: deploy right after a merge, and keep the production database out of this job.
**Done:**
- `.github/workflows/deploy.yml`: `build` (a dry run of the three Workers, no secret) and `deploy` (only after a merge to `main`, once `DEPLOY_ENABLED` is `true`).
- The three `wrangler.jsonc` files: `workers_dev` and `preview_urls` closed, and `keep_vars` on. I found both problems while I read Cloudflare's docs. Without the first, a first deploy gives every Worker a public `workers.dev` address. Without the second, every deploy would remove the plain settings that Mridu types in by hand.
- `docs/DEPLOYMENT.md`: a new part, "Deploying the Workers", with the setup by hand.
- `tests/deploy/deploy-workflow.test.ts`: 28 tests. D-040. The repo map in `CLAUDE.md` gets `deploy` in the `tests/` line, as its own rule asks.

**Packages:** none. The job runs `pnpm exec wrangler deploy`, and Wrangler was already approved. No new GitHub action.
**Guard notes:** the guard asked about the `.github/workflows` path, as it should. I wrote the files that hold the deploy command with the file tool, because the guard blocks that command in shell text. I ran only dry runs.
**Decisions:** D-040 (Proposed), with three open questions: whether "no button" stays right, the domains for `api` and `edge`, and the Hyperdrive binding as the next piece.
**Checked:**
- A dry run of each Worker builds. `actionlint`: no problems.
- Lint, typecheck: clean. `pnpm test`: 611 passed. The Workers tests with a real throwaway database: 79 passed. I stopped that database.
- **Test strength:** 44 deliberate breaks (38 of the workflow, 6 of the configs). All 44 failed a test. None survived.
- No old test changed. Two of my own new test patterns were wrong at first and I fixed them. Both were faults in the test, not in the workflow.
- **Not checked:** a run in GitHub (`build` runs first on this PR), a real deploy to Cloudflare, and the rights of the Cloudflare token (a first draft).

**Not done:** the setup by hand, the production database job, the public address of `edge` and `api`, alerts.

**Status:** Complete.

---

## Session 41: The CI job for infra (branch `ci/infra-workflow`)

**Date:** 2026-12-23
**Scope:** Mridu chose "CI job for infra" as the next piece. Mridu then answered three questions with my recommendations: add two official helpers, a short-lived AWS login, and apply only after approval.
**Done:**
- `.github/workflows/infra.yml`: `check` (no secret), `plan` (read-only) and `apply` (only on a push to `main`, with a required reviewer). `plan` and `apply` stay off until `INFRA_ENABLED` is `true`.
- `docs/DEPLOYMENT.md` (new): every step that Mridu must do by hand (the R2 bucket and keys, the AWS identity provider and roles with trust policies and a first draft of the permissions, the GitHub environments, secrets and variables), and the first run.
- `infra/workflow.test.ts`: 22 tests of the workflow's safety rules. D-039. `infra/README.md` and the roadmap.

**Packages:** two new GitHub Actions, approved by Mridu: `opentofu/setup-opentofu` v2.0.2 and `aws-actions/configure-aws-credentials` v6.3.3, each pinned to a full commit. No JavaScript packages. I installed `actionlint` in my scratch folder to check the workflow. It is not part of the repo.
**Guard notes:** the guard asked about the `.github/workflows` path, as it should. It also blocked two of my shell commands because my text held the words "tofu apply". I ran no apply. I wrote that text with the file tool instead.
**Decisions:** D-039 (Proposed), with three open questions: the reviewer, the deploy job for the Workers as the next piece, and the setup by hand.
**Checked:**
- `actionlint`: no problems. The backend-file step ran on this machine with made-up values, and OpenTofu accepted the file.
- `pnpm test`, lint and typecheck: see the PR. `tofu fmt`, `validate`, `test`: clean.
- **Test strength:** 34 deliberate breaks of the workflow. All 34 failed a test. None survived.
- No old test changed.
- **Not checked:** a run in GitHub (`check` runs first on this PR), a run of `plan` or `apply` (they need Mridu's setup), and the role permissions (a draft, untested).

**Not done:** the setup by hand, the deploy job for the Workers, alerts.

**Status:** Complete.

---

## Session 40: Where OpenTofu keeps its state (branch `feat/infra-state-r2`)

**Date:** 2026-12-23
**Scope:** Mridu answered D-038 question 1 with "Private S3 bucket", then asked whether the app is built for AWS or Cloudflare. Mridu then chose R2 in Cloudflare and said "yes" to adding the setting.
**Done:**
- `infra/versions.tf`: the `backend "s3"` block with the fixed R2 settings, and `required_version` raised to `>= 1.10.0` (the first version with `use_lockfile`).
- `infra/backend.hcl.example`: made-up bucket, key and endpoint. `.gitignore` now ignores `backend.hcl`.
- `infra/backend.test.ts`: 4 tests that check every setting of the block by exact name and value. I found with a fake S3 server on my machine that OpenTofu ignores a misspelled name in the block, so a typo would turn the state lock off with no error.
- `infra/README.md`: the state, the keys and the startup command. D-038: a "The state" section, question 1 marked settled, and the CI question now names the two sets of secrets. Roadmap row updated.

**Packages:** none.
**Decisions:** D-038 question 1 settled: a private R2 bucket. Mridu's question showed that I had suggested S3 without explaining the choice. I should have said first that the app runs on Cloudflare.
**Checked:**
- `pnpm lint`, `pnpm typecheck`: clean. `pnpm test`: 561 passed (4 are new). `tofu fmt`, `tofu validate`: clean. `tofu test`: 14 passed.
- OpenTofu accepts the settings and reaches the network step (the fake account address gave a network error, not a settings error).
- With a fake S3 server: with the setting right, OpenTofu writes a lock file with `If-None-Match: *` and deletes it after. With the name misspelled, it takes no lock.
- **Test strength:** 12 deliberate breaks of the `backend` block (a typo, lock off, a setting removed, path style off, the checksum check on, region changed, a bucket hard-coded, `encrypt` added, an old version allowed twice, the backend type changed). All 12 failed a test.
- No old test changed. The JavaScript apps did not change.
- **Not checked:** a real R2 bucket. I have no Cloudflare keys here. R2 is not the same as my fake server. I did not run CI-only commands.

**Not done:** the R2 bucket and its keys (made by hand), the CI job, the edge Worker address.

**Status:** Complete.

---

## Session 39: The AWS setup for SES events (branch `feat/ses-events-infra`)

**Date:** 2026-12-23
**Scope:** Mridu said "Yes, build the infra setup", after PR 40 (the SES event path) was opened.
**Done:**
- `infra/`: OpenTofu for the configuration set, the event destination (delivery, bounce, complaint only), the EventBridge rule, connection and API destination, the role, and the dead-letter queue. Five variables, no defaults. `infra/README.md` and `example.tfvars.example`.
- `.gitignore`: OpenTofu's downloaded files, state and real values files.
- D-038.

**Packages:** none for the JavaScript side. The AWS provider `hashicorp/aws` 6.75.0 is pinned in `infra/versions.tf` with a lock file. OpenTofu is in the stack list, but this is its first provider. Please tell me if you wanted to approve it first. I installed the `tofu` tool in this container to run the checks. It is not part of the repo.
**Guard notes:**
- I wrote the first infra files with shell commands, so the guard did not ask about the `/infra/` path. You had asked for this piece, but you should know it. I wrote the later files with the file tools.
- The guard blocked one shell command because my doc text held the words "tofu apply". No apply was run. I wrote that text with the file tool instead.
**Decisions:** D-038 (Proposed), with three open questions: where the state lives, the edge Worker address, and the CI job as the next piece.
**Checked:**
- `tofu fmt` and `tofu validate`: clean. `tofu test`: 14 passed.
- **Test strength:** 33 deliberate breaks of the setup. All 33 failed a test. None survived.
- No old test changed. The JavaScript checks were not run: nothing in the JavaScript code changed.
- **Not checked:** a real plan or apply (no AWS account here; apply is blocked by design).

**Not done:** the state backend, the CI job, the edge Worker address, alarms, the SES account setup. PR 40 merged first, so I merged `main` into this branch and kept both entries in `docs/DECISIONS.md` and `docs/SESSION_LOG.md`, newest first. I updated the roadmap row.

**Status:** Complete.

---

## Session 38: The SES event path (branch `feat/ses-events-worker`)

**Date:** 2026-12-23
**Scope:** Mridu picked "SES news Worker (Recommended)" as the next piece, after PR 39 merged.
**Done:**
- `apps/edge`: the edge Worker. `POST /ses-events` checks the key (before it reads the body), reads the body with a size limit, reads the SES event with Zod, puts one small job on the queue, and answers at once. Settings: `SES_EVENTS_SECRET` and `SES_EVENTS_MAX_BYTES` (no defaults).
- `packages/core`: `SesEventJob` and `parseSesEventJob` (the job both Workers share), and `recordEmailEventByMessageId` (finds the account from the message ID, then saves the event).
- `apps/pipeline`: the same Worker now reads the SES event queue too, by the name in `SES_EVENTS_QUEUE_NAME`. It needs only the database. A job is acknowledged, dropped or retried as D-037 says.
- `wrangler.jsonc` for both Workers (queue producer, queue consumer with a dead-letter queue, the queue name setting). Root `test:workers` now includes the edge.
- D-037, a glossary row, the roadmap line, a note in D-012.

**Packages:** none new. `apps/edge` uses Zod, Wrangler and the test plugin, at the versions you approved for `apps/api`.
**Decisions:** D-037 (Proposed), with four open questions: an Undetermined bounce (soft), the queue names and numbers, a shared key as the check, and the `infra/` setup as the next piece.
**Checked:**
- `pnpm typecheck`: 15 of 15. `pnpm lint`: clean.
- `pnpm test`: 557. `pnpm test:safeguards`: 50. `pnpm test:db`: 333. `pnpm db:check`: no drift (no migration in this piece).
- `pnpm test:workers`: edge 9, api 17, pipeline 53, exit status 0.
- `wrangler deploy --dry-run` bundles both Workers (edge 778 KiB, pipeline 507 KiB). Nothing was deployed.
- **Test change:** no old test changed. The first version of the routing sent every transactional batch down the SES path when two empty values matched, and 9 old tests failed. I fixed the code, not the tests, and added a test for it.
- **Test strength:** 49 deliberate breaks of the new code. All 49 failed a test at once. None survived.
- Not run, because the scripts do not exist yet: `test:access`, `test:approval`, `size`.

**Not done:** the `infra/` setup (EventBridge, the SES configuration set, the route), the 5-minute auto-pause job, `Reject` and `DeliveryDelay`, a dead-letter queue alert, the Hyperdrive binding. **A real SES event has not been seen.** The AWS pages do not show a full delivery, bounce or complaint event, and do not confirm that our message ID tag comes back. My test events are made up from the documented fields. See D-037, "What I could not confirm".

**Status:** Complete.

---

## Session 37: The sweep for saved emails that no job has reached (branch `feat/sweep-unqueued`)

**Date:** 2026-12-23
**Scope:** Mridu said "Yes, build the sweep". Then Mridu said "Yes, add that" to the sweep also failing claims that nobody finished, so both parts are in this branch and this PR. The branch started from `main` before the API door (PR 38) merged.
**Done:**
- Migration `0011`: `messages.last_queued_at` (nullable) and a partial index for the sweep.
- Migration `0012`: one partial index for the claims that nobody finished.
- `packages/core`: `findStaleQueuedMessages`, `markMessagesQueued` and `failStuckClaims` (marks a claim that nobody finished `failed` with `outcome_unknown`, and writes the activity row).
- `apps/pipeline`: `runSweep` (the claims step runs first), `readSweepConfig` (the age must be larger than both waits, and `STUCK_CLAIM_MIN_AGE_MS` has no default), a `scheduled()` handler, and a Cron Trigger (every 5 minutes). The queue Worker now stamps a message each time it holds its job, so the sweep never adds a second job for a held message.
- D-036, a glossary row, the roadmap line, example values for the three new settings. D-030 now points to D-036 for the stuck claims, and the old "not done" note in `deliver-message.ts` is gone.

**Packages:** none added.
**Decisions:** D-036 (Proposed), with three open questions: the age (15 minutes), the schedule and batch size (5 minutes, 500), and logging. The question about the stuck claims is answered ("Yes, add that").
**Checked:**
- `pnpm typecheck`: 15 of 15. `pnpm lint`: clean.
- `pnpm test`: 352 (23 new in all). `pnpm test:safeguards`: 50. `pnpm test:db`: 326 (32 new in all). `pnpm db:check`: no drift.
- `pnpm test:workers`: 40 (13 new in all), exit status 0. Real Postgres, R2 and the limiter object.
- `wrangler deploy --dry-run` bundles the pipeline Worker (498 KiB, 111 KiB compressed). Nothing was deployed.
- **Test change:** old tests changed in inputs and expected values only (the new setting, the new dependency, `failedStuck` in the result and the log). One Workers test now gives its claimed message a 5-minute claim instead of 40 minutes, because the new step would fail a 40-minute claim. No test was removed, skipped or loosened. Details in D-036.
- **Test strength:** first part, 27 deliberate breaks, all 27 failed a test at once. Part two, 23 breaks: 22 failed at once, 1 survived (the update step without its conditions), and a new race test now catches it. One break was named wrong, so I ran a real order break too.
- Not run, because the scripts do not exist yet: `test:access`, `test:approval`, `size`.

**Not done:** an alert for a large sweep, the marketing queue, the Hyperdrive binding. A slow worker that finishes after its message was failed leaves a `message.sent` activity row after the `message.failed` row (found by reading the code, not changed).

**Status:** Complete. PR 38 (the API door) merged first, so I merged `main` into this branch and kept both entries in `docs/DECISIONS.md` and `docs/SESSION_LOG.md`, newest first. In `docs/ROADMAP.md` I removed the API door from the "Next" list of the send path, because it is done.

---

## Session 36: The API door (branch `feat/api-door`)

**Date:** 2026-12-23
**Scope:** Mridu said "Yes, build the door" after PR 37 (the keys) merged. One route: `POST /v1/emails`.
**Done:**
- `apps/api`: a Hono Worker. It checks the key, reads the body with a size limit, validates it with Zod, saves with `sendTransactionalAs`, puts a two-ID job on the transactional queue, and answers `202`.
- Settings with no defaults (`MAX_REQUEST_BYTES`), `wrangler.jsonc`, a Workers test config. `pnpm test:workers` runs both apps.
- `docs/API.md` (the contract, new), D-035, the roadmap line.

**Packages:** `hono` 5.0.5 and `zod` 4.6.7 (approved earlier), and `wrangler` and `@cloudflare/vitest-plugin` as dev dependencies of `apps/api`, at the same versions as `apps/pipeline`.
**Decisions:** D-035 (Proposed), with four open questions: the size limit, a required `Idempotency-Key`, unknown fields, and a rate limit for each key.
**Checked:**
- `pnpm typecheck`: 15 of 15. `pnpm lint`: clean.
- `pnpm test`: 396 (67 new). `pnpm test:safeguards`: 50. `pnpm test:db`: 294. `pnpm db:check`: no drift.
- `pnpm test:workers`: 44 (17 new), exit status 0. Real Postgres, R2 and core.
- `wrangler deploy --dry-run` bundles the Worker (1,291 KiB, 235 KiB compressed). Nothing was deployed.
- **Test change:** no old test changed.
- **Test strength:** 29 deliberate breaks. 28 failed at once. One survived (the declared-size limit allowed exactly the limit only by luck of the test), so I added a test, and then it failed.
- Not run, because the scripts do not exist yet: `test:access`, `test:approval`, `size`.
- **A slip I fixed:** I overwrote the line `ENV=development` in `apps/api/.dev.vars.example` and put it back.

**Not done:** other routes, a way to make a key, a rate limit for each key, CORS, the Hyperdrive binding, the sweep, request IDs, an OpenAPI file.

**Status:** Complete for this route. A customer cannot use it until there is a way to make a key and the Hyperdrive binding exists.

---

## Session 35: API keys and a checked send (branch `feat/api-keys`)

**Date:** 2026-12-23
**Scope:** Mridu said "Build the API door". The door needs a way to know who is calling, and your own rule says no door may send before that exists. I asked, and Mridu chose: keys first, then the door, with one route (send an email). This PR is the keys.
**Done:**
- Table `api_keys` (migration `0010`, one new table). `packages/db` exports it.
- `packages/core`: `createApiKey`, `authenticateApiKey`, `revokeApiKey`, and `sendTransactionalAs`, the send that checks the caller's scope and takes the account from the caller.
- Five new error codes. A glossary row, the roadmap line, D-034.

**Packages:** none added. Secrets and hashes use Web Crypto.
**Decisions:** D-034 (Proposed), with three open questions: how the first customer key is made, the `sk_` format, and one scope for now.
**Checked:**
- `pnpm typecheck`: 15 of 15. `pnpm lint`: clean.
- `pnpm test`: 329 (5 new). `pnpm test:safeguards`: 50. `pnpm test:db`: 294 (23 new). `pnpm db:check`: no drift. `pnpm test:workers`: 27, exit status 0.
- **Test change:** no old test changed.
- **Test strength:** 21 deliberate breaks, all 21 failed a test at once.
- Not run, because the scripts do not exist yet: `test:access`, `test:approval`, `size`.

**Not done:** the door itself (next PR), a way to make a key in production, key limits, the approval mode and the kill switch, a last-used time, and the move of the other core functions to a caller.

**Status:** Complete for the keys. Nothing calls them yet, so customers see no change.

---

## Session 34: A refused SES key holds the message (branch `fix/ses-auth-hold-and-retry`)

**Date:** 2026-12-22
**Scope:** Mridu answered "Hold and retry" to the question in D-032: when SES refuses our own key, keep the message and try again, instead of failing it. This branch starts from `main`, so it does not include the queue Worker (PR 35).
**Done:**
- `deliverMessage` now answers `retry` with the reason `ses_auth` for a refused key, gives the claim back and leaves the message `queued`. `ses_auth` is no longer a failure code.
- A small function `releaseClaim` is shared by the slow-down hold and the new hold.
- D-033, and a note in D-030 where it listed `ses_auth` as a failure.

**Packages:** none added. No migration.
**Decisions:** D-033 (Confirmed). One open question: how long a message may be held before a person is told.
**Checked:**
- `pnpm typecheck`: 15 of 15. `pnpm lint`: clean.
- `pnpm test`: 249. `pnpm test:safeguards`: 50. `pnpm test:db`: 271 (3 new, and one case left the old list). `pnpm test:workers`: 17, exit status 0. `pnpm db:check`: no drift.
- **Test change, in plain words:** one old test lost `ses_auth` from its list of answers that fail a message. Its assertions are unchanged. Three tests were added.
- **Test strength:** 8 deliberate breaks. 6 failed at once. Two survived. The release ignoring the message status got a new test, and then it failed. The release not checking the account cannot be shown by any test, because message IDs are unique across accounts. I kept the check as the rule asks.
- Not run, because the scripts do not exist yet: `test:access`, `test:approval`, `size`.

**Not done:** an alert for a long hold, a limit on how long a message may be held, and the same rule for marketing.

**Status:** Complete. When PR 35 merges, `docs/DECISIONS.md` and this log will have a small merge conflict at the top (both PRs add an entry there). Keep both entries. D-032 question 2 is answered by D-033.

## Session 33: The queue Worker (branch `feat/queue-worker`)

**Date:** 2026-12-22
**Scope:** Mridu said "Build the queue Worker". I built the `queue()` handler in `apps/pipeline`. It reads jobs from the transactional queue and runs `deliverMessage` with the real database, R2, the send limiter and SES.
**Done:**
- `queue-handler.ts` (the rules for a batch, no runtime imports), `pipeline-settings.ts` (the SES and wait settings, no defaults), and the wiring in `index.ts`.
- `wrangler.jsonc`: the R2 bucket, the queue as producer and consumer, the dead-letter queue, and `nodejs_compat`. `.dev.vars.example` has made-up values for the new settings.
- A held job becomes a new delayed job, so the queue's `max_retries` cannot throw a held message away.
- The CI job "Cloudflare runtime tests" now has a Postgres service and runs the migrations first.
- D-032, a glossary row, the roadmap line, and D-025 item (c).

**Packages:** none added. `apps/pipeline` now links the workspace packages `@altsend/core`, `@altsend/db` and `@altsend/email`. The lockfile change is only those three links.
**Decisions:** D-032 (Proposed), with five open questions: the Hyperdrive config and its ID, a wrong SES key failing every email for good (a risk I found; Mridu answered "Hold and retry", and D-033 built it before this PR merged), the retry numbers, the names, and the sweep.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: no errors.
- `pnpm test`: 324 of 324 (75 new). `pnpm test:safeguards`: 50 of 50. `pnpm test:db`: 269 of 269. `pnpm db:check`: no drift.
- `pnpm test:workers`: 27 of 27, exit status 0 (10 new, one added after PR 36 merged: SES refuses the key, the Worker holds the job with a 5 second delay, and the email is sent once the key works), against a real Postgres, R2 and the limiter object in the real runtime. Only SES is faked.
- `wrangler deploy --dry-run` bundles the Worker (490 KiB, 110 KiB compressed). Nothing was deployed.
- **Test strength:** 29 deliberate breaks. 27 failed a test at once. Two survived: a settings error that showed a bad value, and asking the limiter for the wrong stream (the limiter had exactly as many slots as the marketing cap, so the two looked the same). I fixed both tests, and then both breaks failed.
- Not run, because the scripts do not exist yet: `test:access`, `test:approval`, `size`.

**Not done:** the Hyperdrive binding (it needs an ID), nothing puts a job on the queue yet, the sweep, the marketing queue, and `ses_block` pauses. Six old remote branches still need deleting by hand.

**Status:** Complete for the Worker code. It cannot run in production until the Hyperdrive binding is added.


---

## Session 32: The R2 body write (branch `feat/r2-body-write`)

**Date:** 2026-12-22
**Scope:** Mridu answered "Use R2 for bodies" (D-030 question 1) and then "Yes, build the R2 body write". I waited for PR 33 to merge first, then built it from a clean `main`.
**Done:**
- `packages/core/src/body-store.ts`: the key rule, the saved format, and an adapter for an R2 bucket.
- `sendTransactional(db, input, deps)` now takes a body and writes it to the store inside its transaction, as the last step before the commit. An empty body is refused (`invalid_body`).
- A real-runtime test of the adapter against R2 in `apps/pipeline` (a test bucket set only in `vitest.config.ts`).
- D-031, a glossary row, the roadmap line, and the D-030 answer now says "Built in D-031".

**Packages:** none added.
**Decisions:** D-031 (Proposed), with two open questions: the bucket name and who creates it, and how long a body is kept.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: no errors.
- `pnpm test`: 249 of 249 (41 new for the body store). `pnpm test:safeguards`: 50 of 50. `pnpm test:db`: 269 of 269 (19 new). `pnpm test:workers`: 17 of 17 (5 new, against R2 in the real runtime). `pnpm db:check`: no drift (no table change).
- Old tests: five test files changed their inputs only (a body, and `deps` as the third argument). I checked the diff: no assertion changed.
- **Test strength:** 19 deliberate breaks. 18 failed a test at once. One survived and showed a real problem: the JSON parser's own error quotes part of the saved text, so a body could reach an error. I fixed it (the parse is wrapped), added tests for all three ways a saved body can be bad, and both breaks now fail.
- Not run, because the scripts do not exist yet: `test:access`, `test:approval`, `size`.

**Not done:** the R2 binding in `wrangler.jsonc`, the Worker `queue()` handler, a body size limit, checking the whole email at accept time, cleaning up old bodies. Six old remote branches still need deleting by hand.

**Status:** Complete for the body write

---

## Session 31: The queue job for one transactional email (branch `feat/send-queue-job`)

**Date:** 2026-12-22
**Scope:** Mridu said "Build the queue job and SES call". I built the job logic in `packages/core`. The Worker that runs it from the queue waits for four answers (D-030).
**Done:**
- `deliverMessage` in `packages/core`: reads a queued message, runs the checks, asks the send limiter, claims the message, calls SES, and records the answer.
- Migration `0009`: four nullable columns on `messages` (`sending_started_at`, `sent_at`, `ses_message_id`, `failure_code`).
- 49 database tests with fakes for SES, the limiter and the body store.
- D-030, a glossary row, the roadmap line, and D-025 item (c).

**Packages:** none added. `@altsend/core` now depends on `@altsend/email` (already in the repo).
**Decisions:** D-030 (Proposed), with four open questions: where the body is kept, what to do when we cannot tell if SES took an email, the two wait times, and a sweep for stuck claims.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: no errors.
- `pnpm test`: 208 of 208. `pnpm test:safeguards`: 50 of 50. `pnpm test:workers`: 12 of 12. `pnpm test:db`: 250 of 250, 49 of them new. `pnpm db:check`: no drift.
- **Test strength:** 27 deliberate breaks. 26 failed a test the first time. One survived: `failBeforeSend` ignoring another worker's claim. I added a test for it (a worker claims the message while another waits for the body), and the break then failed it. Final: every break fails at least 1 test.
- Not run, because the scripts do not exist yet: `test:access`, `test:approval`, `size`.

**Not done:** the Worker `queue()` handler and its bindings, the body store, putting a message on the queue, a sweep for stuck claims, and `ses_block` pauses. Six old remote branches still need deleting by hand.

**Status:** Complete for the job logic

---

## Session 30: The send limiter Durable Object (branch `feat/send-limiter-durable-object`)

**Date:** 2026-12-22
**Scope:** Mridu said "Start Cloudflare side". The first piece is the send limiter, the gate that every SES call must pass.
**Done:**
- `SendLimiter` Durable Object in `apps/pipeline`, its settings reader, `wrangler.jsonc`, and the tests in the real Cloudflare runtime.
- `pnpm test:workers`, a new CI job for it, and `.gitignore` for the generated types file.
- D-029, a glossary row, the roadmap line, and D-025 item (c) now says the limiter is done.

**Packages:** `wrangler` 4.176.2 and `@cloudflare/vitest-plugin` 1.13.2, exact, only in `apps/pipeline`. Mridu approved the test package by its old name. I installed it, and pnpm warned that it is retired and wants Vitest 4. I stopped, removed it (restored the lockfile), and asked again. Mridu approved the new name.
**Decisions:** D-029 (Proposed), with two open questions about where the numbers live and what they are.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: no errors.
- `pnpm test`: 208 of 208 pass, 47 of them new (the settings text rules). `pnpm test:workers`: 12 of 12 pass in the real runtime, exit status 0.
- `pnpm test:safeguards`: 50 of 50 pass.
- Not run in this session: `pnpm test:db` and `pnpm db:check`, because no table or database code changed. CI runs the database job.
- **Test strength:** 11 deliberate breaks, each failed at least 1 test: no stream check, state never saved, state saved on a held send, a wait between reading and saving (3 tests failed, so the 20-at-once test works), saved state ignored, every send treated as marketing, every send treated as transactional, retry time always 0, a missing cap treated as none, any `Number()` text accepted, and the range check skipped. I restored every break.
- `wrangler deploy --dry-run` bundles the Worker (4.5 KiB, it includes the `safeguards` code). I did not deploy.
- Not run, because the scripts do not exist yet: `test:access`, `test:approval`, `size`.

**Not done:** Nothing calls the limiter yet. No per-account cap, no real numbers, no warm-up schedule. Six old remote branches still need deleting by hand.

**Status:** Complete

---

## Session 29: Recording the answer about the starting list (branch `docs/record-starting-list-answer`)

**Date:** 2026-12-22
**Scope:** Mridu answered "List is fine" to question 2 of D-027. I waited for PR 30 to merge, because it changed the same lines. This records the answer. It is docs only.
**Done:** D-027 is now Confirmed, and question 2 says "Answered: yes". The "Still open" line in D-028 no longer lists the starting list.
**Decisions:** None new. This only records an answer.
**Checked:** Docs only, so I ran no tests. `pnpm lint`: no errors. Biome skips Markdown (D-025).
**Not done:** Nothing edits the free-mailbox list from a screen or the API. Six old remote branches still need deleting by hand.

**Status:** Complete

---

## Session 28: The send functions read the free-mailbox list themselves (branch `feat/send-reads-free-mailbox-list`)

**Date:** 2026-12-22
**Scope:** Mridu said "Yes, separate PR" to question 1 of D-027. PR 29 had to merge first, because this change builds on its loader. I waited for it, then started from an up-to-date `main`.
**Done:**
- `sendTransactional(db, input)` and `createSenderIdentity(db, input)` no longer take a list. Each calls `loadSenderDomainConfig(db)` after the input checks pass. An empty table throws.
- Test helper `withEmptyFreeMailboxList` (`packages/core/src/test-support.ts`). `@altsend/db` also exports `sql` now (no new package).
- D-028, the roadmap line, and D-027 now says the question is answered and built.

**Decisions:** D-028 (Proposed). D-027 question 2 (the starting list of 34 sites) is still open.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: no errors.
- `pnpm test`: 161 of 161. `pnpm test:safeguards`: 50 of 50.
- `pnpm test:db`: 201 of 201 (6 new) on a throwaway Postgres 16 with all nine migrations applied from nothing. The table still had 34 rows afterwards. `pnpm db:check`: no drift.
- **Old tests:** six test files lost the `config` argument in their calls. No `expect` line was removed or changed. One type position changed (`[2]` to `[1]`). The loader test's empty-list block moved into the new helper, with the same assertions.
- **Test strength:** six code breaks (each function: the table ignored, the loader error swallowed with an empty list used, the list kept from the first call). Each failed at least 1 test, and the list kept its 34 rows every time. A seventh break removed the helper's rollback: the list ended at 0 rows and a test failed. I restored every break and rebuilt the database.
- **Race check:** with two database sessions, I showed that without the table lock a parallel insert shows up in the middle of the empty-list test (the test sees 1 row, not 0), and that with the lock it waits and the test sees 0.
- Not run, because the scripts do not exist yet: `test:workers`, `test:access`, `test:approval`, `size`.

**Not done:** nothing edits the free-mailbox list from a screen or the API. The comment above `createSenderIdentity` still says `sendTransactional` takes only a plain `from` address. That has been wrong since D-021, and I left it alone because it is not part of this change. Six old remote branches still need deleting by hand.

**Status:** Complete

---

## Session 27: The free-mailbox list in a settings table (branch `feat/free-mailbox-table`)

**Date:** 2026-12-22
**Scope:** Mridu said "Move the free-mailbox list into a settings table". This builds item 14 of D-025.
**Done:**
- New table `free_mailbox_domains` (`fmd_` IDs, added to `CLAUDE.md`), with migration `0008`. It is additive: one table. I read the generated SQL, then added the starting list of 34 sites to the same file (the guard allowed the edit).
- `loadSenderDomainConfig(db)` in `packages/core`. It reads the table and gives back the list in the shape the send functions already take. An empty table throws.
- D-027, a glossary row, the roadmap line, and D-025 item 14 now says "Built".

**Decisions:** D-027, with two open questions. The table design and the starting list are Proposed.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: no errors.
- `pnpm test`: 161 of 161 pass. `pnpm test:safeguards`: 50 of 50 pass.
- `pnpm test:db`: 195 of 195 pass, 8 of them new, on a throwaway Postgres 16 with all nine migrations applied from nothing (34 rows, every ID the right length). The cluster was removed afterwards. `pnpm db:check`: no drift.
- **A break found a flaw in my own test.** My first "empty list throws" test emptied the table inside a transaction. When I broke the loader so it no longer threw, the transaction committed and wiped the list. I rewrote the test so that it always rolls back, rebuilt the database, and showed that after each break the table still has 34 rows.
- Test strength: four code breaks (an empty list does not throw, only 10 rows read, the answer kept from the first call, the list always empty) and five database breaks, made with a scratch copy of the migration and a scratch database (the lower-case check removed, the unique rule removed, a starting row missing, a bad ID shape, no starting rows). Each failed at least 1 test. I restored all of them.
- **The guard blocked one command** that had destructive SQL text in it. I did not work around it. I used the scratch copy method instead.
- No old test changed. `schema.db.test.ts` gained 30 lines and lost none.
- Not run: `test:workers`, `test:access`, `test:approval`, `size`. They do not exist yet.

**Not done:** `sendTransactional` and `createSenderIdentity` still take the list as a parameter, so a caller must call the loader first (D-027 question 1). No screen or API edits the list. Six old remote branches still need deleting by hand.

**Status:** Complete

---

## Session 26: Changing the unsubscribe secret without breaking old links (branch `feat/unsubscribe-secret-list`)

**Date:** 2026-12-22
**Scope:** Mridu said "Let the unsubscribe secret change without breaking old links". This builds item 1 of D-025.
**Done:**
- `UnsubscribeConfig` has a new optional `previousSecrets` list. New links are signed with `secret`. Reading tries `secret` first, then each old secret.
- Each old secret must be 32 characters or more. A short one throws at start-up, in both the builder and the reader, and the message never holds the secret.
- D-026, the roadmap line, and D-025 item 1 now says "Built".

**Decisions:** D-026, with one open question (a limit on the list size). The setting name is Proposed.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: no errors.
- `pnpm test`: 161 of 161 pass, 9 of them new. `pnpm test:safeguards`: 50 of 50 pass.
- `pnpm test:db`: 187 of 187 pass on a throwaway Postgres 16 that was removed afterwards. `pnpm db:check`: no drift. (No schema change this session.)
- Test strength: eight deliberate breaks, each failed at least 1 test: the reader ignoring old secrets, the reader trying only the first old secret, the builder signing with an old secret, an old secret always trusted, old secrets not length-checked, the error holding the secret, the reader skipping the newest secret, and the builder not checking the old list. I restored all eight.
- No old test changed. The test file gained 99 lines and lost none. All 84 older email tests passed before I added any new one.
- Not run: `test:workers`, `test:access`, `test:approval`, `size`. They do not exist yet.

**Not done:** Loading `baseUrl`, `secret` and `previousSecrets` from an environment (no app exists). The free-mailbox settings table and the Cloudflare side are still next. Six old remote branches still need deleting by hand.

**Status:** Complete

---

## Session 25: Recording the third round of answers (branch `docs/record-third-answers`)

**Date:** 2026-12-22
**Scope:** Mridu said: "ask the pending questions as prompts with your recos and get done with all pending decision and use non tech jargon free lang in the questions". This session built nothing. It asked 17 questions in plain words, in five rounds, and recorded the answers.
**Done:**
- Read every open question in D-002 to D-024 and sorted out which ones D-016 and D-018 had already closed. 17 were still open.
- Asked all 17 with a recommendation. Mridu took the recommendation every time.
- D-025 holds the answers. For each one it says "Built" or "Not built". D-002 is now Confirmed.

**Decisions:** D-025 (Confirmed).
**Checked:** This is a docs-only change. `pnpm lint` and `pnpm typecheck` pass. No code and no test changed.

**Not done:** None of the "Not built" items in D-025. Seven old remote branches still need deleting by hand.

**Next:** (a) The unsubscribe link secret list. (b) The free-mailbox settings table. (c) The Cloudflare side, which needs Hono, Zod and Wrangler.

**Status:** Complete

---

## Session 24: The unsubscribe link and the marketing guard (branch `feat/unsubscribe-link`)

**Date:** 2026-12-22
**Scope:** Mridu said "Build the unsubscribe link and marketing headers". This builds item 10 of D-018. The two headers already existed, so the work was the link and the rule that a marketing email cannot go without one.
**Done:**
- `packages/email/src/unsubscribe.ts`: `buildUnsubscribeLink` and `readUnsubscribeToken`. The link is built from config and signed with HMAC-SHA256. No new package.
- `buildRawMime` needs a `stream`. A marketing email with no link is refused (`missing_unsubscribe`).
- D-024, a glossary row, the roadmap line.

**Decisions:** D-024, with three open questions. The link format and the signing are Proposed.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: no errors.
- `pnpm test`: 152 of 152 pass, 27 of them new. `pnpm test:safeguards`: 50 of 50 pass.
- `pnpm test:db`: 187 of 187 pass on a throwaway Postgres 16 that was removed afterwards. `pnpm db:check`: no drift. (No schema change this session.)
- A new test found a real gap before I broke anything: two spellings of a signature decoded to the same bytes. I fixed the code, not the test.
- Test strength: twelve deliberate breaks, each failed at least 1 test: a reader that accepts any signature, a signature that ignores the message ID, no `unsubscribe:` prefix (only the independent HMAC test caught this), more than one spelling accepted, http allowed, a secret limit of 16, a slash at the end kept, the wrong secret on reading, no message ID check on building, marketing needing no link, only the exact word `marketing` needing a link, and every email needing a link. I restored all twelve.
- Independent check: a test calculates the signature with Node's own crypto library and compares it with ours.
- **Two old test files changed, by one line each:** the base input in `mime.test.ts` and in `ses.test.ts` now says `stream: "transactional"`, because the field is now required. No assertion changed.
- Not run: `test:workers`, `test:access`, `test:approval`, `size`. They do not exist yet.

**Not done:** The route that receives the link (needs Hono). The queue job that builds a marketing email. Changing the secret without breaking old links (D-024 question 1). Six old remote branches still need deleting by hand.

**Status:** Complete

---

## Session 23: Refuse text-direction characters in a from name (branch `fix/refuse-bidi-in-from-name`)

**Date:** 2026-12-22
**Scope:** Mridu said "Refuse right-to-left override characters in names". This answers question 1 of D-022.
**Done:**
- `createSenderIdentity` and `buildRawMime` both refuse the nine text-direction characters (U+202A to U+202E, U+2066 to U+2069) with `invalid_from_name`. I refused the whole group, not only U+202E (see D-023).
- Arabic letters, Hebrew letters and the plain left and right marks stay allowed, and tests prove it.
- The error text in both places names the new rule.
- D-023.

**Decisions:** D-023, with two open questions. The character list is Proposed.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: no errors.
- `pnpm test`: 125 of 125 pass, 2 of them new. `pnpm test:safeguards`: 50 of 50 pass.
- `pnpm test:db`: 187 of 187 pass, 14 of them new, on a throwaway Postgres 16 that was removed afterwards. `pnpm db:check`: no drift. (No schema change this session.)
- Test strength: nine deliberate breaks, each failed at least 1 test. In core: no direction characters refused, only U+202E refused, the isolates missed, the plain marks refused too, Arabic letters refused too. In the builder: no direction characters refused, only U+202E refused, the embeddings missed, the plain marks refused too. I restored all nine.
- Independent check: emails with an Arabic name, a Hebrew name and a name with the plain marks, read with Python's mail parser, gave back the exact name and one address.
- No old test changed. Two lists of accepted and refused names only gained entries.
- Not run: `test:workers`, `test:access`, `test:approval`, `size`. They do not exist yet.

**Not done:** The subject and other header text are not checked for these characters (D-023 question 2). Six old remote branches still need deleting by hand.

**Status:** Complete

---

## Session 22: From name in the email builder (branch `feat/mime-display-name`)

**Date:** 2026-12-22
**Scope:** Mridu said "Write the display name in the email builder". This finishes the sender identity work (D-020, D-021).
**Done:**
- `buildRawMime` takes an optional `fromName`. It writes plain words as they are, quotes a name with special characters, and uses encoded words for accents, other scripts, a long name and an encoded-word look-alike.
- A new error code, `invalid_from_name`, for a control character.
- D-022. The existing subject code now shares one helper (`encodeWords`) with the name. The subject output did not change, and its tests did not change.

**Decisions:** D-022, with two open questions. The rule is Proposed.
**Checked:**
- `pnpm typecheck` and `pnpm lint`: no errors.
- `pnpm test`: 123 of 123 pass, 13 of them new. `pnpm test:safeguards`: 50 of 50 pass.
- `pnpm test:db`: 173 of 173 pass on a throwaway Postgres 16 that was removed afterwards. `pnpm db:check`: no drift. (No schema change this session.)
- Test strength: nine deliberate breaks, each failed at least 1 test: a quote and backslash not escaped, the control check removed, an encoded-word look-alike written plain, a long name never encoded, special characters never quoted, no trim, the address on the same line as encoded words, a control check for line breaks only, and a non-English name written raw. I restored all nine.
- One of my new tests first broke lint (a control character in a regex). I rewrote the check without a lint ignore, then proved it still fails when the builder is broken.
- Independent check: eight real emails read with Python's mail parser gave back the exact name, one address and no extra headers.
- No old test changed.
- Not run: `test:workers`, `test:access`, `test:approval`, `size`. They do not exist yet.

**Not done:** Calling the builder from a queue job. Reading a name in a plain `from`. Refusing right-to-left override characters (D-022 question 1). The six old remote branches still need deleting by hand.

**Status:** Complete

---

## Session 21: Send with a sender identity (branch `feat/send-with-sender-identity`)

**Date:** 2026-12-22
**Scope:** Mridu said "Use the sender identity in the send". This also answers question 2 of D-020.
**Done:**
- `sendTransactional` takes `senderId` as well as `from`. Exactly one is required (`invalid_sender`). An unknown or foreign identity gives `sender_not_found`.
- `messages.from_name` (nullable) with migration `0007`. It is additive. I read the SQL.
- D-021.

**Decisions:** D-021, with two open questions.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: no errors.
- `pnpm test`: 110 of 110 pass. `pnpm test:safeguards`: 50 of 50 pass.
- `pnpm test:db`: 173 of 173 pass, 12 of them new, on a throwaway Postgres 16 that was removed afterwards. `pnpm db:check`: no drift.
- Test strength: six deliberate breaks, each failed at least 1 test: the identity skipping the verified check, the identity lookup not scoped to the account, the name not saved, no free mailbox recheck, a send with neither a from nor a sender allowed, and errors always naming `from`. I restored all six.
- One old test file changed, in its cleanup and its imports only: `send-transactional.db.test.ts` deletes pauses and identities. No assertion changed.
- Not run: `test:workers`, `test:access`, `test:approval`, `size`. They do not exist yet.

**Not done:** Writing the display name in the email builder. Reading a name in a plain `from`. The queue and the SES call. The seven old remote branches still need deleting by hand.

**Status:** Complete

---

## Session 20: Sender identities (branch `feat/sender-identities`)

**Date:** 2026-12-22
**Scope:** Item 8 of D-018: the from domain, the from email and the from name. Mridu said "start the next piece", and this was the next piece that needs no new package and no open answer.
**Done:**
- `sender_identities` table and the `snd_` ID prefix, with migration `0006`. It is additive. I read the SQL.
- `createSenderIdentity` in `packages/core` with its checks, and three new error codes: `invalid_from_name`, `sender_not_on_domain`, `sender_exists`.
- Glossary, roadmap, the prefix table in `CLAUDE.md`, and D-020.

**Decisions:** D-020, with three open questions. The design is Proposed.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: no errors.
- `pnpm test`: 110 of 110 pass. `pnpm test:safeguards`: 50 of 50 pass.
- `pnpm test:db`: 161 of 161 pass, 30 of them new, on a throwaway Postgres 16 that was removed afterwards. `pnpm db:check`: no drift.
- Test strength: nine deliberate breaks, each failed at least 1 test: a domain not scoped to the account, no free mailbox check, no check that the email is on the domain, `@` allowed in a name, control characters allowed, no trim, a duplicate not handled, no log entry, and a name limit of 200. I restored all nine.
- One old test file changed, in its cleanup only: `schema.db.test.ts` deletes sender identities before domains. No assertion changed.
- Not run: `test:workers`, `test:access`, `test:approval`, `size`. They do not exist yet.

**Not done:** Using an identity when sending. Writing the display name in the email builder. Changing or removing an identity. Who may call this. The four old remote branches still need deleting by hand.

**Status:** Complete

---

## Session 19: Auto-pause settings and the bounce check (branch `feat/auto-pause-bounce-check`)

**Date:** 2026-12-22
**Scope:** The piece Mridu chose to build next (D-018 items 12 and 14).
**Done:**
- `DEFAULT_AUTO_PAUSE_SAMPLES` in `packages/safeguards`: a minimum of 1,000 for complaints, 200 for bounces, and a bounce window of 500.
- `minBounceSample` is an optional field of the rules. When it is left out, `minSample` is used, as before.
- `checkAutoPause` judges the hard bounce rate of the transactional stream over its latest 500 emails. It refuses a bounce minimum that is bigger than the window.
- `packages/db` also exports `desc`.

**Decisions:** D-019, with two open questions. It replaces the gap noted in D-015.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: no errors.
- `pnpm test`: 110 of 110 pass. `pnpm test:safeguards`: 50 of 50 pass, 6 of them new.
- `pnpm test:db`: 131 of 131 pass, 10 of them new, on a throwaway Postgres 16 that was removed afterwards. `pnpm db:check`: no drift.
- Test strength: eight deliberate breaks, each failed at least 1 test: no window limit, queued mail counted, events counted instead of messages, every event type counted, a bounce check for marketing, the reason always `complaint_rate`, no minimum-versus-window guard, and the bounce check using the complaint minimum. I restored all eight.
- One old test file changed, in its configuration only: `check-auto-pause.db.test.ts` has two new config fields because `checkAutoPause` now needs them. No assertion changed.
- Not run: `test:workers`, `test:access`, `test:approval`, `size`. They do not exist yet.

**Not done:** The job that runs every 5 minutes. The pause alert (email and banner). Lifting a pause, and what it counts from. Marketing bounces per send. The four old remote branches still need deleting by hand.

**Status:** Complete

---

## Session 18: Record the second round of answers (branch `docs/record-answers`)

**Date:** 2026-12-22
**Scope:** Mridu answered 14 more questions in four rounds, each with a recommendation. This session writes them down. No code changed.
**Done:**
- D-018 in `docs/DECISIONS.md` holds the answers and says what is built and what is not.
- Two answers needed care. The bounce check needs its own minimum, because 500 emails can never reach a minimum of 1,000. Mridu chose 200. The sender identity (from domain, from email, from name) is the agent's design, which Mridu allowed.

**Decisions:** D-018. Item 8 (the sender identity design) is Proposed.
**Checked:** `pnpm lint` passes. No code or test changed.
**Not done:** The auto-pause settings and the bounce check (next PR). Everything marked "Not built" in D-018.

**Status:** Complete

---

## Session 17: Suppression scope (branch `feat/suppression-scope`)

**Date:** 2026-12-22
**Scope:** Item 7 of D-016. An unsubscribe must block marketing only, and a bounce or complaint must block all mail.
**Done:**
- `suppressions.scope` (`all` or `marketing`) with migration `0005`. It is additive. I read the SQL.
- `suppressAddress` sets the scope from the reason and widens an unsubscribe when a bounce, complaint or manual entry follows. It logs `address.suppression_widened`.
- `sendTransactional` stops only on scope `all`.
- Glossary, D-017, and D-016 item 7 are updated.

**Decisions:** D-017, with two open questions.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: no errors.
- `pnpm test`: 104 of 104 pass. `pnpm test:safeguards`: 44 of 44 pass.
- `pnpm test:db`: 121 of 121 pass, 12 of them new, on a throwaway Postgres 16 that was removed afterwards. `pnpm db:check`: no drift.
- Test strength: five deliberate breaks, each failed at least 1 test: the send path ignoring scope, an unsubscribe stored as `all`, never widening, widening on any repeat, and a widening log without the scope check. I restored all five.
- No old test changed. None of them said that an unsubscribe blocks transactional mail.
- Not run: `test:workers`, `test:access`, `test:approval`, `size`. They do not exist yet.

**Not done:** The marketing send path (it must refuse both scopes). A way for an unsubscribed person to opt in again. Rows saved before this migration keep `all`. The four old remote branches still need deleting by hand.

**Status:** Complete

---

## Session 16: Rename the compatibility path (branch `docs/rename-api-path`)

**Date:** 2026-12-22
**Scope:** Mridu said the name `/compat` was not wanted and told the agent to suggest one and use it. The new name is `/switch`. No code changed.
**Done:** `/compat` became `/switch` in `CLAUDE.md`, `AGENTS.md`, `docs/ROADMAP.md`, the `ship` and `log-session` skills, and D-016. Session 15 below is left as it was written, so it still says `/compat`.
**Checked:** `pnpm lint` passes. A search of the repo finds `/compat` only where this log and D-016 tell the history. No code used either name.
**Not done:** The suppression scope. Mridu has not said yes to it since the stop. A lawyer has not checked the compatibility API.

**Status:** Complete

---

## Session 15: Record Mridu's answers (branch `docs/record-decisions`)

**Date:** 2026-12-22
**Scope:** Mridu answered 16 open questions in four rounds, each with a recommendation. This session writes them down. No code changed.
**Done:**
- D-016 in `docs/DECISIONS.md` holds the answers, what is built, and what is not.
- `CLAUDE.md`: removed the settled open decisions and Known conflicts 1 to 3. Roles, the unsubscribe rule and the API name now point to D-016.
- The compatibility path is now `/compat` in `CLAUDE.md`, `AGENTS.md`, `docs/ROADMAP.md` and the two skills. No code used the old path.

**Decisions:** D-016. The name `/compat` is Proposed, because Mridu left the choice to the agent.
**Checked:** `pnpm lint` passes. No code or test changed. I searched the repo for the old path name and the other sender's name. They appear only in D-016.
**Not done:**
- The suppression scope (an unsubscribe must block marketing only). Today an unsubscribe would also stop a transactional send, which breaks the product promise. This is the next change.
- The minimum-sample setting, the 500-email bounce check, the per-contact ceiling, R2 body storage.
- A lawyer has not checked the compatibility API. Mridu should ask one.
- The four merged branches on GitHub still need deleting by hand.

**Status:** Complete

---

## Session 14: Check auto-pause (branch `feat/core-check-auto-pause`)

**Date:** 2026-12-22
**Scope:** PR 10 of the 10 PRs Mridu allowed while away. This is the last one. PR 15 is merged.
**Done:**
- `checkAutoPause` in `packages/core`: counts one stream's mail and complaints over 30 days in Postgres, applies the D-013 rules and calls `pauseStream`. Judges the complaint rate only.
- `packages/db` exports `count`, `countDistinct` and `gte`.
- No migration, no API or MCP change, no new package. No protected file was changed.

**Decisions:** D-015 in `docs/DECISIONS.md`, with three open questions.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: no errors.
- `pnpm test`: 104 of 104 pass. `pnpm test:safeguards`: 44 of 44 pass.
- `pnpm test:db`: 109 of 109 pass, 14 of them new, against a throwaway Postgres 16 that was removed afterwards. `pnpm db:check`: no drift.
- Test strength: I broke the code four times on purpose: counting queued mail, no 30 day limit on complaints, counting events instead of messages, and not scoping to the stream. Each failed 1 test. I restored all four and all passed.
- I did not run a break for the account scoping. The "another account" test covers it, but I did not prove it fails.
- Not run: `test:workers`, `test:access`, `test:approval`, `size`. They do not exist yet.

**Not done:**
- The job that calls this on a schedule. Telling the account. Lifting a pause. The bounce rate.
- The remote branches `feat/core-send-transactional` and `feat/phase-2-schema` still exist. The GitHub proxy refused delete requests, so Mridu must delete them.
- **The 10 PR allowance is used up.** No further PR is started until Mridu says so.

**Status:** Complete

---

## Session 13: Stream pauses (branch `feat/core-pause-stream`)

**Date:** 2026-12-22
**Scope:** PR 9 of the 10 PRs Mridu allowed while away. PR 14 is merged.
**Done:**
- A `stream_pauses` table and migration `0004` (additive: one type, one table, one partial unique index). New ID prefix `pau_`, added to `packages/ids` and to the table in `CLAUDE.md`, as `CLAUDE.md` says to do.
- `pauseStream` in `packages/core`. Safe to repeat and safe under a race.
- `sendTransactional` refuses with `stream_paused` when the transactional stream is paused. A marketing pause never stops it.
- `packages/db` exports `streamPauses` and `isNull`.
- No API or MCP change, no new package.

**Decisions:** D-014 in `docs/DECISIONS.md`, with three open questions.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: no errors.
- `pnpm test`: 104 of 104 pass. `pnpm test:safeguards`: 44 of 44 pass.
- `pnpm test:db`: 95 of 95 pass, 13 of them new, against a throwaway Postgres 16 that was removed afterwards. `pnpm db:check`: no drift.
- I found a mistake of mine: my edit to `packages/core/src/index.ts` did not match, so `pauseStream` was not exported. The tests import the file directly, so they did not show it. `git status` did. I fixed it. I should check `git diff` after a scripted edit.
- Test strength: I broke the code three times on purpose. With the send check ignoring the stream, 1 test failed. With it ignoring lifted pauses, 1 test failed. Without conflict handling in `pauseStream`, 2 tests failed. I restored all three and all passed.
- Not run: `test:workers`, `test:access`, `test:approval`, `size`. They do not exist yet.

**Not done:**
- Lifting a pause (needs the approval gate). The job that counts mail and decides to pause. The queue job that checks the pause before SES.
- The remote branches `feat/core-send-transactional` and `feat/phase-2-schema` still exist. The GitHub proxy refused delete requests, so Mridu must delete them.

**Status:** Complete

---

## Session 12: Auto-pause rules (branch `feat/safeguards-auto-pause`)

**Date:** 2026-12-22
**Scope:** PR 8 of the 10 PRs Mridu allowed while away. PR 13 is merged.
**Done:**
- `evaluateAutoPause` and `DEFAULT_AUTO_PAUSE_RATES` in `packages/safeguards`: 4% hard bounces per send and 0.08% complaints over 30 days, with a minimum sample from settings. Pure code.
- Only new files and exports. No existing safeguard test or number was changed.
- No migration, no API or MCP change, no new package.

**Decisions:** D-013 in `docs/DECISIONS.md`, with four open questions. I set no default for `minSample`.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: no errors.
- `pnpm test`: 104 of 104 pass. `pnpm test:safeguards`: 44 of 44 pass, 20 of them new (they also run in `pnpm test`).
- Test strength: my first round of deliberate breaks proved little. Two breaks did not fail any test. I found the cause: a float guard I had added was not needed, because division and the literal round the same way. My comment about it was wrong. I removed the guard and the comment. Four new breaks (`>` for `>=` on both rates, and no minimum sample on each) each failed 1 or 2 tests. I restored the code and all 44 passed.
- Not run: `test:db` (no database change), `test:workers`, `test:access`, `test:approval`, `size`. The last four do not exist yet.

**Not done:**
- Counting the mail from Postgres. Saving the pause and lifting it. Telling the account. Settings for `minSample`.
- The remote branches `feat/core-send-transactional` and `feat/phase-2-schema` still exist. The GitHub proxy refused delete requests, so Mridu must delete them.

**Status:** Complete

---

## Session 11: Record email events (branch `feat/core-record-email-event`)

**Date:** 2026-12-22
**Scope:** PR 7 of the 10 PRs Mridu allowed while away. PR 12 is merged.
**Done:**
- An `email_events` table and migration `0003` (additive: one type, one table, one index, one unique key on `messages`).
- `recordEmailEvent` in `packages/core`. Hard bounces and complaints suppress at once. Soft bounces do not. The status only moves up. Safe to repeat and safe under a race.
- New error codes `invalid_event` and `message_not_found` in core's `ServiceError`.
- `packages/db` exports `emailEvents` and `inArray`.
- No API or MCP change, no new package.

**Decisions:** D-012 in `docs/DECISIONS.md`, with four open questions.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: no errors.
- `pnpm test`: 84 of 84 pass. `pnpm test:safeguards`: 24 of 24 pass.
- `pnpm test:db`: 82 of 82 pass, 21 of them new, against a throwaway Postgres 16 that was removed afterwards. `pnpm db:check`: no drift.
- The migration failed on a fresh database at first: Drizzle wrote a foreign key before the unique key it needs. I moved that one line and it applied. Two new tests also failed first because I counted the log wrong (the send already writes `message.queued`). I fixed the tests.
- Test strength: I broke the code three times on purpose. With the status able to move down, 2 tests failed. With soft bounces suppressing, 1 test failed. With the message lookup not scoped by account, 1 test failed. I restored all three and all passed.
- Not run: `test:workers`, `test:access`, `test:approval`, `size`. They do not exist yet.

**Not done:**
- Verifying that an event is really from SES (edge Worker, needs Hono). Opens and clicks. Counting rates for auto-pause.
- The remote branches `feat/core-send-transactional` and `feat/phase-2-schema` still exist. The GitHub proxy refused delete requests, so Mridu must delete them.

**Status:** Complete

---

## Session 10: Send limiter rules (branch `feat/safeguards-send-limiter`)

**Date:** 2026-12-22
**Scope:** PR 6 of the 10 PRs Mridu allowed while away. PR 11 is merged.
**Done:**
- `trySendSlot` and its helpers in `packages/safeguards`: an account send rate (token bucket) and a marketing-only daily cap. Pure code, no clock and no storage.
- Only new files and exports. No existing safeguard test or number was changed.
- No migration, no API or MCP change, no new package.

**Decisions:** D-011 in `docs/DECISIONS.md`, with three open questions.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: no errors.
- `pnpm test`: 84 of 84 pass. `pnpm test:safeguards`: 24 of 24 pass, 18 of them new.
- One new test failed first because my expectation was wrong, not the code. I fixed the test. The send after the clock moved back is itself allowed, so the count goes from 1 to 2.
- Test strength: I broke the code twice on purpose. With the marketing cap applied to transactional mail, 2 tests failed. With the daily reset removed, 2 tests failed. I restored both and all passed.
- Not run: `test:db` (no database change), `test:workers`, `test:access`, `test:approval`, `size`. The last four do not exist yet.

**Not done:**
- The Durable Object that uses this (needs Wrangler). The warm-up schedule. Real numbers for the settings.
- The remote branches `feat/core-send-transactional` and `feat/phase-2-schema` still exist. The GitHub proxy refused delete requests, so Mridu must delete them.

**Status:** Complete

---

## Session 09: SES client (branch `feat/email-ses-client`)

**Date:** 2026-12-22
**Scope:** PR 5 of the 10 PRs Mridu allowed while away. PR 10 is merged. This is the first use of one of the four approved packages.
**Done:**
- `aws4fetch` 1.0.20 added to `packages/email`, pinned to an exact version like the other packages.
- `sendRawEmail` in `packages/email`: one signed SES v2 request, our message ID as a tag, errors with `retryable` and `maybeSent`, no retry, no personal data in errors.
- No migration, no API or MCP change. Hono, Zod and Wrangler are still not added: nothing uses them yet.

**Decisions:** D-010 in `docs/DECISIONS.md`, with two open questions.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: no errors. `pnpm install --frozen-lockfile`: works.
- `pnpm test`: 66 of 66 pass, 20 of them new. Tests use a stand-in for `fetch`. No test calls SES.
- Test strength: I broke the code twice on purpose. With the error-name check removed, 1 test failed. With `maybeSent` turned off for server errors, 1 test failed. I restored both and all passed.
- Not run: `test:db` (no database change), `test:workers`, `test:access`, `test:approval`, `size`. The last four do not exist yet.

**Not done:**
- The rate-limiter Durable Object, warm-up caps and the queue job. A real call to SES. Loading credentials.
- The remote branches `feat/core-send-transactional` and `feat/phase-2-schema` still exist. The GitHub proxy refused delete requests, so Mridu must delete them.

**Status:** Complete

---

## Session 08: Raw email builder (branch `feat/email-raw-mime`)

**Date:** 2026-12-22
**Scope:** PR 4 of the 10 PRs Mridu allowed while away. PR 9 is merged. Mridu approved Hono, Zod, Wrangler and aws4fetch. None is needed by this PR, so none is added yet.
**Done:**
- `buildRawMime` in `packages/email`: headers, base64 bodies, multipart/alternative, encoded subjects, `List-Unsubscribe` and one-click post header, and refusal of line breaks in headers.
- `packages/email` gets an `exports` entry and `types: ["node"]`.
- No migration, no API or MCP change, no new package.

**Decisions:** D-009 in `docs/DECISIONS.md`, with three open questions.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: no errors.
- `pnpm test`: 46 of 46 pass, 22 of them new.
- A test found a real fault while I wrote it: the first folded subject line was 81 characters. I made the encoded chunks smaller and it passed.
- Test strength: I broke the code twice on purpose. Without the line-break check, 1 test failed. With a wrong post header and bigger chunks, 2 tests failed. I restored both and all passed.
- Not run: `test:db` (no database change), `test:workers`, `test:access`, `test:approval`, `size`. The last four do not exist yet.

**Not done:**
- Display names in addresses. The SES call. The queue. The tracking host.
- The remote branches `feat/core-send-transactional` and `feat/phase-2-schema` still exist. The GitHub proxy refused delete requests, so Mridu must delete them.

**Status:** Complete

---

## Session 07: Store an opt-in (branch `feat/core-record-opt-in`)

**Date:** 2026-12-22
**Scope:** PR 3 of the 10 PRs Mridu allowed while away. PR 7 and PR 8 are merged by Mridu. This branch starts from an up-to-date `main`.
**Done:**
- A `consents` table and migration `0002` (additive: one type, one table, one index).
- `recordOptIn` in `packages/core`. Safe to repeat and safe under a race. A suppressed address is refused.
- A new error code, `invalid_note`, in core's `ServiceError`.
- `packages/db` exports `consents`.
- No API or MCP change, no new package.

**Decisions:** D-008 (proposed) in `docs/DECISIONS.md`, with four open questions.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: no errors.
- `pnpm test`: 24 of 24 pass. `pnpm test:safeguards`: 6 of 6 pass.
- `pnpm test:db`: 61 of 61 pass, 14 of them new, against a throwaway Postgres 16 that was removed afterwards. `pnpm db:check`: no drift.
- Test strength: I broke the code twice on purpose. Without the suppression check, 2 tests failed. Without the "only a real change saves a row" condition, 2 tests failed. I restored both and all passed.
- Not run: `test:workers`, `test:access`, `test:approval`, `size`. They do not exist yet.

**Not done:**
- Lifting a suppression. Who may call this. Double opt-in proof. Marketing sends.
- The remote branches `feat/core-send-transactional` and `feat/phase-2-schema` still exist. The GitHub proxy refused the agent's delete requests (403), so Mridu must delete them.

**Status:** Complete

---

## Session 06: Suppress an address (branch `feat/core-suppress-address`)

**Date:** 2026-12-20
**Scope:** PR 2 of the 10 PRs Mridu allowed while away. It is stacked on PR 7 (`feat/core-send-transactional`), because PR 7 is still open. The agent could not merge PR 7: the guard hook blocks merges, and Mridu then said to keep building.
**Done:**
- `suppressAddress` in `packages/core`. Safe to repeat and safe under a race. An unsubscribe also marks an existing contact unsubscribed.
- `packages/db` re-exports `ne` as well.
- No migration, no API or MCP change, no new package.

**Decisions:** D-007 (proposed) in `docs/DECISIONS.md`, with three open questions.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: no errors.
- `pnpm test`: 24 of 24 pass. `pnpm test:safeguards`: 6 of 6 pass.
- `pnpm test:db`: 47 of 47 pass, 12 of them new, against a throwaway Postgres 16 that was removed afterwards. `pnpm db:check`: no drift.
- Test strength: I broke the code twice on purpose. Without the contact update, 2 tests failed. Without the conflict handling, 3 tests failed. I restored both and all 47 passed.
- Not run: `test:workers`, `test:access`, `test:approval`, `size`. They do not exist yet.

**Not done:**
- Lifting a suppression. Who may call this. Bounce rules.
- Mridu must answer the open questions in D-005, D-006 and D-007, and merge PR 7 first, then this PR.

**Status:** Complete

---

## Session 05: First transactional send (branch `feat/core-send-transactional`)

**Date:** 2026-12-20
**Scope:** The send logic in `packages/core`, as agreed after PR 6, with no new packages.
**Done:**
- `packages/safeguards`: `checkSenderDomain`. The free-mailbox list is passed in as config. It is not in code.
- `packages/core`: `sendTransactional` and `normalizeEmail`. One transaction: check, save contact (never subscribed), save queued message, write activity entry. Safe to repeat with an idempotency key, also under a race.
- `exports` entries for `db`, `safeguards` and `core`. `db` exports a `Db` type and re-exports `and` and `eq`.
- Scripts: `test:safeguards`, and `test:db` now runs every `*.db.test.ts`.
- No migration, no API or MCP change, no new package.
- Mid-session, Mridu said the agent may run commands, merge PRs and delete GitHub branches for the next 10 PRs, and that Mridu is away. This is PR 1 of those 10. The guard hook still blocks merges, and the agent does not change the hook.

**Decisions:** D-006 (proposed) in `docs/DECISIONS.md`, with five open questions.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass. `pnpm lint`: 67 files, no errors.
- `pnpm test`: 24 of 24 pass. `pnpm test:safeguards`: 6 of 6 pass.
- `pnpm test:db`: 35 of 35 pass, 18 of them new, against a throwaway Postgres 16 that was removed afterwards. `pnpm db:check`: no drift.
- Test strength: I broke the code twice on purpose. Without the suppression check, the suppression test failed. Without the race handler, the five-at-once test failed. I restored both and all 35 passed.
- Not run: `test:workers`, `test:access`, `test:approval`, `size`. They do not exist yet.
- Problems on the way: the worker restarted and lost the test Postgres, so I started a new one. `core` needed Node types to compile `ids`. A first pass of the safeguards files partly failed to write, so I checked what existed and wrote them again.

**Not done:**
- The queue, the SES call, the body, stream auto-pause, and who may call the function.
- Mridu must answer the five questions in D-006, and the open ones in D-005.

**Status:** Complete

---

## Session 04: Phase 2 tables (branch `feat/phase-2-schema`)

**Date:** 2026-12-20
**Scope:** Mridu confirmed D-004 and asked the agent to start the next PR with its own defaults. The agent chose the first slice of Phase 2: the tables, with no logic yet.
**Done:**
- D-004 marked confirmed.
- Tables `domains`, `contacts`, `suppressions`, `messages`, `activity_log_entries`, plus six enums. Migration `0001_hesitant_quasimodo.sql`: creates only, SQL read, additive. `accounts` is unchanged.
- Database rules: lower-case checks on emails and domain names, per-account unique keys, and links from `messages` to domains and contacts that include the account.
- 15 new database tests in `packages/db/src/schema.db.test.ts`.
- No new package. No API or MCP change.

**Decisions:** D-005 (proposed) in `docs/DECISIONS.md`, with four open questions for Mridu.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass.
- `pnpm lint`: 61 files, no errors.
- `pnpm test`: 5 of 5 pass. `pnpm test:db`: 17 of 17 pass, against a throwaway Postgres 16 in this container, removed afterwards.
- `pnpm db:check`: no problem and no schema drift.
- Test strength: I gave one test a wrong constraint name. It failed, as it should. I restored it and all 17 passed.
- I wanted a second proof by removing a constraint by hand in the test database. The guard hook blocked that command, so I did not.
- Not run: `test:workers`, `test:access`, `test:approval`, `test:safeguards`, `size`. They do not exist yet.

**Not done:**
- Transactional send logic in `packages/core`. It is the next PR.
- Consent records, lists, templates, broadcasts and events.
- Mridu must review the D-005 columns and answer its four questions.

**Status:** Complete

---

## Session 03: Seed and schema drift check (branch `feat/db-seed-and-drift-check`)

**Date:** 2026-12-20
**Scope:** Finish Phase 1. Mridu chose: `db:seed` and a better `db:check`, with no new packages. `pnpm dev` waits for Phase 2.
**Done:**
- `pnpm db:seed`: adds two made-up accounts. Safe to run twice. Refuses any database host that is not local.
- `pnpm db:check`: now also fails when `src/schema.ts` has a change with no migration (`packages/db/scripts/check-drift.mjs`). It removes any file it made.
- No migration, no API or MCP change, no new package.

**Decisions:** none new. Moved `pnpm dev` from Phase 1 to Phase 2 in `docs/ROADMAP.md`.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass.
- `pnpm lint`: 60 files, no errors.
- `pnpm test`: 5 of 5 pass. `pnpm test:db`: 2 of 2 pass, against a throwaway Postgres 16 in this container, removed afterwards.
- By hand: seed run twice gave "Added 2" then "Added 0". Seed refused `db.example.org`. The drift check passed on the clean schema, failed after I added a column with no migration, and passed again after I reverted it. The working tree was clean each time.
- No automated test covers the seed or the drift script. I checked them by hand only.
- Not run: `test:workers`, `test:access`, `test:approval`, `test:safeguards`, `size`. They do not exist yet.

**Not done:**
- `pnpm dev` (Phase 2).
- Automated tests for `db:seed` and `db:check`.
- D-004 (the `accounts` columns) and the roadmap draft are still not confirmed by Mridu.

**Status:** Complete

---

## Session 02: Phase 1 foundations (branch `feat/phase-1-foundations`)

**Date:** 2026-12-19
**Scope:** Phase 1 from the draft roadmap, in this order: `packages/ids`, `packages/db`, CI workflow. PR 3 (Phase 0) was merged first and the old session branch deleted.
**Done:**
- `packages/ids`: `generateId(prefix)` with the 16 prefixes from `CLAUDE.md`. IDs use Web Crypto and drop biased bytes. Package `exports` points at `src/index.ts`.
- `packages/db`: Drizzle config, `createDb(connectionString)`, one table `accounts`, migration `0000_perfect_scarlet_witch.sql` (create table only, additive, SQL read).
- Scripts: `db:generate`, `db:migrate:local`, `db:check`, `test:db`. `pnpm test` skips `*.db.test.ts`.
- `compose.yaml` for local Postgres 16. `packages/db/.dev.vars.example` with a made-up URL.
- `.github/workflows/ci.yml`: job `check` (typecheck, lint, unit tests) and job `database` (Postgres service, `db:check`, migrate, `test:db`).
- New packages, approved by Mridu: `drizzle-orm` 0.45.4, `postgres` 4.3.0, `drizzle-kit` 0.31.11. No API or MCP change.

**Decisions:** D-003 (confirmed) and D-004 (first table, proposed) in `docs/DECISIONS.md`.
**Checked:**
- `pnpm typecheck`: 15 of 15 tasks pass.
- `pnpm lint`: 58 files, no errors.
- `pnpm test`: 5 of 5 pass (all in `packages/ids`).
- `pnpm test:db`: 2 of 2 pass, against a throwaway Postgres 16 on port 5433 in this container. It lives outside the repo and was stopped at the end of the session.
- `pnpm db:migrate:local` applied the migration. `pnpm db:check` reports no problem.
- Workflow YAML parses. It has not run on GitHub yet. I do not know if it passes.
- Not run: `test:workers`, `test:access`, `test:approval`, `test:safeguards`, `size`. They do not exist yet.
- Problems on the way: drizzle-kit could not load `@altsend/ids` until the package had an `exports` entry. My first db test deleted every row in `accounts`. I changed it to delete only its own rows before running it.

**Not done:**
- `pnpm db:seed` and `pnpm dev`.
- `db:check` does not detect a schema change with no migration.
- The workflow uses version tags for actions, not commit hashes.
- Mridu must confirm D-004 and the roadmap draft. Branch not pushed, no PR yet.

**Status:** Complete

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

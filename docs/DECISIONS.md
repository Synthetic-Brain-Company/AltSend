# Decisions

**Status: Confirmed** for each entry below, as marked. Newest at the top. Mridu settles conflicts and open decisions. Record the answer here and remove the matching line from `CLAUDE.md`.

## D-155: Three small known gaps: a person takes back a request, a repeat of "make a key", and old comments

**Date:** 2027-01-02
**Status:** Proposed. Last of five pieces of the round D-151 to D-155. Mridu said "Pick next five" and did not pick the design. Please read the open questions once.

**Why.** Three gaps were written down in earlier docs and nobody had closed them.

**What it does**
- **A person takes back their own approval request** with the cookie, on the same route as a key: `POST /v1/approvals/{id}/withdraw`. Until now only a key could, so a developer or a marketer who held a request (for example a delete of a contact) had to ask an owner to reject it. Now the person who asked may end it. It only ends a request that is waiting, or approved and not used. It cannot approve, reject or use anything. Every role has the scope `approvals:read`, so every role may take back its **own** request. It is not possible to take back the request of someone else, or of a key: that is `404 approval_not_found`, the same answer as an unknown ID. An owner or an admin who wants to end the request of someone else rejects it, as before.
- **How it is built.** The old function for keys, `withdrawApprovalAs`, is pinned to keys by old scan tests, so it is not changed. A new function, `withdrawOwnApprovalAsPerson`, is next to it. The API door picks one by `caller.actorType`. No new route, no new dependency, no contract change. The activity log names the person and the request ID, never the summary.
- **A repeat of "make a key" with the same `Idempotency-Key` makes no second key.** `POST /v1/keys` was the only create route that did not read the header, because a secret is not saved and cannot be given again. Now a repeat in the same account gets `409 key_already_created` (new code). The message names the ID of the first key. It shows no secret and writes no log entry. If the first answer was lost, swap the key with rotate, or revoke it and make a new one with a new header value. The check runs after a lock on the account, so two calls at the same moment make exactly one key, and a unique index of the database is the second guard. A call that is refused for another reason does not use up the value. A call without the header behaves as before.
- **Migration `0044`** adds the column `api_keys.idempotency_key` and a unique index for one account and one value (only where the value is set). It is additive.
- **Old comments fixed.** Comments that said "who is told when a stream pauses is not done" (it is, D-148), "roles arrive with auth" and "no route calls this yet" are now true. Each was checked against the code that calls the function. Only comments changed.
- **No new package.**

**Old tests changed on purpose.** None. `tests/approval/key-settings.test.ts` pins the shape of the call to `createApiKey`, so the new field was put before `expiresAt` to fit it.

**Tested.** Database tests of the person withdraw (each role, twice, others' requests, keys' requests, another account, unknown ID, approved and rejected and used, frees the action, two calls at the same moment, the log), database tests of the key repeat (first, repeat, other fields, other account, race, refused call does not use up the value, `keys:write` still refused), app tests of the header, runtime tests through `worker.fetch` (cookie withdraw, Origin check, key withdraw still works, key repeat, bad header), and scan tests.

**Open questions for Mridu**
1. **May a developer or a marketer take back their own request?** Default: yes, only their own. Before, D-114 said no. It only makes things safer, and the person could ask an owner to reject it anyway.
2. **Should an owner or an admin be able to take back any request with this route?** Default: no. They reject it, and that is in the log as a decision.
3. **Should a repeat with other fields (name, scopes) be a different error?** Default: no, the same `409`. The first key exists, and its secret is gone either way.
4. **Should the first key's secret be kept for a short time so a repeat can show it again?** Default: no. The rule is that a secret is shown once and is never saved.

## D-154: Clean-up of old sign-in rows, and invite-only sign-up

**Date:** 2027-01-02
**Status:** Proposed. Fourth of five pieces of the round D-151 to D-155. It answers two open points of D-139: "network address stored in session and rate-limit rows, cleanup job not built" and "open sign-up" (question 2). Mridu said "Pick next five" and did not pick the design. Please read the open questions once.

**Why.** Sign-in leaves rows that nothing removes: sessions that ran out, rate limit counts (each one holds a network address), links of the email check and the reset, and now team invites (each one holds an email address). They grow for ever and keep personal data longer than needed. Sign-up was open to anyone, with no way to close it for a private launch.

**What it does**
- **A timed job, `cleanSignIn`** (in `packages/core/src/clean-sign-in.ts`, called by the pipeline timer in its own list, after every other job). It deletes sessions, rate limit counts, links and invites that **ended** more than the retention time ago. A session that works, a count inside its window, a link that works and an open invite are never deleted. It touches no person, account or member. It is safe to run twice or at the same moment.
- **Off until set.** The setting is `SIGN_IN_RETENTION_DAYS` (a whole number of days above 0). Without it, the job does nothing and does not open the database. With it, `BODY_CLEANUP_BATCH_SIZE` is needed too (the most rows of each kind one run deletes, the oldest first). A bad value fails the run and names the setting. The number of days is for Mridu and a lawyer to pick. It is not in a config file.
- **The log line holds counts only:** `sessions`, `rateLimits`, `verifications`, `invites`. No address, no token.
- **No activity log entry.** This is the system's own clean-up of rows that hold no account data, and the invite keeps its `invite.created` entry by ID. A deleted invite is no longer listed.
- **An invite finishes** when it is used, ended or runs out. The delete lives in `packages/core/src/team-invites.ts`, so every write to the invite table stays in one file (the approval scan test of D-153 holds that).
- **Invite-only sign-up.** The setting is `AUTH_SIGN_UP`: `open` (default) or `invite_only`. With `invite_only`, the library refuses to make a person unless the address has an open invite (used, ended, run out and similar addresses are refused). The check is in the database hook that makes a person, so no route goes around it. The answer is `403 sign_up_closed` in our error shape, with words that say what to do. Any other value is a setup error (`server_misconfigured`) and never falls back to open.
- **The invite stays open after sign-up**, so the person can then accept it (D-153).
- **No migration and no new package.** One helper, `gt`, is now exported from `@altsend/db`.

**Old tests changed on purpose.** None.

**Tested.** Database tests of the clean-up in core (each kind, the boundary, in-use rows stay, no person or account touched, batch and oldest first, twice and at the same moment), settings tests, runtime tests through the real timer, database tests of invite-only sign-up through the real library, settings tests, door tests, runtime tests through `worker.fetch` (refused without an invite, owner invites, sign-up works, accept), and scan tests.

**Not done, on purpose**
- **Nothing in the dashboard** says "by invite only" yet.
- **No setting for each kind of row.** One number of days covers all four. Different numbers would be more settings for nobody.
- **No clean-up of old accounts, people who never signed in again, or the system account's contacts.** Those are separate questions.

**Open questions for Mridu**
1. **How many days?** Default suggestion: 30. A session or a count that ended a month ago has no use. Ask a lawyer before you set it.
2. **Should sign-up be invite-only at launch?** Default: open, as before. A private beta can turn on `invite_only`. The first owner then needs an invite too: make the first account while it is open, then turn it on.
3. **An address with an invite can be found out.** With `invite_only`, a person who tries an address learns if it has an open invite (the sign-up works). The sign-up limit of 10 an hour from one network address slows this, and the sign-up makes an account. Default: accept.
4. **Should the invite be marked as used when the person signs up?** Today it is used when they accept. Default: keep.

## D-153: Team invites and choosing an account

**Date:** 2027-01-02
**Status:** Proposed. Third of five pieces of the round D-151 to D-155. Mridu said "Pick next five" and did not pick the design. It builds what D-149 left open ("there is no invite yet"). Please read the open questions once.

**Why.** An account could have more than one person in the database, but there was no way to put a second person there. Teams need it.

**What it does**
- **An owner or an admin invites a person by email** (`POST /v1/team/invites`, with an `Idempotency-Key`). They can list invites (`GET /v1/team/invites`) and end one (`DELETE /v1/team/invites/{id}`). A signed-in person accepts with `POST /v1/invites/accept`. All four routes are for a person only. A key, an agent or an MCP tool gets `401 not_signed_in`. There is no MCP tool and no key scope for invites.
- **Roles.** An invite can give admin, developer or marketer. **Never owner.** The database has a check for it. To make an owner, invite an admin and ask an owner to change the role.
- **The token.** 32 random bytes as 43 characters. It is shown once, inside the email. The database keeps only a SHA-256 hash, the same way as for agent keys. It is in no answer, no list and no log. It works once and for 7 days.
- **The person must use the same address.** The address is saved in lower case, and accept checks that the person is signed in with it. **Every token that does not work gets one answer**, `404 invite_not_found`: wrong, old, used, ended, or for another address. A guess or a stolen link learns nothing.
- **One open invite for one address.** A new invite for the same address ends the old one (this is "send again"). Two calls at the same moment cannot make two: the account row is locked inside the transaction.
- **A limit per day.** 20 invites in 24 hours for each account (`TEAM_INVITES_PER_DAY`). Ended invites count. Reason: the email comes from our own address, so without a limit it is a way to mail strangers.
- **The email has fixed words** (`teamInviteMail` in `packages/core/src/system-mail.ts`): no account name and no person's name. Those are texts that anyone can pick, and they would come from us. The person learns who invited them in the dashboard. It is system mail (D-152), so it passes the same checks and the same queue. If the address is on our own list of bounces or complaints, the invite ends at once and the answer is `422 recipient_suppressed`.
- **Set up.** Needs system mail (D-152) and `INVITE_ACCEPT_URL`. Without them the route answers `server_misconfigured` and saves nothing. The link in the email is `INVITE_ACCEPT_URL?token=...`. The dashboard must have a page there that signs the person in (or up) and then calls `POST /v1/invites/accept`.
- **If only the queue fails** after the email was saved, the invite stays and the sweep job (D-070) sends the saved email later. If the save is refused, the invite is ended and no open invite is left without an email.
- **Choosing an account.** A person with more than one account sends `X-Account-Id: acc_...`. Without it, the oldest place is used, as before. The role is read for the chosen account on every call. An account that is not the person's, or does not exist, or is not an ID, gets one answer: `404 not_found`. `GET /v1/me` now lists `accounts` (id, name and role, oldest first).
- **Accepting keeps the person's own workspace.** A person who signed up to accept has an empty workspace of their own, and now one more account. They pick with the header.
- **The activity log** holds `invite.created.<role>`, `invite.revoked` and `member.joined.<role>`, by ID only. Reads are not logged (D-054).
- **One migration, additive:** `0043`, a new table `member_invites` (prefix `inv_`). No new package.

**Old tests changed on purpose (Mridu said yes in the session).** `tests/access/person-access.db.test.ts`: the four new routes get sample setup (an open invite to end, an invite for the person to accept), a body that only the target can have, five new dependencies, clean-up, and three routes are left out of "the answer holds the own account ID" because an invite names no account (the new `tests/access/team-invites.db.test.ts` holds them to own-account-only). `tests/access/team-members.db.test.ts`, `apps/api/src/me-app.test.ts` and `apps/api/src/sign-in.workers.test.ts`: one new dependency where a test builds the app, and the new `accounts` field in the exact `GET /v1/me` answer. `tests/approval/team-members.test.ts`: the list of files that add a member now has a second file, `packages/core/src/team-invites.ts`, with a comment. `apps/api/src/contract-app.test.ts`: sample bodies and answers for the new routes. About 50 old `apps/api/src/*-app.test.ts` files got five throwing stubs for the new dependencies, and nothing else changed in them. No check was removed or weakened, and no count went down.

**Tested.** 31 database tests in core (roles, key refused, owner refused, already a member, Idempotency-Key, limit, send again, expiry, ended, other address, other account, races, the log holds no address or token), 6 for `X-Account-Id` in the sign-in package, 18 route tests, 9 for the settings and the words, 14 runtime tests through `worker.fetch` (from invite to accept to picking the account, suppressed address, queue down, settings off), 6 access tests with a real sign-in, 13 scan tests in the approval folder.

**Not done, on purpose**
- **The dashboard pages.** The accept page, the list of invites, an account picker.
- **An invite does not name the person who invited.** Only the fixed words go in the email.
- **No "resend" route.** Inviting again does it.
- **Expired invites stay in the table** until the clean-up job of the next piece.

**Open questions for Mridu**
1. **Should an owner be invitable?** Default: no. An admin is invited, and an owner changes the role.
2. **How long does an invite work?** 7 days. Default: keep.
3. **How many invites a day?** 20 for each account. Default: keep, and change the setting if a big team needs more.
4. **Should the email say who invited?** Default: no, because the name is free text. Later, the dashboard can show it.
5. **What about the empty workspace of an invited person?** It stays. Default: keep. It can be hidden in the dashboard when it has no data.
6. **Should a person be able to leave an account on their own?** They can today with `DELETE /v1/team/members/{id}` for their own place, unless they are the last owner.

## D-152: Our own mail: reset of a password and check of an email address

**Date:** 2027-01-02
**Status:** Proposed. Second of five pieces of the round D-151 to D-155. It answers open question 1 of D-139 ("No email check and no reset by email yet"). Mridu said "Pick next five" and did not pick the design. Please read the open questions once.

**Why.** A person who forgets a password had no way back, and anyone could sign up with any address. Both need an email that comes from us.

**What it does**
- **System mail is transactional mail from one account of ours** (`sendSystemMail` in `packages/core/src/system-mail.ts`). It calls the same `sendTransactional` as every send, with the system as the actor. So it passes the same checks and the same queue and the same send limiter. A suppressed address, an unverified domain and a paused transactional stream stop it, and nothing else does. A paused marketing stream and any billing limit never hold it (CLAUDE.md, rule 3). There is no second way to call SES.
- **Two settings, and both are optional:** `SYSTEM_MAIL_ACCOUNT_ID` and `SYSTEM_MAIL_FROM`. Both set, or neither. With neither, nothing changes: no new route opens and sign-in works as before. With one, sign-in answers `server_misconfigured` and names the setting. The account is an ordinary account that Mridu makes by signing up, and it needs a verified sending domain (see `docs/DEPLOYMENT.md`).
- **Reset of a password:** three routes open when system mail is set: `POST /auth/request-password-reset`, `GET /auth/reset-password/{token}` and `POST /auth/reset-password`. The link works once and for one hour. A reset ends every other sign-in of that person. Only a redirect to a trusted web address is accepted.
- **Check of an email address:** a third setting, `AUTH_REQUIRE_EMAIL_CHECK` (`true` or `false`, default off, needs system mail). When on, a sign-up sends a link and does not sign the person in, and sign-in answers `401 invalid_credentials` with a plain message until the link is opened. The two routes `GET /auth/verify-email` and `POST /auth/send-verification-email` open only then.
- **No one can learn who has an account from the reset.** The answer is `200` with the same body for an address that is ours and one that is not. The email is saved after the answer is sent (`ctx.waitUntil`), so the time is the same too. If the save fails (a suppressed address, a paused stream, a fault), the person still sees the same answer. The log line holds the kind of fault and no address. The connection to the database closes only after this work ends.
- **A limit on asks:** 5 an hour from one network address for the reset and for a new check email, in the same rate limit table as sign-in.
- **The words are fixed** in `packages/core/src/system-mail.ts`: a subject, a short text and one link. Nothing from a person goes into them. There is no tracking and no unsubscribe link, because this is mail about the person's own sign-in.
- **The library's own address checks now stay on in tests.** The library turned them off when it ran in a test, so no test could show that a redirect to a foreign site is refused. `disableOriginCheck: false` in `packages/auth/src/create-auth.ts` keeps them on in every run. In production nothing changes.
- **No migration, no new package.** The two tables that the library uses for these links already exist (`verification`).

**Old tests changed on purpose.** None. `auth-app.test.ts` still lists four routes and still expects 404 for the reset paths, because the new routes are added to the door only when the setup turns them on (`passwordReset`, `emailCheck`). `settings.test.ts` still passes because the new field is there only when the check is on.

**Tested.** 20 database tests of the reset and the check through the real library, 9 for system mail in core, 11 runtime tests through `worker.fetch` (saved mail, the queue job with two IDs only, the same answer for a stranger, a paused stream, the full reset from link to a new password, bad settings, the check, and a setup with mail and the check off), and unit tests for both settings readers and the routes.

**Break tests.** 47 planted bugs. 44 were caught at first. Three survived and all three were real gaps: no test for the rate limit of a new check link, and no test that the check routes stay closed when mail is set and the check is off (two planted bugs). I added tests and all are caught now. The run also showed that two test files shared one range of network addresses for their rate limit counts, so a cleanup in one could wipe the counts of the other. The new file has its own range (`198.19.0.x`).

**Not done, on purpose**
- **Nothing sends these emails until SES is out of the sandbox and the pipeline Worker has its SES settings.** The mail waits in the queue as `queued`. The sweep job (D-070) and the normal queue path send it later.
- **System mail makes contacts in the system account.** Each person who asks gets a "never subscribed" contact there, and they count as active contacts of that account in the month. The system account should stay on a plan with no limit that matters. Nothing in the code blocks a send for that reason (rule 3).
- **The redirect page.** The dashboard must have a page at the `redirectTo` address that reads `?token=` and `?error=`. That is a dashboard task.

**Open questions for Mridu**
1. **Should the email check be on at launch?** Default is off. With it on, a typo in the address locks a new person out until they sign up again, and every new person needs a working mail path first. Default: off until SES works, then turn it on.
2. **Should sign-up stay open?** Still open (D-139 question 2). The next piece has a setting for it.
3. **How long should a link work?** One hour. Default: keep.
4. **Should a person who is signed in be told by email when the password changes?** Not built. Default: yes, later.
5. **Which address sends?** A name such as `no-reply@` cannot be answered. Default: use it until there is a support address.

## D-151: The marketing stream pauses when one broadcast bounces too much

**Date:** 2027-01-02
**Status:** Proposed. First of five pieces of the round D-151 to D-155. The rule is from D-016 item 6, which Mridu confirmed ("a marketing broadcast is judged per send"). The way a send is counted is the agent's choice. Please review once.

**Why.** `CLAUDE.md` says auto-pause pauses a stream at 4% hard bounces per send. For the transactional stream that worked (the latest 500 emails, D-019). For the marketing stream nothing used the rule: `checkAutoPause` judged only complaints. A customer could send a broadcast to a bad list, get a high bounce rate, and the stream stayed on until complaints came. `docs/DELIVERABILITY.md` (D-150) listed this as a gap. It is built now.

**What it does**
- In `packages/core/src/check-auto-pause.ts`, the marketing stream is judged per broadcast. **One broadcast is one send.** Its recipients are the emails of that broadcast that SES took (`sent`, `delivered`, `bounced` or `complained`, with a time of sending). A hard bounce counts once for each email, even when SES sends it twice. A soft bounce does not count.
- Each broadcast is judged on its own, and the **worst** broadcast decides. A big clean broadcast never hides a bad one. Among the broadcasts with enough emails, the highest rate wins, then the bigger one. When no broadcast has enough emails, the biggest is shown and nothing pauses on bounces.
- The numbers did not change: 4% and at least 200 emails behind the rate (`packages/safeguards`, D-016, D-018). The pause reason is `bounce_rate`. Only the marketing stream pauses. The transactional stream is never touched, and the transactional check is unchanged.
- The same 30 days and the same lift rule as the complaint check (D-052): only mail that SES took after the last lift counts, and never mail older than 30 days, even when the lift was longer ago.
- A marketing email that belongs to no broadcast is not part of a send, so it is not judged on bounces. Every real marketing email comes from a broadcast, so this only matters for odd data.
- `bounceWindow` in the result now holds, for marketing, the counts of the broadcast that was judged. Nothing else in the API or the contract changed. No migration, no new package, no new setting.

**Tested.** 32 database tests for the rule (the rate and its edges, the minimum size, each broadcast alone, which mail counts, lifts, the two streams apart, running twice), and 6 runtime tests through the real timer. 37 planted bugs: 33 were caught at first. 3 survivors were real gaps (a lift older than 30 days, two broadcasts with the same rate, a broadcast of exactly the minimum size). I added tests and all three are now caught. The fourth survivor is not a bug: joining the bounce events by email ID alone gives the same result as also joining by account, because email IDs are unique.

**Not changed on purpose.** The old test "does not judge the marketing stream's bounces" still holds, because its emails belong to no broadcast. The pause record does not name the broadcast that caused it. The comment "Not done here yet: who is told when a stream pauses" in `check-auto-pause.ts` is old (D-148 built it). I left it.

**Open questions for Mridu**
1. **Should the pause record name the broadcast?** Today an owner must look at the events to find it. Adding a column is a small additive migration. Default: yes, in a later round.
2. **Should a broadcast that has not finished sending be judged?** Today yes: the rate of the emails that SES took so far counts, so a bad list pauses the stream early. That is the point, but a slow start with a few early bounces can look worse than the end result. The minimum of 200 emails limits this.
3. **Should a broadcast to fewer than 200 people ever pause on bounces?** Today no, because of the minimum (D-016 item 3). A small bad list cannot pause the stream on bounces, but its bounces still suppress the addresses.

## D-150: The four owner docs: architecture, deliverability, runbooks and AI agents

**Date:** 2027-01-01
**Status:** Proposed. Fifth of five pieces of the round D-146 to D-150. Docs only: no code, no test, no package, no migration.

**Why.** `CLAUDE.md` sends each kind of task to an owner doc. Four of them did not exist: `docs/ARCHITECTURE.md`, `docs/DELIVERABILITY.md`, `docs/RUNBOOKS.md` and `docs/AI_AGENTS.md`. Two old decisions even say "`docs/DELIVERABILITY.md` does not exist yet" (D-012 and D-014). Those entries are old records and stay as they are. Each session had to find the same facts again in 149 decisions.

**What was written**
- `docs/ARCHITECTURE.md`: the three Workers, the service layer and its three doors, how a transactional email and a broadcast go out, the streams and queues, the send limiter, the path of SES news, the eight timed jobs (with the setting that turns each one on), the data rules, and what is not built.
- `docs/DELIVERABILITY.md`: one email followed from the domain to the inbox: domain proof, the checks before a send, how fast we send (limiter, warm-up, sandbox), what SES tells us, the automatic pause, what a person must set up before the first real send, and what is not built.
- `docs/RUNBOOKS.md`: ten runbooks (a paused stream, an SES block, rising bounces, SES news that does not arrive, emails that stay queued, a leaked key or an agent that acts wrong, a deletion request, a failing timed job, a missing setting, a failed deploy or migration), and when to stop and ask Mridu. It names only routes and log events that exist.
- `docs/AI_AGENTS.md`: what is built (keys, scopes, approval modes, the approval gate and its six kinds, the activity log, what a key can never do), and what is not (the MCP server with its eight tools, the built-in agents).
- `docs/SAFEGUARDS.md`: one line was wrong and is corrected (see below).

**How the docs were checked.** Each claim was read from the code, from a Worker config or from a decision, and the route names were compared with the contract table. Five claims I first wrote from memory were wrong and are fixed: a "manual" pause reason (there are only three reasons), the contact route method, the name of the events route, a "change a domain" approval (only removing needs one), and the jobs that are off until a setting exists.

**A mistake found in an older doc.** `docs/SAFEGUARDS.md` said the bounce rate per send is built. It is not, for marketing. The rule exists in `packages/safeguards`, but `checkAutoPause` feeds it only the transactional stream (the latest 500 emails). A marketing stream pauses on complaints only. The comment in `packages/core/src/check-auto-pause.ts` says this needs broadcasts "which do not exist yet". Broadcasts exist now, so that comment is stale. I did not change the code or the comment, because this piece is docs only.

**Open questions for Mridu**
1. Build the 4% bounce rule per send for marketing? Default: yes, in the next round. Each broadcast is one send, and its recipients are the emails saved for it. It would pause the marketing stream only.
2. Should we check SPF and DMARC for a customer domain? Today only the three DKIM records are asked for. Default: no, not before the first beta.
3. Do broadcasts need a Cloudflare Workflow? `CLAUDE.md` says they run as Workflows. Today one transaction saves the emails and the queue does the rest. Default: keep it, and decide when a send is too large for one transaction.
4. Who asks AWS to move the SES account out of the sandbox, and when? It is by hand, and nothing can send to a customer before it is done.
5. Should there be a route to pause a stream by hand, and a "lift all" for an SES block? Today there is neither. Default: no.

**Not done.** No dashboard, site, MCP server, built-in agent or billing code exists, so the docs say "not built" for each. `docs/SCREENS.md`, `docs/PRD.md` and `docs/API.md` (the contract exists) are not part of this piece: `docs/SCREENS.md` and `docs/PRD.md` are still missing.

## D-149: The team routes: list the people, change a role, remove a person

**Date:** 2027-01-01
**Status:** Proposed. Fourth of five pieces of the round D-146 to D-150. The four roles come from D-016, which Mridu confirmed. The rules below are the agent's choices. Please review once.

**Why.** A person can sign in (D-139) and has a role, but nobody can see who is in an account, change a role or take a person out. An owner needs all three. These are the first routes that change who has access, so the rules about owners must be right from the start.

**What it does**
- **Three new routes**, for a signed-in person only: `GET /v1/team/members`, `POST /v1/team/members/{id}/role` (body `{ "role": "..." }`) and `DELETE /v1/team/members/{id}`. The `{id}` is the `mem_...` ID of the place of the person in the account. The contract and `docs/API.md` have all three.
- **Only an owner or an admin may call them.** A key never can: it has no cookie, so it gets `401 not_signed_in`. There is no key scope for the team, and no MCP tool. The role is checked in `packages/core`, first thing, before the ID is looked at, so a developer or a marketer cannot find out who is in the team.
- **Owners are guarded.** An admin may change a developer, a marketer or another admin, and remove them. An admin may not change or remove an owner, and may not make anybody an owner. Only an owner may.
- **The account always keeps one owner.** The last owner cannot be made anything else and cannot be removed: `409 last_owner`. The check and the change run in one transaction. The owners and the person named are locked in one statement, in ID order. So two owners who step down each other at the same moment cannot leave the account with none. A test runs this race 15 times, and it fails when the lock is taken out.
- **It acts at once.** The role is read from the `members` table on each call, so a demoted person gets `403 missing_role` on the next call with the same cookie. A removed person cannot open the old account on the next call. Their sign-in stays, and the existing repair in `personFromRequest` gives them a new workspace of their own.
- **The log** gets `member.role_changed.<role>` and `member.removed`, with the person as the actor and the `mem_...` ID as the target, in the same transaction as the change. It holds no name and no address. A call that changes nothing (the person had the role already) writes nothing.
- **Safe to call twice.** A second role change says `changed: false`. A second removal says `404 member_not_found`, because the person is gone.
- **Another account's person** gets the same `404 member_not_found` as an ID that does not exist or cannot be ours.
- **The address of each person** is shown in the list, to an owner or an admin of the same account only. It never goes in a log.
- **Three new error codes,** all additive: `member_not_found` (404), `invalid_role` (400), `last_owner` (409).
- **No migration and no new package.**

**Not done**
- **There is no invite yet,** so a second person can only be put in an account by a change in the database. These routes are ready for it. Until then, each real account has one owner, and these routes mostly say `last_owner`.
- **A person who belongs to two accounts** cannot choose between them. `personFromRequest` takes the oldest place. This is older than this decision.
- **The keys of a removed person** stay with the account. An owner or an admin can stop them on the key routes.
- **An email to the person** who was removed or whose role changed.
- **A filter by role** on the list.

**Old tests changed on purpose**
- 52 old test files in `apps/api/src` list every dependency of the app by hand. Each got three unused stubs (`listTeamMembers`, `changeMemberRole`, `removeMember`), as for every earlier route. No check changed.
- `apps/api/src/contract-app.test.ts` got three entries in its tables: the ID prefix of `/v1/team`, the list key of `listTeamMembers`, and a sample body for the role route.
- `tests/access/route-access.db.test.ts` lists the kinds of resource exactly. It got the kind `team`: a prefix (`mem`) and one team member of account B, so the list stays complete. No key route uses it. The team routes are tested in the person tests.
- `tests/approval/lists.test.ts` was **not** changed. It finds every source file that holds the word `listMembers` (the members of a contact list), so the three new names use `listTeamMembers...` instead.
- `tests/access/person-access.db.test.ts` got the three routes in its wiring, a target for each (a developer in the account that is given), and a sample body for the role route, because that route cannot work with an empty body. Mridu approved this one in plain words ("Add a sample request"). Every check in the test stays as strict as before.

**Open questions for Mridu**
1. **May an admin change or remove another admin?** Default: yes. Only owners are guarded.
2. **Should a removal wait for a second person to approve it?** Default: no. The person who calls it is the person who approves, and a key can never call it. This fits "agents prepare, people approve".
3. **Should the keys of a removed person stop at once?** Default: no, because a key belongs to the account.
4. **May a person remove themselves?** Default: yes, unless they are the last owner.
5. **Should the person be told by email?** Default: no.

## D-148: An email to the owners and admins when a stream pauses

**Date:** 2027-01-01
**Status:** Proposed. Third of five pieces of the round D-146 to D-150. It builds the alert of D-016 item 1 and D-018 item 3, which Mridu confirmed. The details below are the agent's choices. Please review once.

**Why.** A paused stream stops mail without a sound. A customer whose password reset emails stop should hear it from us at once, and not from their own customers. Until now the pause was saved and shown by the API, and nobody was told.

**What it does**
- **A timed job** (`alertStreamPauses` in `packages/core`, started by `runPauseAlertJob` in the pipeline Worker) looks at active pauses that nobody was told about. For each, it sends one email to every person who is an **owner or an admin** of the account. A developer or a marketer is not told.
- **Once for each pause.** The new column `stream_pauses.alerted_at` (additive and empty by default) is the mark. The job takes a pause with one update that no other run can win, and only then sends. So two runs at the same time never tell the same people twice. If **no** email could be sent (SES is down, the limiter held the slot, the address is bad), the job gives the pause back, and the next run tries again. If at least one person was told, the pause stays marked. A lost alert is worse than a late one, and a crash between the claim and the send is the only way to lose one.
- **A lifted pause is not told.** A pause that a person lifted before the job ran needs no alert. A new pause of the same stream later is a new row, and it is told.
- **The email goes through the same limiter as every SES call**, as a transactional send, and it is built with the same mail builder. It is a message of ours and not of a customer, so it is not a row of `messages` and it is not counted for any account. The events that SES sends back for it match no message, and the event job already counts and drops those.
- **The words** say the stream, the reason in plain words (`bounce_rate`, `complaint_rate`, `ses_block`), what it means, and what to do. It has a link to the dashboard when the setting is set. It holds no address and no name of a person.
- **Settings, all plain.** `PAUSE_ALERT_FROM` (the address; the job is off until it is set), `PAUSE_ALERT_BATCH_SIZE` (required when on), and optional `PAUSE_ALERT_FROM_NAME` and `PAUSE_ALERT_DASHBOARD_URL` (https only). The code holds no address, no name and no link. A bad value stops this job before it opens the database and names the setting and not the value.
- **The activity log** gets one entry for each pause told, `stream.pause_alerted.<stream>`, by the system, naming the pause only.
- **Nothing is logged with an address.** The log line holds counts only. A scan test keeps it so.
- **The job never holds transactional mail.** It reads nothing of a customer's contacts, suppressions or messages. It cannot pause, lift or change a pause. The transactional send path does not know of it.
- **The job runs last**, in its own loop, so a failure of another job does not stop it, and its failure does not stop them. Old tests pin the other two lists of jobs, so I did not add it to them.
- **Migration:** one nullable column, additive.

**Not done**
- **The banner in the dashboard.** There is no dashboard yet. The API already says which streams are paused (`GET /v1/streams`).
- **A second email when nobody reacts,** an email when a pause is lifted, and an email to people who are not owners or admins.
- **A choice for each person** to turn the alert off. An owner or an admin cannot opt out for now, on purpose: a paused stream is not a promotion.

**Open questions for Mridu**
1. **Which address and domain?** The job needs an address on a domain that SES may send from, for example `alerts@` on our own domain. Please verify the domain in SES and set `PAUSE_ALERT_FROM` before the first deploy. Default: the job stays off.
2. **Should the alert also go to a second address of ours** (so that we know when a customer is paused)? Default: no.
3. **Should a person be able to turn it off?** Default: no.

## D-147: Transactional goes first, and a daily cap for each account

**Date:** 2027-01-01
**Status:** Proposed. Second of five pieces of the round D-146 to D-150. It builds items 4 and 5 of D-018, which Mridu confirmed. The details below are the agent's choices. Please review once.

**Why.** D-018 item 4 says transactional goes first when both streams wait for the send rate. Item 5 says one limiter for the whole SES account, plus a cap for each account, and the caps are settings. Until now the limiter knew two streams and one daily cap for all of marketing, so one customer with a large broadcast could use the whole marketing share of the day, and a broadcast could take the last slot before a password reset.

**What it does**
- **Reserved slots (item 4).** The limiter keeps a bucket of slots (`SES_BURST`) that refills at `SES_RATE_PER_SECOND`. A transactional send needs 1 free slot. A marketing send needs 1 free slot **plus** the reserved slots from `MARKETING_RESERVED_SLOTS`. So when the rate is short, marketing stops while the reserved slots are still there, and the next transactional send takes them at once. If transactional mail keeps the bucket empty, marketing waits. If it does not, marketing uses the rest.
- **A daily cap for each account (item 5).** `MARKETING_ACCOUNT_DAILY_CAP` is the most marketing emails one account may send per UTC day. The limiter keeps one small count for each account that sends marketing. An account over its cap waits until the next UTC midnight (answer `marketing_account_cap`), and other accounts are not slowed. The count goes up only when the whole send is allowed, so a send held by the rate or by the daily cap for marketing is not counted. The count and the slot are saved in one write.
- **Both are optional and both are for marketing only.** Not set means no reserve and no cap for an account. They are read only when a marketing email asks for a slot, so a mistake in them stops marketing and never a transactional send (CLAUDE.md, rule 3). The error names the setting and not the value.
- **The queue passes the account** with a marketing slot (`limiter.trySlot(stream, job.accountId)`). The transactional queue and `packages/core` pass only the stream, so core is unchanged apart from one more word in two lists of reasons. The old scan test pins `deps.takeSlot(stream)`, so I kept it.
- **No migration, no new package, no change to `/v1`.**

**Not done**
- **No cap for each account on transactional mail.** A cap that holds transactional mail is against rule 3, so I did not build one.
- **A reserve is not a queue.** It does not order the sends that wait. It only keeps slots free. That is enough for the rule "transactional goes first", and it is easy to test. A real priority queue would be more work and more state.
- **The count of an account stays in the limiter** and is never deleted. It is one small row for each account that ever sent marketing while the cap was set. If that grows, a clean-up job is a small addition.

**Open questions for Mridu**
1. Should transactional mail have a cap for each account too (for example to stop a broken customer loop from using the whole SES rate)? It would hold transactional mail, so it needs your yes and a rule for what stays allowed. Default: no.
2. What numbers? I recommend about a fifth of the burst for `MARKETING_RESERVED_SLOTS`. For `MARKETING_ACCOUNT_DAILY_CAP`, I cannot pick a number without the plan limits (`docs/BILLING.md`). Default: not set.
3. Should the cap of an account follow the plan of the account later (free gets less)? Default: one number for all accounts, for now.

## D-146: A signed-in person changes things with the cookie

**Date:** 2027-01-01
**Status:** Proposed. First of five pieces of the round D-146 to D-150. Mridu said yes to changing the two old tests that said a cookie never writes (`person-reads-app.test.ts`, `person-reads.db.test.ts`).

**Why.** The dashboard talks only to the public API (CLAUDE.md, "One service layer, three doors"), so every button is an API call. Until now a cookie could read (D-141) and decide approvals and lift pauses (D-139, D-140), and nothing else. A person could not make a list, a key or a draft. This piece gives a person the same write routes as a key.

**What it does**
- **Every route that changes something and is not only for a person takes the cookie.** A call with the cookie and no `Authorization` header gets a caller with the read and write scopes of the role. Three routes (`POST /v1/emails`, `POST /v1/contacts`, `POST /v1/contacts/import`) had their own key check. They now use the one way to find the caller, and a scan test makes sure that stays the only one.
- **Write scopes by role** (`PERSON_WRITE_SCOPES` in `packages/core/src/person-scopes.ts`): owner and admin have all. A developer has `emails:send`, `contacts:write`, `domains:write`, `keys:write`, `lists:write`, `templates:write` and `segments:write`. A marketer has `contacts:write`, `contacts:subscribe`, `contacts:delete`, `broadcasts:write`, `broadcasts:send`, `lists:write`, `templates:write` and `segments:write`.
- **The `Origin` check is the one that exists** (D-139): `authenticatePerson` looks at the whole request, and a change needs a trusted `Origin`.
- **The log names the person.** A caller made for a person has `actorType: "person"` and the user ID as its ID. 22 places that wrote `{ type: "key" }` now use `actorOf(caller)`. 26 rows of the log keep `actorType: "key"` as the default and add `...asPerson(caller)`, which turns it into `person` for a person. A real key adds nothing.
- **The approval gate is not touched.** A person asks, and a person decides, on the person routes. The request names the person.
- **The contract** marks each such route with `personWrite`, the answer codes `not_signed_in` and `invalid_origin`, and `x-altsend-person-write`.

**The choices**
- **Why a spread and not `actorOf(caller).type` in the 26 rows.** Seven old scan tests in `tests/approval` look for the text `actorType: "key"` in the source. The rule is to shape the code to fit an old scan test, not to edit it. The default `key` stays in the text, and the person case overrides it. No old approval test changed.
- **A person cannot withdraw a request.** `withdrawApprovalAs` is pinned to `key` by old scan tests. A person decides (approve or reject) instead, and only an owner or an admin may. So a developer or a marketer cannot take back a request they made.
- **A key that a person makes can never have `keys:write`** (D-100). It is stricter than the role, and it is the rule that already existed for a key. A person route for that key comes later.
- **No daily limit and no approval mode for a person.** They are controls of a key. A person does not get an approval request made for them when they act: the gate asks only where it always asked.
- **Self-approval is allowed.** An owner may ask, and then approve, the same request. The gate is "a person decides", and the log names both steps.

**Not done.** A person route to make a key with `keys:write`, and to resume or change the controls of a key (the core functions exist: D-100). Withdraw by a person. A rule that the person who asked may not decide (four eyes).

**Open questions for Mridu**
1. Is the role table right? Owner and admin do everything. A developer has no consent, delete or broadcast scopes. A marketer has no mail, domain or key scopes. Default: as built.
2. May an owner approve the request that the owner made? Default: yes.
3. Should a developer or a marketer withdraw their own request? Default: no, as built.

## D-145: Opens and clicks in the stats, only when asked for

**Date:** 2026-12-31
**Status:** Proposed. Fifth of five pieces of the round D-141 to D-145. It starts from the owner docs (D-144) and builds on the results of a broadcast (D-142).

**Why.** D-136 and D-142 left opens and clicks out of `GET /v1/stats` and asked Mridu how to show them. The results of one broadcast now show them (D-142), so a dashboard has the numbers for one broadcast but not for an account, a domain, a stream or a day. The question in D-142 was that adding them "would change many answers". The way around it: a new query field, `include=engagement`, that adds one new field. Without it, every answer is exactly as before.

**What it does**
- **`GET /v1/stats?...&include=engagement`** adds `engagement` to the answer, with the same four numbers as the results of a broadcast: `opened`, `clicked`, `likelyMachineOpened`, `likelyMachineClicked`.
- With `interval=day`, each day gets its own `engagement`. With `groupBy=stream`, each stream gets its own. A day with nothing has four zeros.
- All the filters of the stats work: `domainId`, `stream`, `contactId` and `broadcastId`. They work on the email that the open or click belongs to.
- **The queries are in `record-engagement.ts`.** That is the one file allowed to name an open or a click. `read-stats.ts` only calls it, so the old scan tests (D-136) stay as they are and pass.
- The route needs the same scope as before, `emails:read`, and a signed-in person may read it (D-141). It reads only. No activity log entry.

**The choices**
- **Emails, not events.** One email opened five times counts once, the same as in the results of a broadcast. A count of events would grow when a person opens an email again, and would make a bad number for a rate.
- **The time of the open, not the time of the email.** The question for a day is "what did people do on that day?". An email from last month that is opened today counts today. This is not the same as the other numbers of the stats, which use the time of the email, and it is said in `docs/API.md`.
- **A day can add up to more than the whole.** An email that is opened on two days counts on both, and once in the whole. That is a true answer to both questions. The doc says it.
- **`events` does not change.** `events.total` and `events.byType` stay the news of SES. An open or a click never goes in them, so no old number moves, and an old reader that adds them up is not wrong.
- **Machine marks stay apart** (D-136). Nothing counts a likely-machine open as an open. Nothing bills or acts on any of these numbers.
- **A new query field, not a new route.** `include` has one value for now, as `interval` and `groupBy` did (D-121). More values can come later without a new route.

**Not done.** A rate (opens divided by delivered emails). A rate depends on what counts as the base, and that is a question for Mridu. Opens by hour. Opens by link or by contact. Counting a click on one link.

**Open questions for Mridu**
1. Should the answer also give a rate? Default: no, only counts. The base of a rate (sent, delivered, or delivered without likely-machine opens) changes the number a lot.
2. Should the time be the time of the open (built) or the time of the email? Default: the time of the open.
3. Should the numbers be on by default, in the answers of the dashboard? Default: no. A caller asks for them.

## D-144: The owner docs: safeguards, security, testing and billing

**Date:** 2026-12-31
**Status:** Proposed. Fourth of five pieces of the round D-141 to D-145. Docs only: no code, no test, no package, no migration.

**Why.** `CLAUDE.md` sends each kind of task to an owner doc: `docs/SAFEGUARDS.md`, `docs/SECURITY.md`, `docs/TESTING.md` and `docs/BILLING.md`. None of them existed, so each session had to find the same facts again in 140 decisions, or guessed. `CLAUDE.md` says that a session that first needs a doc creates it, with a status line.

**What was written**
- `docs/SAFEGUARDS.md`: the two promises, a table of every safeguard that is built (with the decision that holds the reason), a list of what is **not** built, and the rules for changing a safeguard.
- `docs/SECURITY.md`: secrets, API keys, sign-in, customer data, outside news, production and test environments, a table of threats and where each is met, and what is not done.
- `docs/TESTING.md`: the kinds of test, the commands, the rules for writing a test, how a piece is proved with planted bugs, what CI runs, and what is not built (journeys, size budgets, coverage).
- `docs/BILLING.md`: the rules that are settled, what exists for counting active contacts, the costs that we know, seven questions that Mridu must decide, and a plan for how billing will be built.

**How the docs were checked.** Each claim was read from the code or from a decision. Where the code does not do a thing (for example the pause alert, the first-broadcast review and the free-plan card), the doc says "not built".

**Open questions for Mridu**
1. The seven billing questions in `docs/BILLING.md`. Billing cannot be built without them.
2. Should `pnpm test:safeguards` also run `tests/safeguards`? Today it runs `packages/safeguards` only (`docs/TESTING.md`).
3. Who reviews the first broadcast of an account, and how? `docs/SAFEGUARDS.md` lists it as not built.

## D-143: A test outbox, on only when ENV is test

**Date:** 2026-12-31
**Status:** Proposed. Third of five pieces of the round D-141 to D-145. No new package, no migration.

**Why.** CLAUDE.md says that tests never call SES, that `pnpm dev` runs with SES stubbed, and that "the test outbox works only when `ENV=test`, and a test proves production cannot use it". No outbox existed. Each runtime test faked SES with its own `fetch`, and a journey test (Playwright) had no way to read the email that Alt Send would send.

**What was built**
- `packages/email/src/test-outbox.ts`: `isTestEnvironment` (true only for the exact text `test`), `storeInTestOutbox` (saves the raw email in R2 as `test-outbox/{message ID}.eml` and answers as SES does, with the SES message ID `test-{message ID}`) and `readFromTestOutbox`.
- `apps/pipeline/src/sender.ts`: `senderFor(env)`. When `ENV` is `test` it uses the outbox and needs no SES setting. In every other case it reads the SES settings and sends through SES, and throws on a missing setting as before. Both queue paths (transactional and marketing) use it, so the rate limiter, the pauses and the checks still run in a test environment, and only the last step changes.
- `apps/api/src/test-outbox-app.ts`: `GET /test/outbox/{message ID}` gives back the raw email. The API Worker mounts it only when `ENV` is `test`. In any other environment the path is an unknown route, the same as any other, so a test cannot tell it from a route that never existed.
- `ENV` joins the settings type of the queue Worker and the API Worker. It is the same `ENV` that `.dev.vars.example` already has (`development`).

**How production is kept out**
1. One check for the whole system: `isTestEnvironment(env.ENV)`. A scan test (`tests/safeguards/test-outbox.test.ts`) fails if any other code reads `ENV`, or if the check uses a lowercase, a trim or a "contains".
2. A scan test fails if a committed Worker config (`wrangler.jsonc`) or a workflow sets `ENV`, and if an example settings file sets `ENV=test`.
3. A scan test holds the list of files that name the outbox.
4. Tests in the Cloudflare runtime send through both queue Workers with `ENV` set to nothing, an empty text, `Test`, `testing`, `production` and `development`, and show that SES is called and nothing is saved in the outbox.
5. `docs/DEPLOYMENT.md` already says "Do not set `ENV` in production", and now says what `ENV=test` does.

**Not covered.** The domain check (a timed job) still talks to SES, because it asks SES about a domain and not about an email. A test environment needs a fake for that, and that is left open.

**Old tests changed on purpose.** None. Tests were added to `queue-worker.workers.test.ts` and `marketing-queue.workers.test.ts`. No test was removed or loosened.

**Open questions for Mridu**
1. The outbox keeps the whole email, with the address, until someone deletes it. Should a timed job delete old outbox files? Now nothing does, and the bucket of a test environment should be its own. Never point a test environment at the production bucket.
2. `pnpm dev` is described as "SES stubbed". Should a local run set `ENV=test` by default? Now it does not, because a local run may want to call a real SES sandbox. It is one line in `.dev.vars` to turn on.
3. Should the outbox have a list route (all emails of an account), so a journey test needs no message ID? Now it reads one email by ID only.

## D-142: Opens and clicks in the results of a broadcast

**Date:** 2026-12-31
**Status:** Proposed. Second of five pieces of the round D-141 to D-145. No new package, no migration, no new setting.

**Why.** The results of a broadcast showed the six states of its emails, but not what people did with them. Tracking has stored `opened` and `clicked` events since D-136, and `GET /v1/events` can search them, but nothing counted them for a broadcast.

**What was built**
- `GET /v1/broadcasts/{id}/results` has a new field `engagement` with four numbers: `opened`, `clicked`, `likelyMachineOpened` and `likelyMachineClicked`. The field is new and the route is the same, so this is additive (CLAUDE.md, rule 8).
- Each number counts distinct emails, not events. A repeat open is one open.
- What looks like a program (D-136) is counted apart and never in `opened` or `clicked`. An email with both kinds counts in both.
- One more query, in the account of the key, joined to the emails of the broadcast. It needs no new scope: `broadcasts:read` is enough, as for the other numbers.
- The query lives in `packages/core/src/record-engagement.ts` (`countBroadcastEngagement`), the one file of core that knows about opens and clicks, so the scan tests of D-136 hold without a change. The results code calls it and names no open or click itself.

**Why not in `GET /v1/stats`.** Stats leave out opens and clicks on purpose (D-136, so nothing bills or acts on them). To add them there would change the shape of every nested answer (day, stream) and many exact tests. It is left for a decision.

**Old tests changed on purpose.** Three tests that list the whole answer exactly got the new `engagement` item with zeros, and a comment: two in `packages/core/src/broadcast-results.db.test.ts` and one in `apps/api/src/broadcast-results.workers.test.ts`. The fake answer in `apps/api/src/broadcast-results-app.test.ts` has the new field, because its type needs it. No check was removed or loosened.

**Open questions for Mridu**
1. Should `GET /v1/stats` also count opens and clicks, apart from the news of SES? It would change many answers.
2. Should a rate (opened divided by delivered) be in the answer? Now it is not: the numbers are enough to work it out, and a rate needs a rule for the programs.

## D-141: A signed-in person may read with the cookie

**Date:** 2026-12-31
**Status:** Proposed. First of five pieces of the round D-141 to D-145. No new package, no migration, no new setting.

**Why.** After D-139 and D-140 a person could sign in, approve and lift a pause, but could not see anything. Every read route needed a key, so the dashboard had nothing to show. The rule is that the dashboard talks only to the public API (CLAUDE.md, Architecture invariants), so the answer is to let a person call the same read routes, and not to make a second set of routes.

**What was built**
- A call with the sign-in cookie, no `Authorization` header and the method GET may call 40 of the 42 GET routes. The other two are `GET /v1/me`, which already has its own person route, and `GET /v1/account/limits`, which is about the limits of a key (the list is `PERSON_READ_EXCLUDED` in `apps/api/src/person-reads.ts`).
- Core has one new file, `packages/core/src/person-scopes.ts`. `PERSON_READ_SCOPES` gives each role a list of read scopes, and `readerFor(person)` makes the caller that the read route sees. Only scopes that end in `:read` are in the list, and a test holds it so. A person never gets a write scope from a cookie.
- The route checks the scope as it does for a key. Core checks it again. So the role decides what a person reads, through the same code as a key.
- A key in the header always wins. A wrong key, or a header that is not a key, gives `401 invalid_key` and the cookie is not looked at. A cookie never opens a route that writes, because only GET is allowed.
- The contract table marks each such route `personRead`, the API bundle shows `security: [apiKey, session]` and `x-altsend-person-read: true`, and `not_signed_in` is in the error list of the route.
- Reads are not written to the activity log (D-054), so a person's read leaves nothing there either.

**Roles.** Owner, admin and developer read every read scope. A marketer reads all but `keys:read`, so a marketer does not see the list of keys. This is a proposal.

**Old tests.** No old test was changed. `route-access.db.test.ts` already loops over key routes only (D-139), so it still holds.

**Tests.** 6 core tests for the scope list, 11 route tests with fakes, 11 tests with a real database (`tests/access/person-reads.db.test.ts`), and 1 test in the Cloudflare runtime. 28 bugs planted on purpose were all caught.

**Open questions for Mridu**
1. Which roles read what? Now: a marketer does not read keys. Should a developer or a marketer read less, for example the account or the usage?
2. Should a person see the key-only limits route in some form? Now it is key-only, because it describes the limits of a key.
3. The cookie read route does not check the `Origin` header, because a GET changes nothing. A site that is not ours cannot read the answer in a browser, because of the browser's same-origin rule, as long as we send no open CORS header. We send none. Please confirm that the dashboard and the API share one site, or tell me the site of the dashboard.

## D-140: A person approves, rejects and lifts a pause

**Date:** 2026-12-31
**Status:** Proposed. Second of five pieces of the round D-139 to D-143. It is stacked on D-139 (sign-in). No new package, no migration, no new setting.

**Why.** "Agents prepare, people approve" had a gate in core (`decideApprovalAs`, `liftStreamPause`, D-052 and D-098) and tests for it, but no door that a person could use. A key could ask for an approval and read it, and nobody could decide it. With sign-in (D-139) a person can now be known, so the gate can be opened from the API, and later from the dashboard.

**What was built**
- **`POST /v1/approvals/{id}/approve`** and **`POST /v1/approvals/{id}/reject`.** Body `{ "note"?: string }`. Answer `{ id, status, changed }`.
- **`POST /v1/streams/pauses/{id}/lift`.** Answer: the pause, with `changed`.
- **Core:** a new function `liftPauseAs` that lifts one pause by its ID. `liftStreamPause` takes a stream and lifts its active pause. A dashboard shows a list of pauses, so a person lifts the one they see. The rules are the same, and one statement finds the pause by ID and lifts it, so a call that names an old pause never lifts a newer one on the same stream.
- **The routes only call core.** They add no rule of their own. They check who is calling (cookie, then trusted `Origin`), the shape of the ID and the body, and pass the person to core. Core checks the role, the account and the state.
- **The contract table** lists the three routes with `roles: ["owner", "admin"]` and no scopes.

**How it keeps the two promises**
- **Agents prepare, people approve.** A key never opens these routes: it has no cookie, so it gets `401 not_signed_in`, even a key with every scope. A developer and a marketer get `403 missing_role` from core. The call needs a trusted `Origin`, so another web page cannot use a person's browser to decide. Nothing here releases a held send by itself: an approval only lets the action run once, and the action still has to ask.
- **Transactional mail is never held.** Lifting a pause only makes a stream send again. Nothing here holds a send.
- **Personal data.** The log names the person and the request or pause by ID. It holds no note, no summary and no address.

**Tested.** Core, with a real database: 13 tests for `liftPauseAs` (roles, key, other account, other stream, an older pause, five calls at once). The routes, with fakes: 27 tests. The Worker in the real runtime: approve, reject, lift, and the refusals. `tests/access/person-access.db.test.ts` now works on a real target for each route: every listed role gets in, every other role gets `403 missing_role`, no cookie or a key gets `401`, a bad `Origin` gets `403`, another account's thing gets the same `404` as a missing one, and in each refused case the request or the pause is unchanged.

**Core wrappers.** `approveApprovalAs` and `rejectApprovalAs` in `packages/core/src/approvals.ts` call `decideApprovalAs` with the decision set. The API calls these two, so the old rule still holds that no app names `decideApprovalAs`.

**Old tests changed on purpose.** Mridu said yes in plain words in this session. Each says now "only a signed-in person, never a key", where it said "no route at all". None was skipped or removed, and the count of tests did not shrink (one test was added).
- `tests/approval/approval-gate.test.ts`: "has no API route that makes, approves or rejects a request". The exact list of routes on approvals now has `POST /v1/approvals/:id/approve` and `/reject`, and the filter for the words approve, reject and decide finds exactly those two. A new test in the same file holds both routes (and the lift route) to `deps.authenticatePerson`, never `callerOf` or a scope, and holds their dependencies to a `PersonCaller`.
- `tests/approval/contact-changes.test.ts`: "has only these routes for contact changes, and no route that approves". The two routes are named as the only ones allowed.
- `apps/api/src/approvals-app.test.ts`: "has no route to approve / reject / decide a request, for a key". `decide` stays as it was. `approve` and `reject` now say: a key gets `401 not_signed_in` on POST, is not looked up as a key, and gets `405` on any other method.
- `apps/api/src/approvals.workers.test.ts`: "has no route that makes or decides a request, and a read key changes nothing". `approve` gives a key a refusal (`500` in this test, where no sign-in settings exist, and `not_signed_in` in a real Worker), and `405` for other methods. The request still waits.
- The other approval tests (withdraw, draft, send, domain) failed at first because of where I put the new code and how I called core. I changed the code to fit them, and did not change those tests.

**Open questions for Mridu**
1. **Who may lift a pause?** Today it is an owner or an admin, as D-052 says. A pause that came from a complaint rate may need more care than one from an SES block. Should some reasons need the owner only?
2. **No "undo" for a decision.** A decided request cannot be changed: a new request is needed. This is as built in D-098. Do you want a short time in which a person can change their mind?
3. **A person decides alone.** There is no second person. A one-person account is the common case, so this is fine for the beta. A larger team might want two people for a broadcast.
4. **No list of "waiting for me" with a count yet.** `GET /v1/approvals?status=pending` does it today, with a key. A person route for the list is not built, because the dashboard can use the key route only with a key. The dashboard needs read routes for a person. This is the next gap.

## D-139: Sign-in for people, with Better Auth

**Date:** 2026-12-31
**Status:** Proposed. First of five pieces of the round "Pick next five" (D-139 to D-143). It starts from `main`. Until now only a key could call the API. A person had no way to sign in, so the four roles (owner, admin, developer, marketer) had no use outside tests.

**Package approval.** Mridu approved three new packages in this round, and no others: **Better Auth** (this entry), the **Cloudflare Agents SDK** and **Polar**. `better-auth` is pinned to the exact version 1.7.32 in `packages/auth`. The other two are not added yet.

**What was built**
- **Four sign-in routes under `/auth`:** `POST /auth/sign-up/email`, `POST /auth/sign-in/email`, `POST /auth/sign-out` and `GET /auth/get-session`. They are for the dashboard. Every other path of the library (change email, list sessions, reset by email, social sign-in) answers `404 not_found`, because none of those is a promise of this API. The list is in `apps/api/src/auth-app.ts`. A new route needs a new entry and a decision.
- **One error shape.** The library answers in its own shape. The door changes every refusal to ours: `invalid_credentials` (401), `invalid_origin` (403), `too_many_requests` (429), `invalid_request` (400), `not_found`, `method_not_allowed`. A fault of the library gives `internal_error` and no detail. The log names the kind of fault and nothing a person typed.
- **`GET /v1/me`** says who is signed in: user ID, account ID, role, name and email. It is the first route for a person. A key gets `401 not_signed_in` there, and a cookie gets nothing on a key route. A key never has a role and a person never has a scope.
- **Roles in the contract.** A route in the contract table can have `roles` instead of `scopes`. The bundle shows it with a second kind of login (`session`, a cookie) and `x-altsend-roles`.
- **One workspace per person.** A new person gets an account and a `members` row with the role `owner`, made in one transaction with one log entry (`account.created`, no name or address in it). A lock per person makes sure two calls at once make one workspace. If a sign-up stopped before the workspace was made, the next call repairs it.
- **The role comes from Postgres, never from the request.** `members` holds the role. A change there is seen on the next call. The cookie only proves who the person is.
- **A call that changes something needs a trusted `Origin`.** The list is `AUTH_TRUSTED_ORIGINS` plus the address of the API. A cookie alone is not enough, so another web page cannot use a person's browser to change things. A call that only reads can come from anywhere.
- **Cookies:** `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, and the `__Secure-` start. Sessions last 7 days and renew once a day.
- **Passwords:** 12 to 128 characters. Only a hash is stored. Guesses are slowed down: 5 sign-in tries a minute and 10 sign-ups an hour from one network address. The count is kept in Postgres (table `rate_limit`), not in memory and not in KV.
- **Own settings, own "not set up" answer:** `BETTER_AUTH_SECRET` (secret, 32 characters or more), `AUTH_BASE_URL` (the public address of the API, https) and `AUTH_TRUSTED_ORIGINS` (optional). A bad setting stops sign-in only, and a bad `/v1` setting never stops sign-in. A key call never reads these settings.
- **Telemetry is off.** Nothing goes to the makers of the library.
- **Database (additive only, migration 0041):** tables `user`, `session`, `account`, `verification`, `rate_limit`, `members` and the type `member_role`. IDs use our prefixes (`usr_`, `ses_`, `aut_`, `vrf_`, `rlm_`, `mem_`), made by `generateId`. `CLAUDE.md` has the new rows.

**How it keeps the two promises**
- **Agents prepare, people approve.** A person route is never reachable by a key, and a key route never by a cookie. No route here sends a broadcast or releases a hold. The next piece (D-140) adds the person routes that approve, and they will need this origin check.
- **Transactional mail is never held.** Nothing in the send path changed.
- **Personal data.** The tests use made-up people at `example.org`. The log holds IDs only.

**Tested in the real runtime.** `apps/api/src/sign-in.workers.test.ts` signs up, signs in and calls `/v1/me` through the real Worker in workerd, with the real password hash and a real Postgres. The same flows run with plain Node in `packages/auth`. `tests/access/person-access.db.test.ts` is the access test for person routes.

**Old tests changed on purpose.** `tests/access/route-access.db.test.ts` now loops over the routes that a key can call. Before, it looped over all routes, and a person route has no key to test. Every key route stays in it, and the person routes have their own test file. The test that lists the ID prefixes, and the contract tests, got the new items.

**Open questions for Mridu**
1. **No email check and no reset by email yet.** Nothing can send a system email until SES is set up. Anyone can sign up with any address, and a person who forgets a password has no way back. When should we build it? It needs a sender for our own mail.
2. **Open sign-up.** Today anyone can make an account. Should it stay open for the beta, or need an invite?
3. **Password hashing in a Worker costs CPU.** It works in the tests. We must check the time on the real platform before the first deploy.
4. **The network address of a person is stored** in the session and in the rate limit rows. That is personal data. Ask a lawyer how long to keep it. The rate limit rows should be cleaned by a job. This is not built.
5. **One workspace per person.** The tables allow many, and the lookup takes the oldest. There is no way to pick one yet.
6. **Sign-in events are not in the activity log.** Only the first workspace is. Do you want a log of sign-ins?
7. **A `Secure` cookie needs https.** On this machine, with http, the dashboard cannot sign in unless it runs on `localhost`. The dashboard is not built yet.

## D-138: Access tests for every route

**Date:** 2026-12-31
**Status:** Proposed. Fifth of five pieces of the round "Pick next five" (D-134 to D-138). It is stacked on D-137. `CLAUDE.md` names the script `pnpm test:access`, but the script and the tests did not exist.

**Why.** Two rules decide who sees what: a key needs the right scope, and another account's resource is `404`, never `403` (tenant isolation). Both were tested route by route, with fake data. Nothing tested all routes together, with a real database. A new route that forgets its scope check, or a query that forgets the account filter, would pass every old test.

**What was built (tests only: no migration, no setting, no new package, no route change)**
- **`pnpm test:access`** runs `tests/access`. The same tests also run in the database job of CI, because the file is named `*.db.test.ts` (`pnpm test:db`).
- **One test file, `tests/access/route-access.db.test.ts`.** It builds the real app for every route in the contract table (`apps/api/src/contract/routes.ts`), with the real core function and a real Postgres behind it, and real keys. The contract table is already held to the routes that exist by `contract-app.test.ts`, so a new route is in this test as soon as it is in the table.
- **For every route (about 90):**
  1. No key, a malformed key, an unknown key and a revoked key all get `401 invalid_key`, and nothing is written.
  2. A key that has every scope except one needed scope gets `403 missing_scope`, for each needed scope. The refused call writes no log entry.
  3. A key that has only a scope the route does not need gets `403`.
  4. A key with exactly the needed scopes gets past the scope check.
  5. For a route with `{id}`: the resource of another account gets `404`, never `403`, and the answer is the same words as for an ID that does not exist (with the ID taken out). So a key cannot find out whether an ID exists in another account.
- **After all of that**, one test checks that every row that account B owns is unchanged, and that nothing was written to its log.
- A key with no scope at all cannot be made (`createApiKey` refuses it), so that case is not a test.
- The check that account B is unchanged leaves out the time of a pause lift. An old test in `packages/core/src/broadcast-send.db.test.ts` lifts the marketing pauses of every account, and all database tests share one database. I did not change that old test.

**How it keeps the two promises**
- **Agents prepare, people approve.** A key that lacks `broadcasts:send` or an approval scope is refused on every route that needs it. The approval gate itself is tested in `tests/approval`.
- **Transactional mail is never held.** Nothing changes in the send path.
- **Personal data.** The fixtures are made-up people at `example.org`. The tests read no secret and log nothing.

**What it does not cover**
- The public doors `/t/*` and `/unsubscribe/*`. They need no key. A signed link is their only proof, and they have their own tests.
- Roles (owner, admin, developer, marketer) and the dashboard. They need sign-in, which is not built.
- MCP tools. They do not exist yet. When they do, they must go through the same core functions, and this test should call them as well.

**Break tests.** 19 planted bugs. 13 were caught by this test file alone: the account filter taken out of 11 "get one" functions, the revoked-key check taken out, and a wrong scope name. **6 were not caught by this file, and each one is hidden by a second check in another layer:** a scope check taken out of one core function (the route checks it too), and the account filter taken out of the second step of a change or of a withdrawal (the first step already refuses). They were caught by the Workers tests. This is how the code is built on purpose (two layers), so those 6 are the same result as the real code in this test.

**Open questions for Mridu**
1. **Should `pnpm test:access` be its own required check on a PR?** Today it runs inside the database job, so it is already required if that job is.
2. **Should the tests of the second layer be stronger**: call each core function without the route, to prove that core refuses on its own? Today a missing scope is caught by the route first.
3. When MCP tools and roles are built, this test must grow to cover them.

## D-137: A preview of a template

**Date:** 2026-12-31
**Status:** Proposed. Fourth of five pieces of the round "Pick next five" (D-134 to D-138). It is stacked on D-136. A broadcast already has a preview (D-116). A template did not, so the only way to see how a template reads was to send an email.

**Why.** "Agents prepare, people approve" works best when an agent can show a person exactly what will go out before anything is sent. An agent that writes a template with `{{firstName|friend}}` should be able to show the result for a made-up person, and a person should be able to check it, with no email sent and no draft saved.

**What was built (no migration, no setting, no new package, no MCP tool)**
- **One new route, `POST /v1/templates/{id}/preview`.** Scope `templates:read`. Body: `{ "values": { … } }`, or `{}`. The answer is `{ id, subject, text, html }`.
- **The same words as a send.** It calls the same function as a send with a `templateId` (`fillTemplateForSend`). So the same checks on the values, the same escaping, the same refusal for a name with no value and no fallback. The preview cannot show one thing while a send does another.
- **It only reads.** It sends nothing, saves nothing, and is not written to the activity log (D-054). Tests check that the template, the messages and the log are the same after a preview.
- **Tenant isolation.** A template of another account, a missing template and a bad ID all give the same `404 template_not_found`. A key without `templates:read` gets `403` before the ID and the body are read.
- **The built-in name `email` is not filled** by a preview, because there is no address. Give it in `values`. `firstName` and `lastName` are plain values for a preview, as for a send.
- The answer has no footer and no unsubscribe link. Those belong to a broadcast, and `GET /v1/broadcasts/{id}/preview` shows them.

**How it keeps the two promises**
- **Transactional mail is never held.** It touches no send path, no queue, no limit and no pause.
- **Agents prepare, people approve.** It cannot send, queue or approve anything. It makes it easier for a person to check what an agent prepared.
- **Personal data.** The error for a bad value says which value, never what it holds. The log has nothing new.

**Old tests changed on purpose.** Every old route test builds the whole list of dependencies of the app, so each one got one more throwing entry, `previewTemplate`, which proves that the old routes never call it. The two lists in `apps/api/src/contract-app.test.ts` (the body of each route, and what each dependency answers with) got one row each. No check was removed or loosened.

**Open questions for Mridu**
1. **Should a preview take a contact ID** and fill the placeholders from that contact's real name and fields, as a broadcast does? I left it out: the details of a real person would go into an answer, and an agent could use it to read a contact in a way no other route allows. Values you give are enough for now.
2. **Should a preview take the HTML in a `Content-Type: text/html` form**, to open it in a browser? Not built.
3. **Should the preview list the names that the template uses**, so a person knows which values to give? Now an error names the ones that are missing (up to 10).
4. **The error text says "A send can have at most 20 values"** because the check is shared with the send. It is true here too, but a preview-only message is a small change.

## D-136: Open and click tracking, with a mark for likely programs

**Date:** 2026-12-31
**Status:** Proposed. Third of five pieces of the round "Pick next five" (D-134 to D-138). It is stacked on D-135. CLAUDE.md says that Apple Mail Privacy Protection and link scanners fake opens and clicks, so they must be marked and never billed or acted on. Nothing marked or measured them before, because nothing recorded an open or a click.

**Why.** A customer who sends a newsletter wants to know if it was read. Every other email platform shows opens and clicks. The honest way to do it is to record what we see, mark what looks like a program, and let nothing depend on it.

**What was built (migration 0040, three optional settings, no new package, no new `/v1` route, no MCP tool)**
- **Tracking is off by default.** The setting `TRACKING_ENABLED` must be `true`. Only the words `true` and `false` are accepted, so a typo cannot turn it on or off in silence. A bad value stops the marketing queue before it reads a message, and the error names the setting and not the value.
- **Marketing HTML only.** The marketing delivery job adds a one-pixel picture (`/t/o/…`) and wraps each `http` or `https` link (`/t/c/…`) after the placeholders are filled and **before** the unsubscribe footer is added, so the unsubscribe link is never wrapped. The text part is not changed. The transactional job has no part in it, and a scan test checks that.
- **Signed links, same host and secrets as the unsubscribe link.** An open link holds the message ID and a signature. A click link holds the message ID, the address that the person goes to, and a signature over both. So there is **no open redirect**: nobody can make a link to an address of their own choice. A signature starts with `open:` or `click:`, so a tracking link never fits the unsubscribe page and the other way round. The reader accepts only the one spelling that we write, and checks the address again against the rules for a trackable address.
- **Two public routes in the `api` Worker**, on their own door (`/t/`) with their own settings, so a bad tracking setting never stops `/v1`, and a bad `/v1` setting never stops a link. `GET /t/o/<token>` always answers a transparent GIF (a bad token cannot be told from a good one). `GET /t/c/<token>` answers `404` for a bad token, and `302` to the signed address for a good one. A `HEAD` request records nothing. Other methods get `405`. A failed save never stops the answer. Every answer is `no-store` with `Referrer-Policy: no-referrer`.
- **Events.** Migration 0040 adds the values `opened` and `clicked` to `email_event_type` and a column `email_events.likely_machine` (default false). Additive. `recordEngagement` in `packages/core` saves one event, marketing mail only, in the account of the message. It changes nothing else: no status, no contact, no suppression, no activity log entry. The same open of the same email in the same hour, by the same kind of reader (person or program), is one event, so a reload or a scanner cannot fill the table.
- **The mark `likelyMachine`** (in `packages/safeguards`). True when there is no User-Agent or it names a program or scanner; when the network name has a word from `TRACKING_MACHINE_NETWORKS` (default `apple`); or when the request came `TRACKING_MACHINE_MIN_SECONDS` seconds or less after the send (default 10), before it, or when the send time is unknown. It is a pure function. It is a guess, and the docs say so.
- **Where they show.** `GET /v1/events` and `GET /v1/events/{id}` get the types `opened` and `clicked`, a new field `likelyMachine` on every event, and a query filter `likelyMachine=true|false`. They are **not** in `GET /v1/stats` and not in the `events` of one email.
- **Not saved:** the User-Agent, the network name, the address of the person, and the address that was clicked (only a short fixed code of it is used to tell one link from another in the same hour).

**How it keeps the two promises**
- **Transactional mail is never held, and never tracked.** `recordEngagement` refuses a transactional message. The delivery job for transactional mail does not know about tracking. Tracking can never hold, delay or block any send: a tracking failure only means a missing event.
- **Agents prepare, people approve.** No key, tool or agent can start tracking or record an event. The routes are public links that need a signature. There is no new MCP tool and no new `/v1` route.
- **Nothing acts on an open or a click.** A scan test lists the files that name `opened`, `clicked` or `likelyMachine`, and checks that the code that sends, bills, blocks, pauses or warms up names none of them. It also checks that every other reader of the events table names the types that it needs.
- **Personal data.** No log line has an address, a token or an address of a page. The log has only fixed event names.

**Old tests changed on purpose.** Added `likelyMachine: false` to the exact event shape in: `apps/api/src/get-event-app.test.ts`, `search-events-app.test.ts`, `search-events-contact-app.test.ts`, `search-events-domain-app.test.ts`, `search-events-stream-app.test.ts`, `get-event.workers.test.ts`, `search-events.workers.test.ts`, `packages/core/src/get-event.db.test.ts` and `search-events.db.test.ts`. In two of them, the "type we do not know" row used `opened`, which is now a type, so it uses `viewed`. Two old scan tests for the delivery job (one in `tests/safeguards/templates.test.ts`, one in `tests/safeguards/unsubscribe-footer.test.ts`) were **not** changed: they need one exact line in the delivery job, so I shaped the code to fit them. No check was removed or loosened.

**Open questions for Mridu**
1. **Should tracking be on by default?** I built it off. Tracking an open is personal data in some places, and in the EU it can need consent. Ask a lawyer, then set `TRACKING_ENABLED`.
2. **Should a customer choose per account or per broadcast?** Now it is one setting for the whole platform. A per-account switch needs a settings screen.
3. **The list of programs is a guess.** `apple` as a default network name, ten seconds, and the User-Agent words are my choice and not measured. They will need to be tuned with real mail. They are settings, except the User-Agent words, which are in code.
4. **Should stats include opens and clicks, with real and likely-machine counts apart?** I left them out, so a fake open cannot give a wrong number. Adding them is a small change once you decide how to show the two counts.
5. **Should we keep the address that was clicked?** Now we do not, so a customer cannot see which link was clicked. A "top links" view would need it.
6. **Is one event per hour right?** It keeps the table small. A customer who wants every open would need a different rule.
7. **Links never expire.** Mail is read for months. Changing the secret needs the old one in `UNSUBSCRIBE_PREVIOUS_SECRETS`, as for the unsubscribe link.
8. **Plain-text mail is not tracked** (no picture is possible, and a wrapped link in text looks like spam).

## D-135: Blocking an address for marketing after a run of soft bounces

**Date:** 2026-12-31
**Status:** Proposed. Second of five pieces of the round "Pick next five" (D-134 to D-138). It is stacked on D-134. D-012 says that one soft bounce does not suppress. This adds the next step that D-012 left open: what to do with an address that keeps soft-bouncing.

**Why.** A soft bounce means a delivery failed for now: a full mailbox, a server that is down. One is normal. A run of them, with no delivery in between, means the address is not working. If we keep mailing it, mailbox providers learn that we send to dead addresses, and our name gets worse for every customer.

**What was built (migration 0039, two optional settings, no new package, no new route, no MCP tool)**
- **A rule, off by default.** Two settings, `SOFT_BOUNCE_LIMIT` (2 to 100) and `SOFT_BOUNCE_WINDOW_DAYS` (1 to 365). Both or neither. The numbers are not in the code.
- **What counts.** Soft bounces on **different emails** to the same contact, in the window, with **no delivery** to that contact after the first of them. The count is read from the stored events, never from a counter, so a repeat of the same news cannot count twice.
- **What happens.** The address gets a suppression with the new reason `soft_bounce`. Its scope is **`marketing`**. The one writer of suppressions, `suppressAddress`, does it, and the log gets `address.suppressed` by the system, as for a hard bounce.
- **When it is checked.** After the event is saved, so the event counts itself. A repeat of the same event checks again, so an event that was cut off half way still ends with the address blocked.
- **A bad setting never holds back news.** The job that saves SES news reads the settings in a `try`. A half-set or bad value turns the rule off for that batch, and the log line has `softBounceSettingInvalid: true`. A hard bounce or a complaint in the same batch is still saved and blocked.
- **Migration 0039:** one new value in the enum `suppression_reason`. Additive.
- **API:** the value `soft_bounce` is now a possible `reason` in `GET /v1/suppressions` (the filter and the answer). Nothing is removed or renamed.

**How it keeps the two promises**
- **Transactional mail is never held.** The block has the scope `marketing`, and a transactional send looks only at scope `all`. A full mailbox cannot stop a password reset for good. The soft-bounce code is read by no send, queue or delivery code. A scan test checks both.
- **Agents prepare, people approve.** The rule runs in the job that saves SES news. No key, agent or tool can start it, and it sends nothing.
- **Personal data.** The log line has counts only, and the new log entry names the suppression by ID.

**Old tests changed on purpose.** Two exact lists of the reasons of a suppression got `soft_bounce`, as an added row: `apps/api/src/list-suppressions-app.test.ts` and `packages/core/src/list-suppressions.db.test.ts`. No check was removed or loosened.

**Open questions for Mridu**
1. **Should the rule block all mail, as a hard bounce does?** I chose marketing only. There is no way to remove a block yet (CLAUDE.md, rule 4: nothing re-adds a suppressed address), so a block of all mail from a full mailbox would be for good.
2. **What numbers?** I suggest 3 soft bounces within 7 days. Nothing is set until you set it.
3. **Should a person see why?** The suppression list shows the reason `soft_bounce`. A "why" in words belongs in the dashboard.
4. **Should an address that was blocked be freed again after some weeks?** Not built, because nothing re-adds or frees an address.
5. **A late soft bounce** is checked against a window that ends at its own time. The next soft bounce catches any run that this one missed.

## D-134: A reply-to and tags on a transactional email

**Date:** 2026-12-31
**Status:** Proposed. First of five pieces of the round "Pick next five" (D-134 to D-138). It is the first branch of a new stack. It comes from `main`.

**Why.** A company that sends a receipt wants a reply to reach its support team, not a no-reply address. It also wants to group emails ("receipts", "password resets") and find them later. `POST /v1/emails` had neither.

**What was built (additive, no new scope, no new package, no MCP tool)**
- **`replyTo` on `POST /v1/emails` and on each email of `POST /v1/emails/batch`.** One plain address, lower case. It is built as the `Reply-To` header by the one MIME builder. The builder refuses a bad address, a name, a list, or a line break, so a header cannot be added by text.
- **`tags` on the same two routes.** At most 5, each 1 to 40 characters from a small set (letters, digits, `_`, `-`, `.`). A tag that comes twice is kept once. Case matters.
- **Both are saved on the message** (migration 0038: `messages.reply_to`, `messages.tags`, both additive). The queue job reads them from Postgres, so a retry builds the same email. The database also refuses more than 5 tags and a reply-to with capital letters.
- **Read back:** `replyTo` and `tags` are in `GET /v1/emails` and `GET /v1/emails/{id}`.
- **Find by tag:** `GET /v1/emails?tag=receipt`. An exact match on the whole tag. It is a value in a query, never a pattern.
- **Two new error codes:** `invalid_reply_to` and `invalid_tags`, both 400, and the `field` names the input. The error never repeats the tag.

**How it keeps the two promises**
- **Transactional mail is never held.** Both fields are checked before anything is read from the database. Neither reads a plan, a limit or a stream setting. A reply-to is never a recipient, so a suppressed or free-mailbox reply-to does not stop a send. Only the usual stops do.
- **Agents prepare, people approve.** Nothing here sends a broadcast or releases a hold. A tag or a reply-to cannot trigger a tool.
- **Personal data.** A tag is never written to the activity log or to any log, and the docs say it is not a place for personal data. The reply-to is saved on the message, as the from address is.

**Old tests changed on purpose.** Eight old tests list the exact fields of an email, so the two new fields were added: six API fixtures and two exact-shape tests in `packages/core` (`get-message.db.test.ts`, `list-messages.db.test.ts`), and two new rows were added to the list of core error codes in `apps/api/src/app.test.ts`. No check was removed or loosened, and the counts only grew.

**Open questions for Mridu**
1. **Should a sender identity have a default reply-to?** It would save repeating the field. It needs a column on `sender_identities` and a change in the sender routes. Not built.
2. **Should a broadcast have a reply-to?** Not built. A marketing email has the from address only.
3. **Are 5 tags and 40 characters enough?** They are numbers in code, so a change is one line. They should move to a setting if you want them different per plan.
4. **Should tags be case-blind?** Now `Receipt` and `receipt` are two tags.
5. **Attachments and a CC or BCC** are not built.

## D-133: Merging two contacts, through the approval gate

**Date:** 2026-12-31
**Status:** Proposed. Fifth of five pieces of the round "Pick next five" (D-129 to D-133). It is stacked on D-132. It uses the approval kind `merge_data`, which the gate has had since D-098 and nothing used. CLAUDE.md, rule 2, says that "deleting or merging data" goes through the one approval gate.

**Why.** Imports make duplicates: the same person with two addresses, or an address with a typo. A key could add a contact and delete one, but could not fold two into one.

**What was built (no migration, no new scope, no new package, no MCP tool)**
- **One route:** `POST /v1/contacts/{id}/merge` with `{ "into": "ctc_..." }`. `{id}` goes away, `into` stays. Needs **both** `contacts:write` and `contacts:delete`, so no new scope. The contract has 84 routes now.
- **A person approves first.** The first call saves a `merge_data` request and changes nothing. After a person approved, the same call merges, once. The approval is for **one pair in one direction**: its subject is `{contactId}.{intoId}`.
- **What moves:** the lists of the contact that goes, and its first name, last name and fields where the kept contact has none. The kept contact always wins. The write is `applyDetails` (D-124), which locks the row.
- **The contact that goes is deleted**, with its list links. A suppression is never touched.
- **The status of the kept contact is never changed.**
- **Only a contact with no emails and no stored opt-in can go** (`contact_has_history`), the same rule as the delete (D-102).
- **Checked before anyone is asked, and again inside the transaction:** both contacts exist in the account, they are different, the one that goes has no history, and the merged contact has at most 20 fields. A rollback gives the approval back.
- **The log** gets `contact.merged` (the kept contact), `contact.merged_away` (the one that went), and `contact.updated` when a detail was filled. No address and no name.

**Why an opt-in is not moved.** A stored opt-in is proof that one address agreed to marketing mail. If it moved to another address, marketing could go to a person who never agreed. That breaks rule 4. So a contact that has an opt-in cannot go. This keeps the merge small, and it also means a merge can never make an address reachable that was not.

**How it keeps the two promises**
- **Agents prepare, people approve.** A key can only ask. A scan test checks that the request is opened in one place, that every write is after the approval is used, and that the approval is for the pair. No route, tool or agent approves.
- **Transactional mail is never held.** A merge holds, delays or blocks no send. It moves no email, opt-in or suppression.

**Old tests changed on purpose.** One exact list: `tests/approval/contact-changes.test.ts` lists the routes that change contacts, and it now has `POST /v1/contacts/:id/merge` (with a comment). The count of checks is the same. The scan test of contact details (`tests/safeguards/contact-details.test.ts`) says that a detail is written only in `contact-update.ts`, so the merge calls `applyDetails` there and writes none itself.

**Not done**
- **A contact with emails or an opt-in cannot be merged.** This is the common case for real duplicates. Moving the emails of the old address (they are the record of what we sent) and an opt-in is a bigger decision, see the questions.
- No merge of many pairs in one call.
- No MCP tool. A new tool needs its own decision.
- A transactional send to the address of the contact that goes, at the very moment of the merge, may fail once. The delete (D-102) has the same gap. A later send makes a new contact.

**Open questions for Mridu** (the default is built)
1. **Should a contact with history be mergeable?** Default: no. The choices: (a) keep it so, (b) move the emails (the contact link of each email, which the count of active contacts reads) but never the opt-in, (c) also move the opt-in with a note that it was for the old address, which I advise against.
2. **If the contact that goes was unsubscribed,** should the kept contact become unsubscribed too? Default: no, because the unsubscribe is for the old address, and its suppression stays.
3. **Should the log hold both IDs in one entry?** Default: two entries, one for each contact, so each contact has its own history.
4. **Who may approve?** Same as every approval (an owner or an admin). Sign-in is not built yet, so approval is only tested.

## D-132: A warm-up schedule for marketing, by day

**Date:** 2026-12-31
**Status:** Proposed. Fourth of five pieces of the round "Pick next five" (D-129 to D-133). It is stacked on D-131. It answers question 3 of D-011: "How does the warm-up schedule grow the cap by day?"

**Why.** A new SES account that suddenly sends thousands of emails gets blocked. The send limiter had one flat daily cap for marketing (D-011). A real warm-up grows the number each day.

**What was built (no migration, no new scope, no new package)**
- **A schedule of numbers, one for each day.** `MARKETING_WARMUP_START` (the first day, UTC, `YYYY-MM-DD`) and `MARKETING_WARMUP_DAILY_CAPS` (for example `50,100,200,500`). Both or neither. On day 1 the first number holds, on day 2 the second, and so on.
- **It works with the old cap.** `MARKETING_DAILY_CAP` stays as it was, and is still required. On a day with a number, the lower of the two holds. After the last number the warm-up is over, and only `MARKETING_DAILY_CAP` holds (a number, or `none`).
- **Before the start day, the first number holds.** A start day that is wrong by mistake never makes the account faster than the plan.
- **A day may be 0.** It holds all marketing that day, like `MARKETING_DAILY_CAP=0`.
- **The rules are pure**, in `packages/safeguards` (`marketingCapForDay` and `trySendSlot`). The day count is made from the date, with no new stored state, so a restart of the Durable Object loses nothing and the state of the old limiter is not changed.
- **A held send is the same as before.** A capped marketing send takes no rate slot and is told to wait until the next UTC midnight. The queue job already does this for the old cap.
- **A bad value stops marketing only.** The schedule settings are read apart from the three old ones, and only for a marketing send. So a mistake in them can stop marketing mail with an error that names the setting, and can never stop a transactional send. The old settings keep their rule: a mistake in them stops the limiter.

**How it keeps the two promises**
- **Transactional mail is never held.** The schedule is a number for marketing only. A test with a day of 0 sends 20 transactional emails, all allowed. A test with a bad schedule sends transactional emails, all allowed. A scan test checks that the one place that reads the schedule is the marketing branch.
- **Agents prepare, people approve.** Nothing here sends. It adds no route, no tool and no approval. It only limits how fast approved marketing mail goes out.

**Old tests changed on purpose.** None. `readSendLimiterConfig` still gives exactly its three keys (an old test pins that), so the schedule has its own reader.

**Not done**
- The start day is a setting. The limiter does not start the warm-up by itself on the first marketing send.
- One schedule for the whole SES account. A schedule per customer domain is a later piece, and D-011 question 2 is still open.
- No route or screen that shows today's cap and how much is left.
- No automatic step back when the bounce rate rises. Auto-pause (D-049) still stops a stream.

**Open questions for Mridu** (the default is built)
1. **What are the numbers?** The code has none. A common plan for a new account is to double each day, for example `50,100,200,400,800,1600,3200,6400,12800,25600`. Say which numbers to set.
2. **Before the start day, the first number holds.** Should marketing be held completely before the start day instead? Default: no.
3. **Should the start day be set by hand?** Default: yes, in the settings. The other choice is "the day of the first marketing send", kept in the limiter.

## D-131: The marketing ceiling per contact

**Date:** 2026-12-31
**Status:** Proposed. Third of five pieces of the round "Pick next five" (D-129 to D-133). It is stacked on D-130. It builds the safeguard that item 14 of D-016 asked for: "The 30 email marketing ceiling is per contact."

**Why.** A person who is on many lists, or who is on a list that gets many broadcasts, can get a flood of marketing mail. The ceiling is a safeguard for the people who get the mail, and for the reputation of the sending domain.

**What was built (no migration, no new scope, no new package)**
- **One place.** `saveMessages` in `broadcast-send.ts` chooses the people of every marketing send, both the send now and the scheduled send. The ceiling is a filter there and nowhere else.
- **The rule.** A person who already got `ceiling` marketing emails or more since the first moment of this calendar month (UTC) is left out. The count is made from the `messages` table (stream `marketing`, status not `failed`, made this month), never from a counter. A transactional email does not count and is never held.
- **The number is a setting:** `MARKETING_CEILING_PER_MONTH`. Not set, or empty, means no ceiling. The plan is `30`. A value that is not a whole number above 0 is refused (a ceiling of 0 would stop all marketing silently). The two Workers that start a broadcast read it with the same function, `readMarketingCeiling`.
- **Where a bad value stops.** The send route answers `500 server_misconfigured` before the approval is used, so the approval stays free. The scheduled send job fails the run before it opens the database. A key that cannot send never sees the error.
- **The answer** of `POST /v1/broadcasts/{id}/send` has a new field, `skippedByCeiling`: the number of people left out. If everyone is left out, the answer is `409 broadcast_no_recipients`, with a message that names the ceiling, and the approval is free again. In the scheduled job, that draft waits.
- **Two sends at the same moment.** With a ceiling, `saveMessages` takes a lock for the account (`pg_advisory_xact_lock`) before it counts. Two broadcasts of one account wait for each other, so both cannot give the same person the last email.

**How it keeps the two promises**
- **Agents prepare, people approve.** The ceiling only removes people from a send. It adds no route, no tool and no way around the approval. The send still needs the approval, and the approval is used in the same transaction as before.
- **Transactional mail is never held.** The count looks at the marketing stream only. No transactional file knows the setting. A test sends a transactional email to a person who is over the ceiling, and it goes.

**Old tests changed on purpose.** None. Two typed fakes in old route tests got the new field `skippedByCeiling: 0`.

**Not done**
- The number that a person sees when they approve (`recipients` in the request) does not take the ceiling into account. It is the upper bound. The real number is in `recipients` and `skippedByCeiling` of the send.
- No ceiling per account, and no override for one person or one send.
- The people who were left out are not listed. Only their number is given.
- The dashboard and the results do not show the ceiling yet.

**Open questions for Mridu** (the default is built)
1. **The period.** D-016 says "30 marketing emails per contact" and names no period. Default: a calendar month (UTC), as billing counts active contacts. Other choices: a rolling 30 days, or 30 in total, for ever.
2. **Should the ceiling be on without a setting?** Default: no, there is no ceiling until `MARKETING_CEILING_PER_MONTH` is set, because no number is in the code (CLAUDE.md, rule 9). Say if the plan number `30` should be the default.
3. **Should the approver see the ceiling?** Default: no, the request shows the number of people with a stored opt-in. A later piece can show how many the ceiling would leave out.

## D-130: Pull back an approved send time, and a filter for send times

**Date:** 2026-12-31
**Status:** Proposed. Second of five pieces of the round "Pick next five" (D-129 to D-133). It is stacked on D-129. It finishes two items that D-127 left open.

**Why.** A person approved a draft for one time (D-127). If they change their mind, the only way to stop it was to edit the draft, which also changes it. A key also could not ask "which drafts are armed?" without reading every draft.

**What was built (no migration, no new scope)**
- **`DELETE /v1/broadcasts/{id}/schedule`** (scope `broadcasts:write`). An armed draft goes back to a draft with a time and no approval. The time, the words and the audience stay. The revision goes up by one, so the old approval can never be used again, and a person must approve again before it can be armed. The activity log gets `broadcast.schedule_ended`, the same entry as when an edit ends the arming.
- **It needs no approval.** It sends nothing and arms nothing, and stopping is the safe direction. So a key in the approval mode `blocked` can use it. The write limit still applies.
- **Safe to repeat, and safe against the timed job.** The row is locked, as in the send and the job. A draft that is not armed answers `changed: false` and nothing is written. If the job started the draft first, the call answers `409 broadcast_not_draft`.
- **`GET /v1/broadcasts?schedule=`** with `none`, `needs_approval` or `armed`. `armed` and `needs_approval` match drafts only. A value that is not one of these is refused with `400`.
- The function is called `pullBackSendTimeAs` and lives in `broadcasts.ts`. An older scan test lists the exact files that may write the column `scheduleApprovalId` and the exact files that mention `scheduleBroadcastAs`, so a name that ends in `scheduleBroadcastAs` would have broken it. I shaped the code to fit the test.

**How it keeps the two promises**
- **Agents prepare, people approve.** The route can only make a send less likely. It cannot arm, send, approve or release. A scan test checks that the function has no approval call and no message insert, that it gives the column only `null`, and that no MCP tool, pipeline or edge code can reach it.
- **Transactional mail is never held.** Nothing here touches a stream, a queue or a transactional send.

**Old tests changed on purpose**
- The two exact route lists, `tests/approval/broadcast-draft.test.ts` and `tests/safeguards/broadcast-filter.test.ts`, now list `DELETE /v1/broadcasts/:id/schedule`, with a comment.
- The route tests got one more throwing fake dependency, and `contract-app.test.ts` got one map entry.

**Not done**
- No status `scheduled`. A draft stays a `draft` while armed (D-127).
- No filter on the time itself (for example "due before Friday").
- No way to move an armed time without ending the arming. A new time always needs a new approval.

**Open questions for Mridu** (the default is built)
1. Should pulling back be allowed for a key that only has `broadcasts:send`? Default: no, it needs `broadcasts:write`.
2. Should the pull-back keep the send time? Default: yes. A person who approves again does not have to set it again.

## D-129: Delete a template and delete a segment

**Date:** 2026-12-30
**Status:** Proposed. First of five pieces of the round "Pick next five" (D-129 to D-133). Mridu said yes, in plain words, to changing the two old tests that said "there is no way to delete yet" (see below).

**Why.** D-125 and D-126 saved templates and segments and left out the delete, because a delete needs the approval gate (CLAUDE.md, rule 2). A list already has one (D-103). A person who made a template by mistake could not remove it.

**What was built (no migration, no new scope)**
- **`DELETE /v1/templates/{id}`** and **`DELETE /v1/segments/{id}`**, with the scopes `templates:write` and `segments:write`. The first call saves an approval request (kind `delete_data`, no new kind) and deletes nothing. After an owner or an admin approved it, the same call deletes once. It is the same flow as the list delete (D-103): `202` with the approval, then `200 { id, deleted: true }`.
- **One file, `packages/core/src/delete-template-segment.ts`.** It is the only place that deletes a template or a segment, and it deletes only after `useApproval` in the same transaction. The old files, `templates.ts` and `segments.ts`, still know nothing of approvals.
- **A segment that a broadcast uses is kept** (`409 segment_in_use`, a new error code). A broadcast keeps the segment ID and is the record of whom it went to. The check runs before a person is asked, and again inside the transaction, so a broadcast made just after the yes keeps the segment and the approval.
- **A template can always go** after the yes. Nothing points at it: a draft or an email copies the words when it uses a template (D-125).
- The request text has the name only: `Delete the template "Name".` No words, no rule, no address. The log has the ID only: `template.deleted` and `segment.deleted`.
- A key in the mode `blocked` gets `409 approval_required` and saves nothing. The daily limit is checked first.

**How it keeps the two promises**
- **Agents prepare, people approve.** A key can only ask. Nothing in this file decides an approval, and a scan test checks that the routes only call core. Deleting data is one of the actions the gate covers.
- **Transactional mail is never held.** A template or a segment is not part of the transactional send. A scan test checks that the delete file knows no queue, no SES, no pause, no message and no contact.

**Old tests changed on purpose** (Mridu answered "Yes, change them" when I asked, before I built it)
- `tests/safeguards/templates.test.ts` had "has no way to delete a template yet". `tests/safeguards/segments.test.ts` had "has no way to delete a segment yet". Each is replaced by two stricter checks: the delete exists in one file only, and the route only calls core after the gate. The "saves and changes only in the old file" check keeps its strength: it still covers insert and update, and delete has its own exact file.
- A new scan test, `tests/approval/delete-template-segment.test.ts`, checks the order (approval first, then delete, then log), the account in every query, the kind, the blocked mode, the single route and the segment check.
- The other route tests got two more throwing fake dependencies.

**Not done**
- **No delete of a broadcast.** A broadcast is the record of a send. A draft can be discarded (D-101). A hard delete would break the links from the log and from approvals. I suggest keeping it that way.
- A segment that only a **discarded** broadcast uses is kept too. A person can ask me to let that one go.

**Open questions for Mridu** (the default is built)
1. Should a segment that only a discarded or an old sent broadcast uses be deletable? Default: no, it is kept.
2. Should a template delete also remove the saved copy of its name from old approval requests? Default: no, an approval request is a record.

## D-128: Account and limits, and the words cleanup of marketing sends

**Date:** 2026-12-30
**Status:** Proposed. Fifth of five pieces (see D-124). It is stacked on D-127.

**Why.** An agent or a script that holds a key could not ask three plain questions: "which account is this?", "what may I do, and how much of it is left?" and "can this account send now?". It had to guess from errors. Also, D-109 left one thing open: the words of a marketing send stay in Postgres for ever, because they are on the broadcast row and the body cleanup only looks at R2.

**Part 1: three reads (migration none, scope `account:read`, routes `GET /v1/account`, `GET /v1/account/limits` and `GET /v1/account/sending`)**
- **`/v1/account`** gives the ID, the name and the creation time of the account of the key. There is no ID in the path, so a key cannot ask for another account.
- **`/v1/account/limits`** gives the limit of active contacts (the same setting as `GET /v1/usage`) and the controls of the calling key: approval mode, daily limit, what it used today, what is left, and when it stops. The count of today comes from **one shared function**, `countChangesToday`, which the daily limit check now uses too, so the number that this route shows is the number that the next change will meet.
- **`/v1/account/sending`** counts the domains by status (verified, pending, failed; a removed one is not counted) and gives both streams, with the active pause. It reuses the stream read of D-064.
- **One new scope, `account:read`**, so a key that only reads usage or emails does not see the account. It is not given to any key by itself.
- **They only read.** No write, no approval, no queue, no SES, no activity log entry (D-054). A scan test checks that, that no sending code knows these reads, and that the pipeline and the edge Worker do not import them.
- **A bad `ACTIVE_CONTACTS_LIMIT`** fails only the limits route with `500 server_misconfigured`, as for usage. The account and sending routes do not read the setting. The scope is checked first, so a key without it never sees a message about a bad setting.

**Part 2: the words cleanup (migration `0037`, additive)**
- **A new column**, `broadcasts.words_deleted_at`. Nothing else changed in the schema.
- **A cleanup job** runs on the timer of the pipeline Worker, last of all. It wipes the words (`bodyText` becomes an empty text, `bodyHtml` becomes `null`) of each broadcast that **ended** (`sent`, `cancelled` or `discarded`), was last changed more than the retention time ago, and has **no email still queued**. It goes oldest first, up to a batch size. The name, the subject, the audience, the revision and the numbers stay.
- **Why "no queued email".** The delivery code reads the words of the broadcast for each email it builds. A held email that waits for weeks must not be sent empty. The rule is checked in the look and again in the change, in one statement per broadcast, so a broadcast that changed in between is left alone.
- **Two settings, off until set.** `MARKETING_WORDS_RETENTION_DAYS` is a whole number of days above 0. **When it is not set, the job does nothing**, so a deploy never deletes anything by surprise. When it is set, `BODY_CLEANUP_BATCH_SIZE` (the same setting as the body cleanup) is required. A bad value fails the run, names the setting and never shows the value.
- **The log.** Each wiped broadcast writes `broadcast.words_deleted`, by the system, with the broadcast ID. Never a word of the text. The job logs counts only (`found`, `deleted`).
- **What a reader sees.** Every broadcast answer has a new field, `wordsDeleted`. A copy (`POST .../duplicate`) and a preview of a wiped broadcast give `409 broadcast_words_deleted`, because there is nothing to copy. A wiped broadcast is not a draft, so it cannot be edited or sent.
- **No route can wipe words.** The API Worker has no way to do it. Only the timer can start the job.

**How it keeps the two promises**
- **Agents prepare, people approve.** Nothing here sends, releases, approves or arms anything. The three reads change nothing. The cleanup is not a route, a tool or a key action: it is a timed job with a retention time that a person sets, off by default. It deletes only text that no send can still need.
- **Transactional mail is never held.** The reads are not part of the send path. The cleanup touches marketing broadcasts only and looks at no stream and no transactional email. Scan tests check both.

**Existing tests changed on purpose:** the old test of the keys of a broadcast summary got `wordsDeleted`, and three route tests got the field in their sample broadcasts. The other route tests got three more fake dependencies. No test was skipped, removed or loosened.

**Not done**
- The words of **templates** and of **sent emails of a transactional send** are not touched here (the second is D-109).
- The cleanup counts from the last change of the broadcast, not from the last email that left. For a broadcast that finished, the two are close.
- A wiped broadcast keeps its subject. The subject is short and it is what a person recognizes in the history.
- Plan numbers (the real limit of contacts for each plan) wait for billing.
- No delete of a broadcast. A delete needs the approval gate.

**Open questions for Mridu** (the default is built; each is a small change)
1. How many days should we keep the words of a marketing send? Default: not set, so none are deleted. I suggest 90, and a talk with a lawyer.
2. Should the subject go too? Default: no.
3. Should the cleanup count from the time of the last email, not the last change? Default: the last change.
4. Should the three account reads need three separate scopes? Default: one scope, `account:read`.
5. Should `account/limits` also show the limits of approvals (for example how long an approval stays open)? Default: not yet, because that setting belongs to another Worker.

## D-127: Scheduled broadcasts

**Date:** 2026-12-30
**Status:** Proposed. Fourth of five pieces (see D-124). It is stacked on D-126, because a scheduled send can use a segment.

**Why.** A person who prepares a broadcast on Friday wants it to go out on Tuesday at nine. Today a key must be awake at that time to call `POST /v1/broadcasts/{id}/send`. A send time lets a person approve once, and the platform starts the send on time.

**What it does**
- A draft gets an optional **send time**, `scheduledFor`: a time with a zone, in the future (`POST` and `PATCH /v1/broadcasts`). It is part of the revision. A new time is a new revision, so the approval is for one text, one audience rule **and one time**. The text that the person reads in the approval names the time.
- A draft with a time **cannot be sent by a call**. `POST /v1/broadcasts/{id}/send` answers `409 broadcast_scheduled` and uses nothing. This stops a key from sending earlier than the person agreed to.
- A new route, `POST /v1/broadcasts/{id}/schedule` (scope `broadcasts:send`), **arms** the draft. It uses the approval of a person in the same way a send does (`useApproval`, in the same transaction, after all other checks). It saves no email and queues nothing. The draft stays a `draft`. It shows `scheduleApproved: true` and the ID of the used approval is saved on the draft. A repeat answers `200` and uses no second approval.
- **Any change to an armed draft ends the arming** (`scheduleApproved` goes back to `false`, and the log gets `broadcast.schedule_ended`). The approval was for the old revision. A change that changes nothing keeps the arming. Setting `scheduledFor` to `null` is the way to stop a scheduled send. A broadcast that has started already is stopped with the cancel route (D-115).
- **A timed job starts the send.** It runs in the pipeline Worker, in the same timer as the other jobs (every five minutes). For each armed draft whose time has come it locks the row and checks again that it is a draft, armed and due, that the domain is verified and that the marketing stream is not paused. Then it calls the same code that a send uses to save one queued marketing email for each person with a stored opt-in and no suppression, **as of that moment**. The Worker then puts those jobs on the marketing queue and marks them as queued, as the API door does for a send. The log gets `broadcast.send_started` with the actor `system`.
- **Too late is not sent.** A draft that waited longer than `SCHEDULED_SEND_MAX_LATE_HOURS` after its time is not started. Its arming ends (the revision grows), the log gets `broadcast.schedule_lapsed`, and a person has to approve again. This stops a draft from going out days late when a pause or a setting held it.
- **A domain that is not verified, a paused marketing stream, or nobody left to send to makes the job wait.** It tries again at the next run, until the draft is too late. A pause of the transactional stream does not matter.
- The job is **off until `SCHEDULED_SEND_MAX_LATE_HOURS` is set**, and then `SCHEDULED_SEND_BATCH_SIZE` is required too. It follows the pattern of the other optional jobs, so a deploy never starts to send marketing mail by surprise.

**The two promises**
- *Agents prepare, people approve.* No key can start a send without a person: arming uses the approval of a person, for this draft, this revision and this time, once. The timed job has no key, uses no approval and cannot arm anything: it starts only a draft that was armed with a used approval, and it checks that again with the row locked. An edit after the approval ends the arming. No MCP tool is added. Scan tests check that the arming is set in one place, that the job never sets it, that the job never calls SES or a queue from core, and that the Worker does not touch the approval code.
- *Transactional mail is never held.* A send time is read only by the broadcast code. The transactional send and the transactional delivery have no word of it (a scan test checks it). The job uses only the marketing queue. Transactional mail does not wait for a scheduled send, and a scheduled send does not wait for it.

**Migration `0036`.** Two new columns on `broadcasts`: `scheduled_for` and `schedule_approval_id` (a foreign key to `approval_requests`), a check that an approval needs a time, and a partial index for the timed job. **The list of statuses is not changed**: a waiting draft is still a `draft`. Nothing is removed or renamed. It is additive.

**Old tests changed on purpose.** None was skipped, removed or loosened. The old test of the broadcast routes (`tests/approval/broadcast-draft.test.ts`) lists the routes exactly, so it got the new route, with a comment. The old test of the keys of a broadcast summary got the two new fields. The broadcast sample objects in three route tests got the two new fields. The route tests got the new fake dependency. The contract test got a case for the new route.

**Open questions for Mridu**
1. **The approval is used when the draft is armed, not when the job starts it.** After that, nobody can stop the send except by changing the draft (or by the cancel route once it has started). The other choice is to check a "still approved" flag at send time, so a person can pull it back. That needs a new kind of approval change. Which do you want?
2. **The status stays `draft` while the draft waits.** A new status `scheduled` would be clearer to read. It needs a change to the list of statuses and to two old tests. I chose to leave the list as it is. A client reads `scheduleApproved`.
3. **How late is too late?** I suggest `24` hours for `SCHEDULED_SEND_MAX_LATE_HOURS`, and `20` for the batch size. A draft later than that is not sent, and a person must approve again.
4. **The send can start up to five minutes after its time**, because the timer runs every five minutes.
5. **The audience is made when the send starts**, not when the person approved. A person who unsubscribed in between is not reached. The count that the person saw can be different from the real number.
6. **No limit on how far ahead** a time can be, and no way to list "all armed drafts" yet. `GET /v1/broadcasts` shows `scheduleApproved` on each one, and does not filter by it.
7. **Nobody left to send to makes the job wait**, not fail. The draft is dropped from the wait only when it is too late.
8. **A time zone is required in the text.** A time with no zone is refused, so nobody sends at nine in the wrong place.

**Not done.** A "schedule" filter on the list. A status `scheduled`. Repeating sends. Sending in each contact's own time zone. The first-broadcast review and the free-plan card rule (still not built).

## D-126: Segments

**Date:** 2026-12-30
**Status:** Proposed. Third of five pieces (see D-124). It is stacked on D-125 and D-124: a rule reads the contact details that D-124 added.

**Why.** A person who sends news to "everyone on the list" cannot send a message only to paying customers, or only to people who joined this month. A saved rule fixes that. D-124 promised that filtering by a detail would wait for segments.

**What it does**
- A **segment** is a name and a rule, saved in the account (`segments` table, ID prefix `seg_`). Five routes: `POST /v1/segments`, `GET /v1/segments`, `GET /v1/segments/{id}`, `PATCH /v1/segments/{id}` and `GET /v1/segments/{id}/count`. Two new scopes, `segments:read` and `segments:write`. Two new error codes, `invalid_segment` (`400`) and `segment_not_found` (`404`).
- A **rule** is a list of 1 to 10 conditions, and a contact must meet **all** of them. A condition is one of: on a list; added in a time range (`since` counts, `until` does not); a custom field that equals, does not equal, exists or is missing; a first or last name that exists or is missing. The code is in `packages/core/src/segment-rule.ts`. It checks a rule that comes from outside, and turns a checked rule into SQL. Every value goes into the SQL as a parameter, and a scan test checks it.
- An error names the place in the rule, such as `rule.conditions[2].name`, and never repeats a value that was sent.
- A list in a rule must be a list of the same account. Another account's list gets `list_not_found`.
- **A broadcast draft can use a segment.** `POST /v1/broadcasts` and `PATCH /v1/broadcasts/{id}` take a `segmentId` (`null` takes it away). The audience is the people who meet the rule, **and** are on the list (if there is one), **and** have a stored opt-in, **and** are not suppressed. The rule can only make the audience smaller.
- **The draft keeps its own copy of the rule** (`audience_rule`). When a person approves a send of a draft, the audience is fixed by that copy. A later change to the segment cannot widen it. To take the newest rule, the key sends the same `segmentId` again. That makes a new revision, and a person has to approve again.
- `GET /v1/contacts?segmentId=` lists the contacts that meet a rule.
- `GET /v1/segments/{id}/count` gives two numbers: how many contacts meet the rule, and how many a broadcast would reach today. It gives no address and no name.
- **The log holds IDs only.** `segment.created` and `segment.updated` name the segment ID and nothing of the name or the rule.

**The two promises**
- *Agents prepare, people approve.* A segment sends nothing and asks for no approval. A draft that uses a segment still needs a person to approve its send, and the approval is for one revision with one copy of the rule. A saved rule that is damaged (for example, with no conditions) makes the send fail loudly. It never turns into "everybody". Nothing here calls SES or the send queue.
- *Transactional mail is never held.* A segment is used only for a broadcast and for the contact list. The transactional send does not read it. A scan test checks that the transactional code has no word of it.

**Migration `0035`.** One new table, `segments`, with a unique key on the account and the Idempotency-Key, and an index for the list. Two new columns on `broadcasts` (`segment_id`, `audience_rule`), a foreign key to `segments`, and a check that the two are set together. Nothing is removed or renamed. It is additive.

**Old tests changed on purpose.** None was skipped, removed or loosened. Five route test files got the five new fake dependencies. The broadcast sample objects in three route tests got `segmentId: null`. The old test of the keys of a broadcast summary got `segmentId` in its list. The contract tests got a path prefix and sample bodies for segments.

**Open questions for Mridu**
1. **No delete yet.** Deleting data needs a person to approve it (D-098). I did not build a segment delete. A segment that a draft uses could not be deleted anyway (the foreign key stops it). Do you want a delete with an approval?
2. **No OR.** All conditions are joined with AND. "Pro or enterprise" needs two broadcasts, or a field that holds both. An OR makes the rule harder to read and to check. Do you want it later?
3. **Equals is exact.** `pro` and `Pro` are different values. A match that ignores capital letters is easy to add, but it would change what a saved rule means.
4. **The draft copies the rule.** The other choice is to read the newest rule at send time. That is simpler, but a change after the approval would change who gets the mail. I chose the safe one.
5. **A rule that names a deleted list** matches nobody. It never matches everybody. Lists can be deleted, and a segment is not changed by that.
6. **Using a segment in a draft needs only `broadcasts:write`.** A key that cannot read segments can still put a segment of its account on a draft. The draft shows the ID only, and the count needs `segments:read`. Is that right?
7. **The count is for now.** It is not saved. A segment of a very large account may be slow to count. Nothing blocks a send while counting.

**Not done.** A segment delete. OR and groups of conditions. Conditions on opens, clicks or sends. A segment on a scheduled broadcast (D-127).

## D-125: Templates and placeholders

**Date:** 2026-12-30
**Status:** Proposed. Second of five pieces (see D-124). It is stacked on D-124: the placeholders read the contact details that D-124 added.

**Why.** A person who sends the same email many times, or sends one email to many people, should save the words once and put each person's name in. Without it, an agent has to rebuild the words every time, and a broadcast cannot say "Hi Ada".

**What it does**
- A **template** is a name, a subject, a text and an optional HTML, saved in the account (`templates` table, ID prefix `tpl_`). Four routes: `POST /v1/templates`, `GET /v1/templates`, `GET /v1/templates/{id}`, `PATCH /v1/templates/{id}`. Two new scopes, `templates:read` and `templates:write`. Three new error codes, `invalid_template` and `invalid_template_values` (both `400`) and `template_not_found` (`404`).
- A **placeholder** is `{{name}}` or `{{name|fallback}}`. The engine is in `packages/email/src/template.ts`. A value is put in once and never filled again. In the HTML, values and fallbacks are escaped. In the subject, line breaks and control characters become spaces, so a value can never add a header.
- The names `firstName`, `lastName` and `email` are built in. Any other name is a custom field of the contact (D-124). A built-in name wins.
- **One email.** `POST /v1/emails` (and the batch route, which uses it) takes a `templateId` and `values` in place of `subject`, `text` and `html`. A placeholder with no value and no fallback is an error that names it, and nothing is saved. `{{email}}` is the address in `to`.
- **A broadcast draft** can start from a `templateId`. It gets a copy of the words, so a later change to the template changes no draft. A call can replace any part.
- **A broadcast goes to many people**, and some have no value. So a draft needs a **fallback for every placeholder except `{{email}}`**. The same rule applies when a draft is changed.
- **Delivery.** `packages/core/src/deliver-marketing.ts` fills the subject, text and HTML for the one contact the email goes to. It reads only that contact. The broadcast keeps its placeholders, so a retry builds the same email. The preview fills the fallbacks and a made-up address (`reader@example.org`).
- **Personal data stays out of the logs.** `template.created` and `template.updated` hold the template ID only. An error names a field or a placeholder name, and never a value. A scan test reads the source for this.

**The two promises**
- *Agents prepare, people approve.* A template sends nothing and holds no approval. A draft made from a template still needs a person to approve its send. Nothing in this piece calls SES or the send queue.
- *Transactional mail is never held.* Filling a template is the only new step in `sendTransactionalAs`. It adds no limit, no approval and no marketing rule. A key needs only `emails:send` to send with a template. A scan test checks it.

**Migration `0034`.** One new table, `templates`, with a unique key on the account and the Idempotency-Key and an index for the list. Nothing is removed or renamed. It is additive.

**Old tests changed on purpose.** None was skipped, removed or loosened. The test fixtures of the other route tests got four more fake dependencies. The contract tests got a path prefix for templates and sample bodies. The old test "a missing subject answers 400" still passes, because a subject is still required when there is no `templateId`.

**Open questions for Mridu**
1. **No delete yet.** Deleting data needs a person to approve it (D-098). I did not build a template delete, to keep this piece free of a new approval kind. Do you want one?
2. **Using a template needs no extra scope.** A key with `emails:send` can send with any template of its account, even if it cannot read templates. I chose this so transactional mail is never held by a new rule. Is that right?
3. **The stored subject shows the template text.** The email that people get has the filled subject. The saved email record (`GET /v1/emails/{id}`) shows the subject as it was in the broadcast, with the placeholders. A fix needs the filled subject saved for each email, which is more writes.
4. **The fallback rule for broadcasts.** I chose to refuse a draft with a placeholder that has no fallback. The other choice is to send an empty word. A refused draft is safer.
5. **Old drafts that already have `{{` text** are now filled when they are sent. A draft with a `{{` that is not a placeholder is sent as it is.
6. The template limits are the same as the broadcast limits. Template names do not have to be unique.

**Not done.** A template delete. A visual editor and a block renderer (the dashboard is not built). Placeholders in the sender name. Dates and numbers in placeholders. A segment (D-126).

## D-124: First name, last name and custom fields on a contact

**Date:** 2026-12-30
**Status:** Proposed. First of five pieces that Mridu asked for with "Pick next five. but make bigger commits." Each piece is one bigger pull request. They are stacked, and Mridu merges them in order with merge commits.

**Why.** A contact had only an address. A marketing email that says "Hi Ada" needs a name, and a segment or a template (next pieces) needs fields such as a plan or a city. The details must be on the contact before those pieces can use them.

**What it does**
- A contact has `firstName`, `lastName` and `attributes` (an object of your own fields). They start empty.
- You can set them on `POST /v1/contacts`, on every row of `POST /v1/contacts/import`, and with the new `PATCH /v1/contacts/{id}`. Every read of a contact shows them.
- `PATCH` changes only what you send. A field with the value `null` is removed. It never changes the address, the status or the consent. When nothing is different it says `changed: false` and writes and logs nothing.
- The same checks run everywhere, in one place (`packages/core/src/contact-details.ts`): a name is 1 to 100 characters, a contact has at most 20 fields, a field name is 1 to 40 characters of lower case letters, digits and `_`, and a value is a string of 1 to 500 characters. Line breaks, control characters and characters that change the text direction are refused (the same rule as for sender names, D-045). The checks come before any write, so a refused call changes nothing.
- **Personal data stays out of the logs.** An error never repeats a value. The activity entry `contact.updated` holds the contact ID only. A scan test reads the source to make sure of it.
- Two calls at the same moment do not lose each other's fields: `PATCH` locks the row, merges, then writes.
- **An import saves details only for new contacts.** A contact that exists is left as it is, as before. The details are part of the fingerprint of a big import, so a person who approved one list cannot be made to import the same addresses with other names.
- Two new error codes, `invalid_name` and `invalid_attributes`, both `400`. A new route, `PATCH /v1/contacts/{id}`, scope `contacts:write`. No field was removed or renamed.

**Migration `0033`.** Three new columns on `contacts` (`first_name`, `last_name`, `attributes`, with a default of `{}`) and two checks (the fields are an object, the names are at most 100 characters). Nothing is removed or renamed. It is additive.

**Old tests changed on purpose.** The exact shape of a contact in the list and in one contact now has three more fields: `packages/core/src/read-contacts.db.test.ts`, `apps/api/src/read-contacts-app.test.ts`, and the sample contacts in `apps/api/src/list-contacts-time-app.test.ts` and `read-contacts-app.test.ts`. The test fixtures of the other route tests got one more fake dependency. No test was skipped, removed or loosened.

**Open questions for Mridu**
1. Are strings enough for custom fields? Numbers, true or false and dates would need more rules. I chose strings only, because they are simple and a segment can compare them.
2. Are the limits right? 20 fields, 40 characters for a name, 500 for a value, 100 for a person's name.
3. Should an import change the details of a contact that exists? I chose no, so a late import cannot undo what a person or an agent set by hand.
4. Filtering the contact list by a detail waits for the segments piece (D-126), where a saved rule can use it.

**Not done.** Filtering by details. Using a name in an email (D-125). A person's name in the dashboard (not built).

## D-123: A facts file about the API, for the docs site

**Date:** 2026-12-30
**Status:** Proposed. Mridu asked for it: "Make the API facts file". It was written before D-118 to D-122 were merged. The branch was then brought up to date with them, and their routes were added to the table.

**Why.** The docs live in their own repo, `altsend-docs` (a Fumadocs site, decided on 2026-12-29). `apps/site` stays the marketing site. The docs must never say something the app does not do, and never miss something that it does. So the facts are built from the code.

**What it is**
- `contract/` holds `openapi.json`, `errors.json`, `scopes.json`, `mcp-tools.json`, `limits.json` and `glossary.json`. `pnpm contract:build` writes them. Nobody edits them by hand.
- `apps/api/src/contract/routes.ts` has one entry per route: summary, scopes, request rules, answers and error codes. The request rules are the same objects that the route uses. The answer shapes are checked against the core types by `pnpm typecheck`.
- `pnpm test` fails when a route is missing from the table, when a scope, status, answer field or daily limit does not match the real code, when `docs/API.md` names an error code that the table does not, or when `contract/` is old. `pnpm contract:check` runs only these tests. No workflow file changed.
- `docs/API.md` stays the contract that people read.
- `pnpm contract:copy <folder>` copies the files and writes `SOURCE.json` (commit, time, hashes). `SOURCE.json` is not kept here, because a file cannot hold the ID of its own commit.
- No new package.

**What the files do not say.** They name no company or part that the service runs on. Three values of the API still carry a short name of one (`ses_block`, `ses_rejected`, `ses_reject_event`). They are in the contract, so a rename is a separate decision.

**Every route is marked `live`,** because each one is on `main` and deployed. A route that is built but must not be shown needs a way to say `planned`. It is not written yet.

**A new route now needs one more step:** add it to `routes.ts`, then run `pnpm contract:build`.

**Not done.** The job that opens a pull request in the docs repo after a deploy. It needs a token that Mridu makes. MCP tools: `packages/mcp` is empty, so the list is empty.

## D-122: A background check of pending sending domains

**Date:** 2026-12-30
**Status:** Proposed. Fifth of five pieces that Mridu asked for with "Pick next five" (the second round of that kind after PR 119). It starts from the branch of piece 4 (D-121).

**Why.** A customer adds a domain, puts the three DNS records in place, and then has to call `POST /v1/domains/{id}/verify` to learn that SES saw them (D-099). Until that call the domain stays `pending`, and it cannot send. A person who forgets the call, or an agent that stopped, waits for nothing. SES checks the records by itself, so we can just ask SES again from time to time.

**What it does**
- A new job on the pipeline timer (the fifth, after the approval expiry). It asks SES about every domain that is still `pending` and saves the answer: `verified`, `failed` (SES gave up, or does not know the domain), or `pending` again.
- **It is off until `DOMAIN_CHECK_MAX_AGE_HOURS` is set**, so a deploy never starts to call SES by surprise. When it is set, `DOMAIN_CHECK_BATCH_SIZE` is required too. A bad value fails the run before the database is opened and names the setting.
- **It checks only a pending domain that is not older than the age limit.** A domain that never passes is left alone after that time (I suggest `168` hours, one week). The owner can still call verify by hand at any time.
- **Never-checked domains go first, then the ones checked longest ago.** At most `DOMAIN_CHECK_BATCH_SIZE` domains in one run, so a large backlog never means a flood of SES calls.
- **SES not working stops the run.** One outage is one call, not one call for each domain. The next run starts again. The run does not fail, because the next one will try again.
- **It uses the same rule as the verify route.** The rule that turns an SES answer into `verified`, `pending` or `failed` moved to `@altsend/email` (`identityState`), and the API now uses it from there. A test of the old function still passes unchanged.
- **Core function:** `recheckPendingDomains` in `packages/core`. It takes only a client that has `get`.

**How it keeps the two promises**
- **Agents prepare, people approve.** It adds, removes and changes nothing about a sending domain's name or account. It only moves a `pending` domain to what SES already says. Removing a domain still goes through the approval gate. A scan test checks that the job never calls `create` or `remove` in SES and never uses an approval.
- **Transactional mail is never held.** A domain that becomes `verified` can send sooner. A domain that SES fails is a domain SES would not let send. The job touches no queue, no limit and no send.
- **A removal at the same moment is never undone.** The update changes a row only while it is still `pending`, in its own account. A test removes a domain while SES is being asked, and the domain stays removed.
- **Logging.** One entry for each domain that changed (`domain.verified` or `domain.failed`), by the system, with the domain ID, in the account of the domain. No name, token or record. The run writes one line with counts only (`checked`, `verified`, `failed`, `unavailable`).
- No migration, no new package, no new route. The API does not change.

**Known limits**
- The owner is not told when the domain passes or fails. Owner notices are not built.
- A domain that `failed` is not checked again by the job. The owner fixes DNS and calls verify (as before), which moves it on.
- The job reads `pending` domains of every account in one query. A large number of accounts would need a better order, for example by account. Not needed in the beta.
- The setting names are new: `DOMAIN_CHECK_MAX_AGE_HOURS` and `DOMAIN_CHECK_BATCH_SIZE`.

**Existing tests changed on purpose:** none.

**Open questions for Mridu** (the default is built; each is a small change)
1. Should the job check a domain that is older than the age limit once a day, so a late DNS change still passes by itself? Default: no. The owner calls verify.
2. Should a `failed` domain be checked again? Default: no. SES says `failed` only when it gave up.
3. What number of hours do you want? I suggest `168` (one week) and a batch of `50`. The job stays off until you set them.

## D-121: Stats by day and by stream

**Date:** 2026-12-30
**Status:** Proposed. Fourth of five pieces that Mridu asked for with "Pick next five" (the second round of that kind after PR 119). It starts from the branch of piece 3 (D-120).

**Why.** `GET /v1/stats` gives one set of numbers for a time. A person who wants to see how the last month went (a chart, or a check of a bad day) had to make up to 92 calls, one for each day, or one call for each stream. The auto-pause rules judge each stream on its own, so a person also needs the two streams apart.

**What it does**
- **`interval=day`** adds `days` to the answer: one entry for each UTC day that the time touches, with the same `emails` and `events` counts as the whole. A day with no mail has zeros. The days add up to the whole.
- **`groupBy=stream`** adds `byStream`: the same counts for `transactional` and `marketing`. Both are always there.
- **They work together and with every filter.** Without them the answer is exactly as before: no `days`, no `byStream`.
- **Core reads from the same rows.** The counts still come from the stored emails and events each time, never from a counter. One shared function now builds the filters on an email (domain, stream, contact, broadcast), and it always starts with the account of the caller. The old queries use it too.
- No migration, no new package, no new setting. The `SQL` type is now also exported from `@altsend/db`.

**How it keeps the two promises**
- **Agents prepare, people approve.** It is a read. It writes nothing, not even to the activity log (D-054). A scan test checks that the file has no insert, update or delete.
- **Transactional mail is never held.** It touches no send, queue or limit.
- Tenant isolation: every query is in the account of the key. The query for streams joins events to emails and checks the account of the event and of the email. A database test and a Workers test check that another account's events never appear in a day or a stream.
- The only raw SQL is the name of a day, made from a column. No part of it comes from the caller.

**Known limits**
- Only UTC days. A customer in another time zone sees their evening in the next day. A `timezone` option would be a new decision.
- A day entry is made for every day of the time, so a call for 92 days gives 93 entries even with no mail. That is 93 small objects.
- `interval` has one value (`day`) and `groupBy` has one value (`stream`). Other values (`hour`, `domain`) can be added later without breaking anyone.
- The counts of an email are by when we accepted it, and its status is where it stands **now**, as before. A day does not show where the email stood on that day.

**Existing tests changed on purpose:** none. The old stats tests pass as they were.

**Open questions for Mridu** (the default is built; each is a small change)
1. Should days be in another time zone, chosen by the caller? Default: UTC only.
2. Should an hourly breakdown be possible for a short time (for example one day)? Default: not now.
3. Should a bounce rate and a complaint rate be in the answer? Default: no. The auto-pause rules use their own windows (the last 500 emails, 30 days), and a rate for another window could look like the same number and not be.

## D-120: A visible unsubscribe link in every marketing email

**Date:** 2026-12-30
**Status:** Proposed. Third of five pieces that Mridu asked for with "Pick next five" (the second round of that kind after PR 119). It starts from the branch of piece 2 (D-119).

**Why.** Every marketing email has the one-click headers (`List-Unsubscribe`, `List-Unsubscribe-Post`). Gmail and Apple Mail show an "Unsubscribe" button from them. Other mail apps do not, and a person who cannot find a way out presses "spam" instead. A complaint blocks all mail from that sender and pushes the complaint rate toward the auto-pause line (0.08%). Until now the words of a broadcast were sent as the maker wrote them, so a maker who forgot a link had no link in the words. This was question 1 of D-106.

**What it does**
- **A footer is added to every marketing email**, to the text part and to the HTML part. It says why the person gets the email and gives the same unsubscribe link as the header. The text is: "You get this email because you agreed to hear from the sender." then "Unsubscribe: <link>".
- **It is added in the mail builder**, in the same place as the two headers. So an email with the headers always has the footer, and no door can have one without the other. The delivery job is unchanged: it gives the builder the words as saved.
- **It is never saved.** The broadcast keeps only what its maker wrote. The footer is built for each email when it is sent. A retry builds the same email.
- **`GET /v1/broadcasts/{id}/preview` has a new field, `footer`**, so a person who is asked to approve a send can read all of it. The link in the preview is the placeholder `[unsubscribe link]`. `text` and `html` of the preview are unchanged: they are the words as saved.
- A transactional email gets no footer, because the builder adds it only when a link is given and transactional mail passes none.
- No migration, no new package, no new setting.

**How it keeps the two promises**
- **Agents prepare, people approve.** Nothing here sends. The preview only reads. The footer cannot be changed or removed by a key: it has no field in any route. The person who approves can read it in the preview.
- **Transactional mail is never held.** The footer touches only the marketing path. A scan test checks that the transactional builder call passes no link, so it has no footer.
- The link in the HTML is escaped, so a link cannot close the attribute or add a tag. A unit test and a scan test check it.
- The preview never holds a real link, and the delivery job never builds a footer itself (a scan test).

**Known limits**
- The footer is in English and has fixed words and style. A maker cannot change its words, its place or its look, and cannot add the link in another place of the words. That would be a new setting.
- A broadcast that already has its own "unsubscribe" link in the words gets two links. Both work.
- The footer is added after the maker's HTML, before the last `</body>`. For a layout that sets a fixed width or a dark background, the footer may not match. It has its own grey (#666666 on white, 5.7 to 1) and does not change with a dark mode.
- The text footer adds about 130 characters. It does not change how long the email can be (there is no length limit on a broadcast yet).

**Existing tests changed on purpose (all for the footer, no check weakened).**
- `packages/core/src/deliver-marketing.db.test.ts`: the words of a sent email were exactly the saved text. They are now exactly the saved text, a blank line, and the footer with the real link. It also has a new test for the HTML part.
- `apps/pipeline/src/marketing-queue.workers.test.ts`: the same exact check, with the link read back from the header.
- `packages/core/src/broadcast-tools.db.test.ts` and `apps/api/src/broadcast-tools.workers.test.ts` and `broadcast-tools-app.test.ts`: the exact shape of a preview now has `footer`.
- `tests/safeguards/marketing-delivery.test.ts` was **not** changed. The delivery job still builds the email with `unsubscribe: { url: await deps.unsubscribeUrl(messageId) }`, and nothing else builds a marketing email.

**Open questions for Mridu** (the default is built; each is a small change)
1. Should a maker be able to turn the footer off or write their own words for it? Default: no. A link in the words is part of the safeguards, not a style choice.
2. Should the footer also name the sender (for example "from Example News")? Default: no, the sender is already in the From line.
3. Should the words of the footer be a setting (for other languages)? Default: English, fixed, until there is a customer who needs another.

## D-119: Send many emails in one call, and a broadcast link on every email

**Date:** 2026-12-30
**Status:** Proposed. Second of five pieces that Mridu asked for with "Pick next five" (the second round of that kind after PR 119). It starts from the branch of piece 1 (D-118).

**Why.** A program that sends receipts, or a nightly list of alerts, today makes one call for each email. For 100 emails that is 100 calls, each with its own login check and each at risk of a timeout. Also, a person who reads an email (`GET /v1/emails/{id}`) could not tell which broadcast it belonged to, though the filters on lists, events and stats already take a `broadcastId` (D-110). This was question 1 of D-110.

**What it does**
- **`POST /v1/emails/batch`** takes 1 to 100 emails and gives one answer for each, in order. Scope `emails:send`. Each email goes through the same core send as `POST /v1/emails` and is queued on the transactional queue. No migration, no new package, no new setting for the code (the number 100 is one constant in `app.ts`).
- **Every email is checked before the first is saved.** One bad field answers `400` with the position (`emails.2.to`), and nothing is saved.
- **One email with an error never stops the others.** A suppressed address, a sender that is not allowed or a paused stream is an error on that one entry. The call still answers `202`.
- **A key for the whole batch.** An `Idempotency-Key` makes the whole batch safe to repeat: the email at position N gets the key `<key>:N`. A batch key is at most 250 characters so that the longer key still fits the 255 of one email.
- **`broadcastId` on `GET /v1/emails/{id}` and on each email of `GET /v1/emails`.** It is the broadcast ID for a broadcast email and `null` for a transactional one. It reads the column that was added in D-105.

**How it keeps the two promises**
- **Agents prepare, people approve.** The route can only send transactional emails: it calls the same function as one email and nothing else. It has no way to name a broadcast, a list or an approval. A scan test checks that the route and its helper never mention a broadcast, an approval, the marketing queue or SES. A key that has only `emails:send` could already send one email at a time, so this gives it no new power, only fewer calls. The daily write limit of a key (D-100) does not count sends, so a batch is not stopped by it.
- **Transactional mail is never held.** The route has no limit, plan, ceiling or review check. A scan test checks that those words are not in it. An email that is refused is refused by the same rules as one email: a suppressed address, an unverified domain, a paused stream.
- Tenant isolation: the account comes from the key. The queue job carries the account and the message ID, as for one email.
- No address and no error text from a failure goes into an answer. A queue failure and an unknown failure give a fixed message.

**Known limits**
- The emails are saved one after the other (up to 100 database round trips in one request). It is simple and keeps the order. A faster way (one transaction for all) would change how a failure in the middle looks, and is not built.
- A batch is not all-or-nothing after the check of the fields. If the call is cut off (a timeout) in the middle, the first emails are saved and queued, and a repeat with the same `Idempotency-Key` finishes the rest without sending twice.
- The body limit (`MAX_REQUEST_BYTES`) still applies to the whole batch. A batch of 100 long HTML emails may be too big. The answer says to send fewer.
- `GET /v1/emails/batch` gives `405`, as the path is a route of its own. An email ID can never be `batch`, so nothing is lost.

**Existing tests changed on purpose (all for the new field).**
- The exact shape of an email read or list now has `broadcastId: null` in `packages/core/src/get-message.db.test.ts` (two tests), `packages/core/src/list-messages.db.test.ts`, `apps/api/src/get-email-app.test.ts` and `apps/api/src/list-emails-app.test.ts`, and the fixtures of the route tests for emails. No check was weakened.

**Open questions for Mridu** (the default is built; each is a small change)
1. Should the batch be all-or-nothing, so one refused email refuses all of them? Default: no. Transactional mail is never held, and a receipt to a good address should not wait for a bad one.
2. Is 100 emails the right size? Default: 100. It is the same as the size of one queue call, and keeps one request short.
3. Should the answer be `207`-style (a different status when some emails failed)? Default: always `202`, with `queued` and `failed` counts. It is simpler for a program to read.

## D-118: Key settings: a time to stop, shown in reads, and a safe way to change a key

**Date:** 2026-12-30
**Status:** Proposed. First of five pieces that Mridu asked for with "Pick next five" (the second round of that kind after PR 119). It starts from `main`, after PRs 115 to 119.

**Why.** D-117 gave a key a stop time, but only through a swap. A person could not see that time, could not give a new key a short life (for a contractor, or a test), and could not rename a key. A key has nothing to tell it apart from the others except its name and its last 4 characters. These are one piece because they all work on the same field and the same route.

**What it does**
- **`expiresAt` on `POST /v1/keys`.** A new key can stop working at a time. After it, every call gets `401 key_expired`.
- **`expiresAt` in `GET /v1/keys` and `GET /v1/keys/{id}`** and in the answers of the key routes. It is `null` for a key that does not stop. This answers question 3 of D-117.
- **`PATCH /v1/keys/{id}`** renames a key or sets an earlier time for it to stop. Scope `keys:write`. No migration: the column came with D-117.
- **A key that stops can make only keys that stop no later.** The login check hands the stop time of the calling key to core (`caller.expiresAt`). `createKeyAs` refuses a new key with no time, or a later time, from such a caller. A swap by such a caller gives the new key the same time.

**How it keeps the two promises**
- **Agents prepare, people approve.** The route can only make a key safer. The body takes only `name` and `expiresAt`, and a `null` is refused, so a key cannot clear a stop time. The stop time can be set and can move closer, never later (checked in the code, and again in the update, so two calls at the same moment give the earlier time). A key cannot change the scopes, the approval mode, the daily limit or the pause of any key: those stay a person's job (`updateKeyControlsAs`). A key cannot make a key that lives longer than itself. A scan test checks every one of these.
- **Transactional mail is never held.** The route sends nothing. Changing a key does not touch a stream, a queue or a sending limit. The daily limit counts the two new log actions like other key changes, and it still never counts a send.
- Tenant isolation: a key of another account is `404 key_not_found`, the same as a key that does not exist. Reading and writing are scoped by the account of the caller.
- The log holds IDs and the action only. No secret and no hash.

**Known limits**
- A key can change itself and any other key of the account, as it can revoke and pause (D-100). A key with `keys:write` can therefore set a stop time on the key of a person that made it. That only makes a key safer, and the person can make a new one.
- A swap by a caller that stops gives the new key the stop time of the caller, not the stop time of the old key. A key that was made with a stop time loses that time when it is swapped by a caller that does not stop.
- A stop time cannot be removed or moved later by a key. A person can, once sign-in is built.
- One guard has no test of its own: the update of a name also checks that the key is not revoked in the meantime. It only matters in a race, and it is also checked before.

**Existing tests changed on purpose (several, all for the new field or the new route).**
- The exact shape of a key read now has `expiresAt` in `packages/core/src/api-keys.db.test.ts`, `get-key.db.test.ts`, `list-keys.db.test.ts`, and the Workers tests `get-key`, `list-keys` and `key-control`, and the fixtures of the route tests. No check was weakened.
- `tests/approval/key-control.test.ts`: the exact list of key routes now has `PATCH /v1/keys/:id`, and the title says five routes.
- `apps/api/src/get-key-app.test.ts` and `key-control-app.test.ts`: each listed PATCH on `/v1/keys/{id}` among the methods that have no route. PATCH is a route now, so it is out of those two lists. The new route has its own tests.

**Open questions for Mridu** (the default is built; each is a small change)
1. Should a key be able to set a stop time on any key of the account, or only on keys that it made? Default: any key. It only makes a key safer.
2. Should a key be able to rename a paused key? Default: yes. A rename does not free the key.
3. Should a swapped key keep a stop time that the old key had from its start? Default: no, it follows the caller. The swap is for a leaked key, and the new one should not stop at a time that was meant for the old one.

## D-117: Rotate an API key

**Date:** 2026-12-29
**Status:** Proposed. Fifth of five pieces that Mridu asked for with "Pick next five". It starts from the branch of piece 4 (D-116).

**Why.** A key can leak, or a person can leave. The safe fix is a new key. Until now the only way was to make a key by hand, copy the scopes and limits, then revoke the old one. That is slow, and a small mistake (a scope too wide) is easy. A program that uses the old key also needs time to move.

**What it does**
- **`POST /v1/keys/{id}/rotate`** makes a new key with the same name, scopes, approval mode and daily limit, and stops the old key. Scope `keys:write`.
- **The old key stops at once, or at a time that is given** (`oldKeyExpiresAt`). Until that time it works as before. After it, every call gets `401 key_expired`. A stop time can only get closer, never further away.
- **A migration (`0032`) adds one column**, `api_keys.expires_at`. It is empty for every key that exists. I read the SQL. It only adds.
- The login check refuses an expired key on every route, reads too. This is the only change to a path that every call takes.
- New error codes: `key_expired` (401), `key_not_active` (409) and `invalid_key_expiry` (400).

**How it keeps the two promises**
- **Agents prepare, people approve.** The new key is made by the same function as `POST /v1/keys`, so all its rules hold: no scope that the caller lacks, never `keys:write`, and no more freedom than the caller. A key cannot use a swap to get a stronger key, or to make a key that makes keys. A key with `keys:write` can be swapped only by a person (sign-in is not built yet). A **paused** key cannot be swapped, so the kill switch cannot be gone round: a swap would give a free copy.
- **Transactional mail is never held.** The swap sends nothing and touches no queue, no limit of sending and no stream. A key that is swapped keeps the same rule for transactional mail: the daily limit never stops it.
- The secret is shown once, in the answer. It is never saved or logged. A scan test and a database test check this.

**Known limits**
- The new key is made first and the old key stops after it, in two steps. If the call fails in between, both keys work. The answer to a repeat of the call would make a third key. The doc tells people to check `GET /v1/keys`.
- It cannot be repeated safely, as for `POST /v1/keys`. A lost answer means a lost secret. Revoke the new key and swap again.
- A swap with a stop time counts as two changes for the daily limit of the caller (a new key and a stop time).
- The stop time does not show in `GET /v1/keys` yet. Adding a field to that answer changes many tests, so it is a separate piece. (Shown since D-118.)
- One guard has no test: the update of the old key checks that it is not revoked in the meantime. It only matters in a race, and the answer is the same either way.

**Existing tests changed on purpose (one).**
- `tests/approval/key-control.test.ts`: it has an exact list of key routes. It now has `POST /v1/keys/:id/rotate` and the title says four routes. Any other new key route still fails it.

**Open questions for Mridu** (the default is built; each is a small change)
1. Should the old key stop at once when no time is given? Default: yes, so a leaked key never lives on by mistake.
2. Should a swap also be possible for a key that is paused, after a person looked at it? Default: no. A person resumes it first.
3. Should `GET /v1/keys` show when a key stops? Default: not yet. It is a separate piece. **Done in D-118: it shows `expiresAt`.**

## D-116: Broadcast tools: copy, preview, lists of a contact and two filters

**Date:** 2026-12-29
**Status:** Proposed. Fourth of five pieces that Mridu asked for with "Pick next five". It starts from the branch of piece 3 (D-115).

**Why.** An agent that prepares broadcasts needs four small things that were missing. It cannot make a second broadcast from a first one without sending all the words again. It cannot see a draft the way a reader will. It cannot find the broadcasts of one sender or list. It cannot ask which lists a contact is on. They belong together, so they are one piece.

**What it does**
- **`POST /v1/broadcasts/{id}/duplicate`** copies a broadcast, of any status, into a new draft. Scope `broadcasts:write`. The name gets ` (copy)`. It supports `Idempotency-Key`.
- **`GET /v1/broadcasts/{id}/preview`** shows the sender, the subject, the words, whether the domain is verified, and whether the email can be built. Scope `broadcasts:read`. It only reads.
- **`GET /v1/contacts/{id}/lists`** shows the lists of one contact. It needs `contacts:read` and `lists:read`. It shows no address.
- **`senderId` and `listId` filters** on `GET /v1/broadcasts`. A sender or a list of another account gives an empty page, the same as the filters on contacts (D-112).
- No migration and no new package.

**How it keeps the two promises**
- **Agents prepare, people approve.** A copy is a plain draft. It has revision 1 and no approval, so nothing that a person approved before covers it. It sends nothing and makes no email. A test copies a broadcast of every status and checks that no approval is made. The preview and the contact read write nothing.
- **Transactional mail is never held.** None of the four touches a send, a queue or a limit that a send uses. The preview builds the email with the builder of the other stream on purpose: the checks of the address, the name, the subject and the body are the same, and no email with a marketing label is built outside the delivery job. A scan test already guards this, and it was not changed.

**Existing tests changed on purpose (two).**
- `tests/approval/broadcast-draft.test.ts` and `tests/safeguards/broadcast-filter.test.ts`: each has an exact list of broadcast routes. Both now have `GET /v1/broadcasts/:id/preview` and `POST /v1/broadcasts/:id/duplicate`. Any other new route still fails them.

**Not done**
- The `broadcastId` on the email answers (D-110, open question 1). It changes the answer of many routes, so it needs its own piece.
- A visible unsubscribe link in the body, and a preview of it (not built yet).
- A copy with a new name or a new list in the same call. Make the copy, then change it with `PATCH`.

**Open questions for Mridu** (the default is built; each is a small change)
1. Should the preview show the unsubscribe link? Default: no. The real link is made for each reader at send time.
2. Should a copy keep the list? Default: yes, as the sender is kept. `PATCH` can change it.
3. Should a copy of a broadcast that is `sending` be allowed? Default: yes. It only makes a draft.

## D-115: Cancel a broadcast that is sending

**Date:** 2026-12-29
**Status:** Proposed. Third of five pieces that Mridu asked for with "Pick next five". It starts from the branch of piece 2 (D-114).

**Why.** A person approves a broadcast, and then it sends in the background. Until now there was no way to stop it. If a mistake is seen after the approval (a wrong link, a wrong list), the only choice was to let thousands of emails go. An agent or a person with a key needs a stop button, and a stop must never need more approval than the send did.

**What it does**
- **`POST /v1/broadcasts/{id}/cancel`** stops a broadcast that is `sending`. Scope `broadcasts:write`.
- **The emails that are still waiting fail** with the code `broadcast_cancelled`. They show in the results as failed, so nothing is hidden.
- **An email that a worker already took is left alone.** SES may have it. Taking it back could make it go twice.
- **The broadcast becomes `cancelled` for good.** It cannot be sent again, discarded or changed. A new draft is needed. The migration adds one value to the broadcast status list. It only adds.
- **The delivery job also fails an email of a cancelled broadcast.** This covers an email that was held (a slow-down, a pause) and comes back after the cancel. It never reaches SES.
- One log entry, `broadcast.cancelled`, by the key, with the broadcast ID only.

**How it keeps the two promises**
- **Agents prepare, people approve.** A cancel only stops mail. It sends, releases or approves nothing, and it never uses an approval. So it needs no person. It is the same safe direction as a withdraw (D-114) or a key stopping itself (D-100).
- **Transactional mail is never held.** The cancel changes only emails of the marketing stream that belong to this one broadcast. A test makes a transactional email that names the broadcast on purpose, and it is not touched. Transactional delivery was not changed.

**Race safety.** The broadcast row is locked while it is cancelled. The job that ends a broadcast (`sending` to `sent`) either runs first, and then the cancel answers `broadcast_not_sending`, or runs after, and finds a broadcast that is not `sending`. A delivery and a cancel at the same moment give one result for each email: sent once, or failed once, never both. Tests run both races.

**Existing tests changed on purpose (two).**
- `tests/approval/broadcast-draft.test.ts` and `tests/safeguards/broadcast-filter.test.ts`: each has an exact list of broadcast routes. Both now have `POST /v1/broadcasts/:id/cancel`. Any other new route still fails them.

**Not done**
- A "pause and resume" of a broadcast. A cancel is for good.
- An email to the owner when a broadcast is cancelled (owner notices are not built).
- Cancelling a broadcast that is still waiting for approval. That is a withdraw (D-114), or a discard.

**Open questions for Mridu** (the default is built; each is a small change)
1. Should a cancel need a different scope than `broadcasts:write`, for example `broadcasts:send`? Default: `broadcasts:write`, so a key that only prepares can still stop a send.
2. Should the owner get a notice when a cancel happens? Default: no, notices are not built.
3. Should a key at its daily limit be able to cancel? Default: yes, a stop is always allowed. The entry counts as one change.

## D-114: Approval expiry and withdrawal

**Date:** 2026-12-29
**Status:** Proposed. Second of five pieces that Mridu asked for with "Pick next five". It starts from the branch of piece 1 (D-113).

**Why.** A request for a person to approve (D-098) could wait for ever, and an approval that nobody used could stay valid for ever. A person who comes back after a month could approve an action that no longer makes sense. And a key that asked by mistake had no way to take the request back: it stayed open and blocked a new request for the same action.

**What it does**
- **Two new statuses, `expired` and `withdrawn`.** Neither is "open", so the one-open-request rule lets a new request for the same action in. The migration adds two values to the status list. It only adds. Nothing is changed or removed.
- **`POST /v1/approvals/{id}/withdraw`.** The key that asked ends its own request. It works on a request that is waiting, or approved and not used. It is the safe direction, so it needs no person. It cannot approve, reject or use anything, and no other key can withdraw the request.
- **Expiry by a setting.** `APPROVAL_TTL_HOURS` on the pipeline Worker. **When it is not set, nothing expires**, so a deploy changes nothing by surprise. When it is set, the timer ends each request that has waited longer than that for a decision (counted from the ask), and each request that was approved and not used for longer than that (counted from the decision). It writes `approval.expired.<kind>` by the system.
- **No column and no change to the callers.** The job changes the status of old rows. The code that decides and the code that uses an approval already ignore a request that is not waiting or approved, so they needed no new time check, and no feature has to pass a time limit around.
- The list filter `status` takes the two new values. A person who tries to decide an expired or withdrawn request gets `approval_already_decided` with a message that says what happened.

**How it keeps the two promises**
- **Agents prepare, people approve.** Neither new way can approve, reject or use a request. Both only end one. The one writer of approval requests is still `packages/core/src/approvals.ts`. A withdraw and a use at the same moment cannot both win, and neither can an approval and an expiry: each is one statement.
- **Transactional mail is never held.** No send path is touched.

**Existing tests changed on purpose (three).**
- `tests/approval/approval-gate.test.ts`: the exact list of routes on approvals now has `POST /v1/approvals/:id/withdraw` and its method guard.
- `tests/approval/contact-changes.test.ts`: its check that no route approves now lets this one route through, by name. Any other route with "approv" in it still fails.
- `tests/safeguards/body-cleanup.test.ts`: the timer now has a fourth job, `runApprovalExpiryJob`, after the body cleanup. The body cleanup still comes after the first three.

**Not done**
- A person withdrawing a request from the dashboard (sign-in is not built). A person can reject it.
- A reminder to the person before a request expires.
- A different time limit for each kind of request.

**Open questions for Mridu** (the default is built; each is a small change)
1. How long should a request wait? Default: **not set** (never expires). I recommend 168 hours (seven days) when you turn it on.
2. Should an approved request that nobody used also expire? Default: yes, counted from the decision, with the same limit.
3. Should a key at its daily limit be able to withdraw? Default: yes, as a key at its limit may still stop itself (D-100). The withdraw still counts as one change.
4. Should the scope to withdraw be its own (`approvals:write`)? Default: `approvals:read`, so there is no new scope that could drift toward deciding.

## D-113: Sender control: make, rename and remove a sender

**Date:** 2026-12-29
**Status:** Proposed. First of five pieces that Mridu asked for with "Pick next five". It starts from `main` after PR 114. Please review once.

**Why.** A sender identity (D-018) is needed for a broadcast draft (D-101), but a customer had only read routes for senders. The core function that makes a sender (`createSenderIdentity`) had no door: its own comment said "who may call this, changing or removing an identity" were not done.

**What it does**
- **`POST /v1/senders`** makes a sender: a domain ID, a from address and a from name. All the checks of `createSenderIdentity` stay (own domain, no free mailbox, the address is on the domain, a safe name). It is safe to repeat: the same address and name gives the same sender (`200`), the same address with another name is `409 sender_exists`.
- **`PATCH /v1/senders/{id}`** changes the name only. The address is fixed: another address is another sender.
- **`DELETE /v1/senders/{id}`** removes a sender, and **goes through the approval gate** with the existing kind `delete_data` (no new kind, no migration). A sender that any broadcast points at is kept (`409 sender_in_use`), as for lists (D-103).
- The scope is `domains:write`, because a sender is part of the sending setup of a domain (D-065). No new scope.
- The activity log gets `sender.created`, `sender.renamed` and `sender.deleted`, by ID only.

**A rule that I added: no rename under an open send request.** A rename changes the name that people see on the email. A person who approves a broadcast approves the words, and the name would be a part of the email that they did not see change. So a rename is refused (`409 sender_in_use`) while a draft of this sender has a send request that is waiting, or approved and not used. It is checked again inside the transaction, with the sender row locked, so a request that comes in at that moment still stops it. Emails already queued keep the name they were queued with, so a broadcast that is `sending` is not affected.

**How it keeps the two promises**
- **Agents prepare, people approve.** A key cannot send, release or approve with these routes. Removing data goes through the gate. A rename cannot change an email under a person's approval.
- **Transactional mail is never held.** No billing, ceiling or safeguard code is touched. A sender that is removed does not stop a send by a plain `from` address.

**Existing tests changed on purpose (five files).** All five are about the sender routes now having more methods, or about where a request of the kind `delete_data` is opened:
- `apps/api/src/list-senders-app.test.ts` and `apps/api/src/list-senders.workers.test.ts`: `POST` is a route now, so the 405 tests use `PUT`, `DELETE` and `PATCH` (and `PUT` in the Workers test), and the `Allow` header says `GET, POST`.
- `apps/api/src/get-sender-app.test.ts` and `apps/api/src/get-sender.workers.test.ts`: `DELETE` and `PATCH` are routes now, so the no-such-route tests keep `POST` and `PUT` (the Workers test uses `PUT`).
- `tests/approval/contact-changes.test.ts`: the list of files that open a `delete_data` request now has `sender-control.ts`. It still refuses any other file.

**Not done**
- Who may call these through the dashboard (roles come with sign-in).
- A change of the address of a sender.
- A "default sender" for an account.

**Open questions for Mridu** (the default is built; each is a small change)
1. Should a rename also need a person to approve it? Default: no, only the rule above.
2. Should a key with only `domains:write` be able to make a sender, or should there be a scope `senders:write`? Default: `domains:write`.
3. Should removing a sender that only discarded broadcasts point at be allowed? Default: no, the broadcast is the record.

## D-112: Two filters on the contact list: by list and by block

**Date:** 2026-12-29
**Status:** Proposed. Fifth of five pieces that Mridu asked for with "Pick next five". It starts from the bulk block (D-111). Please review once.

**Why.** A customer who makes a list (D-103) and blocks addresses (D-108, D-111) could not see the result. `GET /v1/contacts` could not say who is on a list, or whose address is blocked. The only way was to read every contact and every list member by hand.

**What it does**
- **`listId`** on `GET /v1/contacts`: only the contacts that are on this list.
- **`blocked`** on `GET /v1/contacts`: `true` gives the contacts whose address is blocked for all mail (a bounce, a complaint or a manual block). `false` gives the others.
- Both work with each other and with `subscriptionStatus`, `since` and `until`. Paging is the same.
- **Only a read.** No new route, no write, no new field in an answer. Nothing sends, queues or approves.
- **A list of another account**, and one that does not exist, give an empty page and no error. The two cases look the same. Both look-ups (list members and suppressions) are tied to the account of the contact, so one account cannot see another account's rows.
- **An unsubscribe does not count as blocked.** It stops marketing only (D-016). `subscriptionStatus=unsubscribed` already finds it.
- **There is no filter by address.** An address in a URL would reach the logs of every proxy on the way, so the contact read has no search by address (D-059). A source test keeps it that way.

**How it keeps the two promises**
- **Agents prepare, people approve.** A read. Nothing here sends or releases anything.
- **Transactional mail is never held.** A read changes nothing about any email.

**Existing test changed on purpose (one):** `tests/approval/lists.test.ts` lists the files that may read list members, to make sure the send code never does. `packages/core/src/read-contacts.ts` is now in that list, because the contact list reads list members to narrow a page. It sends nothing. The test still refuses any other file, so the send code still cannot read lists.

**Not done**
- A filter by a list on `GET /v1/emails`.
- A filter on the contact list by a block reason.
- Showing the lists of a contact in its answer.

**Open questions for Mridu** (the default is built; each is a small change)
1. Should `blocked` also count an unsubscribe (marketing only)? Default: no.
2. Should a list that is not yours answer `404` instead of an empty page? Default: an empty page, like the other filters.
3. Should the contact list also filter by a block reason (bounce, complaint, manual)? Default: not yet.

## D-111: Block many addresses and unsubscribe many contacts in one call

**Date:** 2026-12-29
**Status:** Proposed. Fourth of five pieces that Mridu asked for with "Pick next five". It starts from the broadcast filter (D-110). Please review once.

**Why.** D-108 gave a key a way to block one address and unsubscribe one contact. A customer who gets a list of 300 people who asked for no mail had to make 300 calls, and each one counts against the daily limit of the key. D-108 listed this under "Not done".

**What it does**
- **`POST /v1/suppressions/import`** takes `{ "emails": [...] }`, 1 to 500 addresses, and blocks all of them for all mail (reason `manual`), as `POST /v1/suppressions` does for one.
- **`POST /v1/contacts/unsubscribe`** takes `{ "contactIds": [...] }`, 1 to 500 contacts, and stops marketing mail to all of them (reason `unsubscribe`), as the single route does for one.
- Both answer `200` with `{ total, created, alreadyBlocked }`.
- **All input is checked first.** One bad address, or one ID that is not a contact of the account, refuses the whole call, names its position, and changes nothing.
- Each address goes through `suppressAddress`, the one writer of suppressions, so every rule stays: an unsubscribe never widens, a manual block widens an unsubscribe, a bounce stays a bounce, and nothing removes a block.
- The code is in its own file, `packages/core/src/address-bulk.ts`.

**How it keeps the two promises**
- **Agents prepare, people approve.** This does not send mail and does not release anything. It only stops mail. A block is the safe direction. This is why it needs no approval, as for D-108.
- **Transactional mail is never held.** The bulk unsubscribe stops marketing only. The bulk block stops all mail on purpose, and only for an address that a person asked to be blocked. This is the same as the single block (D-016).

**Limits and checks**
- 500 is a setting in code (`MAX_BULK_ADDRESSES`) for now. It is not a plan limit or a safeguard number, but it is a number that Mridu may want in a setting.
- It is not one database transaction. Each address is its own small write. If the call stops half way, send the same call again. The first addresses count as `alreadyBlocked`.
- The daily limit of a key is checked once, when the call starts. A call can go over the limit by up to 500. This is looser than 500 single calls.

**Existing tests changed on purpose (two)**
- `tests/approval/contact-changes.test.ts`: the list of write routes under `/v1/contacts` now has `POST /v1/contacts/unsubscribe`.
- `tests/safeguards/address-control.test.ts`: the list of suppression routes now has `POST /v1/suppressions/import`, and the list of unsubscribe routes has the new route.
Both tests still refuse any other route. Nothing was loosened.

**Not done**
- Removing a block. Nothing does it, on purpose.
- A bulk block by contact ID, and a block that also turns the contact unsubscribed.
- An import from a file.

**Open questions for Mridu** (the default is built; each is a small change)
1. Should the daily limit of a key count every address in a bulk call? Default: no, one check at the start.
2. Is 500 the right most? Default: 500. The contact import takes up to 10,000, but it needs approval over 1,000.
3. Should a bulk block of more than some number need a person to approve it? Default: no, because a block only stops mail.

## D-110: A broadcast filter on emails, events and stats

**Date:** 2026-12-29
**Status:** Proposed. Third of five pieces that Mridu asked for with "Pick next five". It starts from body cleanup (D-109). Please review once.

**Why.** `GET /v1/broadcasts/{id}/results` (D-107) says that 38 emails failed. It does not say which ones, or who. A customer could read all of the emails of a month and look for the broadcast by hand.

**What it does**
- **`broadcastId`** is a new query on `GET /v1/emails`, `GET /v1/events` and `GET /v1/stats`. It is the same as the filters that already exist for a contact, a domain and a stream (D-078, D-079, D-085 to D-091). It works with them: a row must match all of them.
- `GET /v1/emails?broadcastId=bct_...&status=failed&failureCode=recipient_suppressed` lists the emails that failed for one reason. The events and the stats follow the same way.
- **It only narrows a read.** No route, no write and no new field in an answer. Nothing sends, queues or approves.
- **A broadcast of another account**, and one that does not exist, give an empty page (or zeros) and no error. The two cases look the same, so a key cannot find out if a broadcast ID exists in another account. In the events and the stats, the emails are looked up in the caller's account only (a second lock, as for the other filters).
- A broadcast ID of the wrong shape gives `400 invalid_request` with the field `broadcastId`. The scope is checked before the query, as before.

**How it keeps the two promises**
- **Agents prepare, people approve.** It is a read. Nothing here sends or releases anything.
- **Transactional mail is never held.** A read changes nothing about any email.

**Existing tests changed:** none.

**Not done**
- The broadcast ID is not in the answer of an email (`GET /v1/emails/{id}`) or in a list item. Adding a field is allowed (the API only grows), but it changes the exact answers that many tests check. It needs its own change.
- A filter on a list, so that a customer could see the emails of one audience.

**Open questions for Mridu** (the default is built; each is a small change)
1. Should an email show its broadcast ID in its answer? Default: not yet.
2. Should a broadcast of another account answer `404` instead of an empty page? Default: an empty page, the same as the other filters.
3. Should `GET /v1/broadcasts/{id}/results` also take a time window? Default: no.

## D-109: Body cleanup: delete the saved body of an old email

**Date:** 2026-12-29
**Status:** Proposed. Second of five pieces that Mridu asked for with "Pick next five". It starts from address control (D-108). Please review once.

**Why.** The text and HTML of every transactional email stay in R2 for ever. A body is private text (CLAUDE.md, rule 6). Nothing needs it once the email was handed to SES or failed: the API never gives a body back, and only the queue job reads it to build the email.

**What it does**
- **A cleanup job** runs on the timer of the pipeline Worker, after the auto-pause check and the sweep. It deletes the body of each email that is **not `queued`** and is older than the retention time, the oldest first, up to a batch size.
- **Two settings, both optional until you turn it on.** `BODY_RETENTION_DAYS` is a whole number of days. **When it is not set, the job does nothing and bodies are kept**, so a deploy never deletes anything by surprise. When it is set, `BODY_CLEANUP_BATCH_SIZE` is required. A bad value fails the run and names the setting, never the value.
- **Delete first, mark second.** `messages.body_deleted_at` (migration `0029`, one new column and one index, both additive) is set after the delete worked. A body that could not be deleted is found again by the next run. Deleting twice is safe.
- **One failure does not stop the others.** The run counts failures, logs counts only, and then fails, so a problem shows in the cron history.
- **The log.** Each deleted body writes `message.body_deleted`, by the system, with the email ID. Never an address or a word of the body.
- **The scheduled run** now has three jobs. If all three fail, the error says "All scheduled jobs failed." For two it still says "Both".
- **A new type, `BodyEraser`** (`createR2BodyEraser`), is separate from the body store on purpose. The code that sends can read and write bodies. Only the cleanup job gets the eraser. The API Worker has no way to delete a body.

**How it keeps the two promises**
- **Agents prepare, people approve.** Nothing here sends, releases or approves anything. No route, key or tool starts it. It runs from the timer only.
- **Transactional mail is never held.** The job only touches an email that already ended. A queued email keeps its body, so a held email is never hurt, however long it waits.

**Existing tests changed:** none.

**Not done**
- Marketing bodies. A broadcast keeps its words on the broadcast row, not in R2, so this job does not touch them. They need their own rule.
- A body that belongs to an account that was deleted. There is no account deletion yet.
- Telling a customer that a body is gone. The API never returned bodies, so nothing changed for them. A `bodyDeleted` field could be added later.

**Known limit.** The retention time counts from when the email was created, not from when it was sent. A held email that waits for weeks is not touched while it is queued, and its time runs from creation, so its body may go soon after it ends.

**Open questions for Mridu** (the default is built; each is a small change)
1. How many days should we keep bodies? Default: not set, so none are deleted. I suggest 30, and a talk with a lawyer.
2. Should the retention time count from when the email was sent, not created? Default: created.
3. Should the cleanup also remove the words of old broadcasts and drafts? Default: no, a separate decision.

## D-108: Address control: block an address, unsubscribe a contact

**Date:** 2026-12-29
**Status:** Proposed. First of five pieces that Mridu asked for with "Pick next five". It starts from `main`. Please review once.

**Why.** The only blocks that a customer could make were the ones that we made: an unsubscribe through the link, a bounce or a complaint. A customer whose own system got a request, such as "stop writing to me" in a reply, had no way to say so to us.

**What it does**
- **`POST /v1/suppressions`** (scope `contacts:write`) blocks all mail to one address. The reason is `manual`, which already existed, and the scope is `all` (D-016).
- **`POST /v1/contacts/{id}/unsubscribe`** (scope `contacts:write`) unsubscribes one contact. It blocks marketing only and turns the contact `unsubscribed`.
- Both go through `suppressAddress`, the one function that writes a suppression. It is safe to repeat. It widens an unsubscribe to all mail, and nothing else. It never removes or narrows a block.
- **No route removes a block.** A source test checks that no code deletes a suppression and no route is a delete on suppressions.
- The activity log gets the same entries as for the link: `address.suppressed` and `contact.unsubscribed`, with the key as the actor and IDs as targets. Never an address.
- A key's daily limit of changes (D-100) counts both. A contact of another account answers `404`, like an unknown one.

**How it keeps the two promises**
- **Agents prepare, people approve.** Both actions only stop mail. Neither sends, queues, approves or releases anything. A source test checks that the code has no call to send, queue or approve.
- **Transactional mail is never held.** `POST /v1/contacts/{id}/unsubscribe` blocks marketing only. `POST /v1/suppressions` blocks all mail, which is its purpose: a suppressed address may stop transactional mail (CLAUDE.md, rule 3).

**Old tests changed on purpose.** `tests/approval/contact-changes.test.ts` lists the exact contact routes that change data. It now lists `POST /v1/contacts/:id/unsubscribe`, and its title says "these routes". Nothing is loosened: any other new route still fails the test. Two tests said that `POST /v1/suppressions` answers `405` with `Allow: GET`. That was true until now. `apps/api/src/list-suppressions-app.test.ts` and `apps/api/src/list-suppressions.workers.test.ts` now expect `Allow: GET, POST`, and check the other methods (`PUT`, `DELETE`, `PATCH`) for the `405`.

**Not done**
- Removing a block. By the rule, nothing re-adds a suppressed address. A person may need a way to undo a mistake (for example a manual block by a wrong key). That needs a decision and a person's approval path.
- A block of many addresses in one call, and a block that expires.

**Known limit.** A key with `contacts:write` can block any address of its account. A wrong block cannot be undone through the API.

**Open questions for Mridu** (the default is built; each is a small change)
1. Should a person (not a key) be able to remove a manual block, with an approval? Default: not now, nothing removes a block.
2. Should blocking need its own scope instead of `contacts:write`? Default: no, `contacts:write`.
3. Should a block of an address that is a contact also turn the contact `unsubscribed`? Default: no. The block already stops all mail.

## D-107: Broadcast results: the end of a broadcast and what happened to its emails

**Date:** 2026-12-29
**Status:** Proposed. Fifth of five pieces that Mridu asked for with "Pick next five". It starts from marketing delivery (D-106). Please review once.

**Why.** After the send (D-105) and the delivery (D-106), a broadcast stayed `sending` for ever, and nobody could see how many emails were delivered, bounced or failed.

**What it does**
- **A new broadcast status, `sent`** (migration `0028`, one additive statement: `ALTER TYPE ... ADD VALUE 'sent'`). A broadcast turns from `sending` to `sent` when **no email of it is still `queued`**: each one was handed to SES, or it failed. This is checked after every email that reaches its end in the marketing delivery job, after a repeat job for an email that is not queued any more (so a broadcast that a failed call left open is finished by the next job), and after the sweep fails a stuck marketing claim (D-036).
- **One statement, safe to repeat.** `finishBroadcastOfMessage` (`packages/core/src/broadcast-results.ts`) moves only a broadcast that is `sending`, in the account of the email, and only when no email of it is queued. The activity log gets one `broadcast.sent` entry, by the system, in the same transaction. Two last emails that finish at the same moment write one entry.
- **`GET /v1/broadcasts/{id}/results`** (scope `broadcasts:read`): counts of the emails by state (`queued`, `sent`, `delivered`, `bounced`, `complained`, `failed`), the number of recipients, and the failure codes with their counts. It reads only, and it is not written to the activity log (D-054). Another account's broadcast answers `404`, the same as an unknown one.
- **The list filter** `status` now accepts `sent`.

**What `sent` means.** It means that SES took every email that could go, and the others failed. It does **not** mean that every email arrived. A bounce or a complaint comes later and changes the email, never the broadcast.

**How it keeps the two promises**
- **Agents prepare, people approve.** Nothing here sends or releases anything. The route reads. The status change only moves `sending` to `sent`, and no route, key or tool can call it: only the marketing delivery job and the marketing sweep do (a source test checks it).
- **Transactional mail is never held.** The finish code runs only for marketing emails. The transactional delivery code and the transactional sweep never call it (a source test checks it).

**Old tests changed on purpose.** `tests/approval/broadcast-draft.test.ts` lists the exact broadcast routes. It now lists `GET /v1/broadcasts/:id/results`, a read route, and nothing else. `apps/api/src/broadcasts-app.test.ts` used `status=sent` as its example of a bad status. `sent` is a real status now, so the example is `status=done`, and a new check shows that each of the four statuses reaches core.

**Not done**
- **The first-broadcast review and the free-plan card rule (CLAUDE.md, rule 4) are still not built.** Today a person approves every broadcast (D-098, D-101), but nothing stops a brand-new account from sending its first broadcast with that one approval, and nothing asks a free account for a card. Both need plans and billing (Polar), which are not built.
- Opens and clicks. Apple Mail Privacy Protection and link scanners fake them (CLAUDE.md, Gotchas), so they need their own decision.
- A timeout for a broadcast that stays `sending` for days (for example behind a long pause). It stays `sending` until its emails move.
- Rates (a bounce rate or a complaint rate) in the answer. The counts are there to work them out.

**Known limits**
- The check after each email reads the emails of one broadcast until it finds a queued one. While many remain queued, that is fast. It is one extra statement for each email that ends.
- A broadcast that was `sending` before this release, with all emails already sent, turns `sent` when the next job touches one of its emails, not at once.

**Open questions for Mridu** (the default is built; each is a small change)
1. Should `sent` wait for delivery news (delivered or bounced) before it turns `sent`? Default: no. It means "all handed to SES or failed", so a late bounce cannot move it back.
2. Should the answer show rates (bounced / recipients) too? Default: no, only counts.
3. Should a broadcast that stays `sending` for more than some days be marked in some way? Default: no.

## D-106: Marketing delivery: the queued broadcast emails go to SES

**Date:** 2026-12-29
**Status:** Proposed. Fourth of five pieces that Mridu asked for with "Pick next five". It starts from the broadcast send (D-105). Please review once.

**Why.** The broadcast send (D-105) saves one queued email per person and puts their IDs on the marketing queue. Nothing read that queue. This piece reads it and sends each email through SES.

**What it does**
- **`deliverMarketingMessage`** (`packages/core/src/deliver-marketing.ts`) is the job for one marketing email. It reads the email, the contact, the sender domain and the broadcast. The words come from the broadcast row. A marketing email has **no body in R2**.
- **It checks again at delivery time**, because a person can unsubscribe, bounce or complain after the send saved the email: any suppression (for all mail or for marketing only) fails the email with `recipient_suppressed`. A contact who is no longer `subscribed` fails it with the new code `recipient_not_subscribed`. A domain that is not `verified`, or a sender on the free-mailbox list, fails it too.
- **Every email has the unsubscribe link and both `List-Unsubscribe` headers.** The mail builder already refuses a marketing email without them. The link is signed per message (D-051).
- **Only the marketing pause holds it**, with a retry in the wait that the settings give. A transactional pause never holds a marketing email, and a marketing pause never holds a transactional one.
- **The last steps are shared code.** `claimAndSend` (moved out of `deliverMessage` without a change in behavior) asks the limiter for a slot of the given stream, claims the email once, calls SES and records the result. A SES block (D-053) now pauses the stream of the email that met it. Before, it always paused the transactional stream, because only transactional mail was sent. The 71 existing delivery tests pass without a change.
- **The pipeline Worker** reads the new queue (`altsend-marketing`, dead-letter queue `altsend-marketing-dlq`, same retry numbers as the transactional queue). Its name is a setting, `MARKETING_QUEUE_NAME`, set in `wrangler.jsonc`. A held job goes back on the marketing queue with a delay. The dead-letter queue has no reader, on purpose: the email stays `queued` in Postgres and the sweep puts a new job back.
- **The sweep covers both streams** (D-036). Each stream is swept into its own queue. If one fails, the other still runs, and the run reports the error. A run where both fail says so.
- **New settings on the pipeline Worker** (read by the marketing queue only, so a missing one never stops transactional mail): `UNSUBSCRIBE_SECRET`, optional `UNSUBSCRIBE_PREVIOUS_SECRETS`, and `UNSUBSCRIBE_BASE_URL` (the tracking host, https). A bad or missing one throws before the database is opened, and the error names the setting and never shows a value.
- **Database:** nothing. No migration.

**How it keeps the two promises**
- **Agents prepare, people approve.** Nothing here can start a send. The only way to get an email on the marketing queue is the broadcast send, which needs the approval (D-105). A source test checks that only the pipeline Worker calls the delivery code, and that no API route, edge code or MCP code does.
- **Transactional mail is never held.** The transactional delivery code does not read broadcasts, the unsubscribe code or the marketing pause (a test reads the source). The marketing pause, the marketing daily cap and the marketing checks live only in the new code. A queue and a limiter slot for each stream are separate.

**Old tests changed:** none.

**Not done.** The broadcast turning `sent` and per-broadcast results (D-107), the first-broadcast review and the free-plan card rule (CLAUDE.md, rule 4), a visible unsubscribe line and a postal address in the body, open and click tracking, a Workflow for very large sends, a retry of a message that failed with `outcome_unknown`.

**Known limits**
- A broadcast larger than the daily marketing cap (D-029) is not failed. Its jobs wait and go back on the queue with the delay that the limiter gives, until the cap resets.
- The sender must stay verified. If a domain is removed after the send, the emails fail with `sender_domain_not_verified`.
- `UNSUBSCRIBE_SECRET` must be the same on the pipeline Worker (it signs the links) and on the API Worker (it reads them). A different value makes every link answer "not found".

**Open questions for Mridu** (the default is built; each is a small change)
1. Should every marketing email carry a visible unsubscribe line and the sender's postal address in the body? Many countries require them. Default: no. The body is what the person wrote, and the headers give a one-click unsubscribe. This needs a decision about the address for each account.
2. Should an email for a person who unsubscribed after the send count as `failed` or as `skipped`? Default: `failed` with the code `recipient_not_subscribed`, so it is visible. Results (D-107) can show it apart.
3. Should a very large broadcast be allowed to wait for days when it is larger than the daily cap? Default: yes, it waits and is not failed.

## D-105: Broadcast send: the approved draft becomes queued emails

**Date:** 2026-12-29
**Status:** Proposed. Third of five pieces that Mridu asked for with "Pick next five". It starts from usage counts (D-104). Please review once.

**Why.** A broadcast draft (D-101) and its approval request exist, and a person can approve. Nothing used the approval. This piece is the first code that turns an approved draft into emails.

**What it does**
- **`POST /v1/broadcasts/{id}/send`** (new scope `broadcasts:send`, no body). Core function `sendBroadcastAs` in `packages/core/src/broadcast-send.ts`.
- **One transaction.** It locks the draft row, checks it is a draft, checks the sender domain is `verified`, checks the marketing stream is not paused, **then uses the approval** (`useApproval`, D-098) for exactly `broadcast.r<revision>`, saves one queued `marketing` email per person, sets the broadcast to `sending` and writes the activity log. If no one is left to send to, it rolls back, so the approval is free again.
- **The door queues after the commit.** The API Worker puts the saved IDs on a new queue, `altsend-marketing` (binding `MARKETING_QUEUE`), in batches of 100. Marketing and transactional mail never share a queue (CLAUDE.md). A queue failure is not an error for the caller: the emails stay saved, and the answer says `queued: false`.
- **Who is in the audience** is one rule, `audienceCondition` in `broadcasts.ts`: stored opt-in, no suppression, on the list if there is one. The count that the approval screen shows and the send use the same code.
- **Database (migration `0027`, additive).** The broadcast status gets the value `sending`. The email gets `broadcast_id`, with a link to the broadcast of the same account. A unique index on `(broadcast_id, contact_id)` means one person gets one email of a broadcast, even if a send ran twice. `broadcasts` gets a unique key on `(account_id, id)` so the link can be made. The generated SQL put the link before the key it needs, so I moved the statements into the right order. Nothing else was changed in it.

**How it keeps the two promises**
- **Agents prepare, people approve.** `broadcasts:send` only gives the right to *call* the route. Without an approved request for this draft and this revision the call answers `approval_required` and saves nothing. A key in the mode `blocked` cannot send. A person decides in the approval gate, and no key can decide (a test checks it). `tests/approval/broadcast-send.test.ts` reads the source and fails if the approval is used after the first save, if a second place makes the emails, if a second route sends, or if the queue is called before the emails are saved.
- **Transactional mail is never held.** The send reads only the marketing pause. It never touches the transactional queue, and a transactional pause does not stop a broadcast. Nothing in transactional sending reads a broadcast.

**Old tests changed on purpose.** `tests/approval/broadcast-draft.test.ts` said that no route sends, that no `broadcasts:send` scope exists, and that nothing uses the approval. Those facts are now different by design. The new text checks where each thing lives: the approval is opened in the draft code and used in the send code only, one send route exists, the scope exists and no scope approves or releases. The test is stricter about *where*, and it is not skipped or weakened for anything else. Three other old tests changed for the same reason or a nearby one: `apps/api/src/broadcasts-app.test.ts` no longer expects `POST /v1/broadcasts/{id}/send` to be missing (that route now has its own tests), `packages/core/src/api-keys.db.test.ts` used `broadcasts:send` as its example of an unknown scope and now uses `broadcasts:approve`, and `packages/core/src/broadcasts.db.test.ts` read the first `broadcast.created` entry of the whole table, which failed at random when other tests made drafts at the same time, so it now reads the entry of its own account.

**Not done.** The delivery of these emails to SES (D-106), the sweep for emails that no job picked up, the broadcast turning `sent`, per-broadcast results, the first-broadcast review and the free-plan card rule (CLAUDE.md, rule 4), a Workflow for very large sends, a person's send button.

**Known limits**
- The whole send is one transaction. A very large audience (hundreds of thousands) needs a Workflow that works in batches (ARCHITECTURE intent in CLAUDE.md). Not built.
- A contact who unsubscribes after the send saved the emails is checked again at delivery time (D-106).
- A discarded broadcast cannot be sent. A broadcast that is sending cannot be edited, discarded or asked again (`broadcast_not_draft`).

**Open questions for Mridu** (the default is built; each is a small change)
1. Should the key that asks for approval also be the key that sends? Default: any key with `broadcasts:send` in the account can send an approved draft. A person may prefer that only a person's own click sends. This needs sign-in, so it waits.
2. Should a send that finds *fewer* people than the approval said still go? Default: yes, as long as there is at least one. The answer shows the real number.
3. Should a failed queue call make the send fail and roll back? Default: no. The emails are saved and a sweep (D-106) queues them. Rolling back would need a queue call inside the transaction.

## D-104: Usage counts: how many active contacts in a month

**Date:** 2026-12-29
**Status:** Proposed. Second of five pieces that Mridu asked for with "Pick next five". It starts from audience lists (D-103). Please review once.

**Why.** Billing is by active contacts (CLAUDE.md): an address that we emailed in the calendar month. Stored contacts are free. Before any plan or limit can be built, the number has to exist and be right. This piece builds only the number, and one route to read it.

**What it does**
- **`GET /v1/usage?month=2026-12`** (new scope `usage:read`) gives the active contacts and the emails of one calendar month, in total and for each stream, plus a limit, what remains and whether the count is over it.
- **The number comes from the send records, each time.** It counts the different contacts that have an email with `sentAt` in the month. It is not a counter that could drift (CLAUDE.md, "Active contacts").
- **A new index, `messages (account_id, sent_at)`** for emails that were sent. Migration `0026`, additive. Without it, a count for one month would read every email of the account.

**The choices**
- **"Emailed" means SES took the email (`sentAt`).** A queued email, and one that failed before it left (for example `recipient_suppressed`), do not make a contact active. We do not charge for mail that never left. The other choice, the time the email was made, would count mail that is stuck in the queue.
- **The month is in UTC.** A customer in another zone may see a different month on their own clock. One fixed rule is easier to explain and to check than one per account.
- **A limit is a number to show, never a stop.** CLAUDE.md, rule 3: billing limits never delay or block a transactional send. This code only reads. `tests/safeguards/usage.test.ts` reads the source and fails if the send code, the queue Worker or the SES event Worker knows about usage, or if the usage code writes anything.
- **The limit is one setting, not a plan.** `ACTIVE_CONTACTS_LIMIT` is read by the API Worker. It is optional: without it the answer has `limit: null`. A bad value gives `server_misconfigured` on this route only, and names the setting. Plans and prices come with billing (Polar), and this setting will then give way to the limit of the plan. No number is hard-coded (CLAUDE.md, rule 9).
- **The month is optional.** Without it the route answers for the month that is running now, in UTC. The answer always says which month it is for. The stats route (D-062) has no default, so an answer never depends on the day of the question. A bill is for "this month", so a default is more useful here.

**Not done.** Plans, prices, the real limit per plan, a warning when a limit is near, a bill, Polar, and a history of past months in one call (ask for each month). The 30-email marketing ceiling and the free-plan card rule are not built.

**Open questions for Mridu** (the default is built; each is a small change)
1. Should an email that SES took but that later bounced still make a contact active? Default: yes. We sent it, and SES charges for it.
2. Should the month follow the time zone of the account, not UTC? Default: no, UTC for all.
3. Should the limit be shown to a key that has only `usage:read`, or kept for a person in the dashboard? Default: shown. It is a plain number.

## D-103: Audience lists: name a group of contacts, and send a broadcast to it

**Date:** 2026-12-29
**Status:** Proposed. First of five pieces that Mridu asked for with "Pick next five". It starts from the contact changes (D-102). Please review once.

**Why.** A broadcast goes to "everyone with a stored opt-in". That is too wide for most marketing mail: a company wants to write to its customers, or to the people who joined a waiting list, not to everyone. A list is the smallest way to name a group. It is also the place where the approval can say who gets the mail.

**What it does**
- **Eight routes** under `/v1/lists`: make (or find by name), page, read, rename, delete, add contacts, take one contact off, and page the contacts of one list. Two scopes are new: `lists:read` and `lists:write`.
- **A list holds no consent.** This is the rule that matters most. A contact on a list gets marketing mail only with a stored opt-in and no suppression, as it did before. Putting a contact on a list changes no status and writes no consent. `tests/approval/lists.test.ts` reads the source and fails if the list code changes a status, writes a consent or changes a suppression.
- **Delete goes through the gate (D-098), kind `delete_data`.** The same pattern as the domain removal and the contact delete: the first call asks, a person decides, the same call deletes. Only the list and its links go. The contacts stay.
- **Broadcasts and imports get an optional `listId`.** A broadcast with a list goes only to the people on it who opted in and are not suppressed. The approval request says the list name and the count for that list. A change of the list makes a new revision, so an old approval does not cover it. An import can put every imported contact on a list. The `listId` is part of the approval fingerprint of a big import.

**The choices**
- **Name is unique per account, in any case.** "Customers" and "customers" are one list. Making a list that exists gives it back (`created: false`). That makes the route safe to repeat without an `Idempotency-Key`.
- **Contacts are added by ID, not by address.** Rule D-071 says no read by address. An agent that has an address makes the contact first (`POST /v1/contacts`) or imports it with a `listId`.
- **Add is all or nothing,** with a place in the error (`contactIds.1`), as the import does for an address. 1 to 1,000 IDs per call.
- **A list that a broadcast uses cannot be deleted** (`list_in_use`). A broadcast that points at a deleted list would send to nobody, or to everybody, and both are wrong. The check runs before the person is asked, and again inside the delete.
- **A contact delete takes its links with it.** A contact that has history is still kept (D-102).
- **Taking one contact off a list needs no approval.** Nothing is lost, because the contact can be put back. A delete of the list itself is different: it forgets who was on it.
- **The count shows only people who can get the mail.** `memberCount` on a list is every contact on it. The number in a send request is only those with an opt-in and no suppression.

**Known limit.** A discarded broadcast still points at its list, and a discarded broadcast cannot be changed. So it keeps the list from being deleted (`list_in_use`). The message says to change the broadcast, which is not possible for a discarded one. A later piece should let a discard let go of the list.

**Not done.** A list in the send itself: the send does not exist yet (the next pieces). Segments (a list made of a filter). A contact on a list from the single `POST /v1/contacts` route. A list in the dashboard.

**Open questions for Mridu** (the default is built; each is a small change)
1. Should a list be allowed to have the same name as another list in a different case? Default: no. They are one list.
2. Should taking a contact off a list need approval when the list has more than 1,000 contacts? Default: no.
3. Should a broadcast with no list keep going to everyone with an opt-in? Default: yes. The other choice is to make a list required, so nobody sends to everyone by mistake. That is safer, but it changes `POST /v1/broadcasts` for people who already use it, so it needs `/v2` or your word.

## D-102: Contact changes: a big import and a delete go through the approval gate

**Date:** 2026-12-29
**Status:** Proposed. Last of the five separate pull requests that Mridu ordered. It starts from broadcast drafts (D-101). Please review once.

**Why.** CLAUDE.md, rule 2: "a contact import over 1,000" and "deleting or merging data" go through the one approval gate. The gate (D-098) was built with these kinds (`contact_import`, `delete_data`, `merge_data`), but nothing used them. A key could add one contact at a time, so no import existed to guard. This piece adds the import and the delete, each one with the gate.

**What it does**
- **`POST /v1/contacts/import`** takes 1 to 10,000 addresses. Up to 1,000 different addresses run at once, in one transaction. More than 1,000 needs a person: the first call saves a `contact_import` request and imports nothing, and after the yes the same call imports, once.
- **`DELETE /v1/contacts/{id}`** saves a `delete_data` request. After the yes, the same call deletes, once. The scope is new: `contacts:delete`.
- **Both follow the pattern of the domain removal (D-099):** the first call asks, a person decides, the same call acts. A key never approves. A key in the mode `blocked` (D-100) cannot ask. The daily limit (D-100) counts both. `tests/approval/contact-changes.test.ts` reads the source and fails if a contact is deleted anywhere else, or without an approval used first.

**The choices**
- **An approval is for a fingerprint of the list.** The list is not saved. The fingerprint is a hash of the sorted addresses, the `subscribe` flag and the note. So the order and the case do not matter, and one address more or less needs a new yes. A person who approved one list cannot be made to import another.
- **The threshold is 1,000 (more than 1,000 asks), the maximum is 10,000.** A bigger list is split into more than one import, and each one over 1,000 asks. The size of a body (`MAX_REQUEST_BYTES`) can limit it more. Both numbers are constants in `packages/core/src/contact-changes.ts`. The threshold is from CLAUDE.md. The maximum of 10,000 is my default: it keeps one transaction short.
- **A person approves the whole list, not each address.** The request says the number of contacts and whether they are all marked as opted in. It has no address in it.
- **`subscribe` follows the same rules as one contact (D-056):** it needs `contacts:subscribe` and a note, and one consent record per newly subscribed contact (source `import`). A suppressed address is skipped and counted, not added. Nothing re-adds a suppressed address (CLAUDE.md, rule 4). Without `subscribe`, a suppressed address is added as `never_subscribed`, as the single route does.
- **Delete keeps the record.** A contact with an email or a stored opt-in is not deleted (`contact_has_history`). Those rows prove what we sent and who agreed (consents are only added, never changed). A person is not asked to approve something that cannot happen: the check runs before the request, and again inside the delete. The approval stays good if the second check fails.
- **A suppression is never removed by a delete.** The address stays blocked.
- **No merge, no edit.** `merge_data` stays unused. A contact has only an address and a status, so there is nothing to edit yet. Both come when contacts get more fields.
- **One log entry per import**, not one per contact, so a 10,000-address import does not write 10,000 rows. It holds the approval ID, never an address.

**Not done.** A re-subscribe of a contact who unsubscribed through an import (the marketing suppression blocks it, so it is skipped). Import from a file or a URL (a list only, in JSON). Progress for a big import: it runs in one call.

**Open questions for Mridu** (the default is built; each is a small change)
1. Should an import of 1,000 or fewer also need approval when it marks the people as opted in? Default: no. The limit in CLAUDE.md is a number of contacts, and a note is required with `subscribe`.
2. Should a contact with history be deletable by a person who is an owner, as a "right to be forgotten" request? Default: no for now. It needs its own decision: what stays (the emails, the proof) and what is erased (the address).
3. Should 10,000 be the maximum for one import? Default: yes.

## D-101: Broadcast drafts: prepare a marketing email, and ask a person to approve the send

**Date:** 2026-12-29
**Status:** Proposed. Fourth of the five separate pull requests that Mridu ordered. It starts from key control (D-100). Please review once.

**Why.** "Agents prepare, people approve" is the main promise of the product. A broadcast is the clearest case: an agent writes it, and a person approves it. Until now there was no broadcast at all. This piece builds the preparing half and the asking half. It does not build the sending half.

**What it does**
- A **draft** is a name, a sender (an existing sender identity), a subject, a plain text body and an optional HTML body. Make, read, list, change and discard.
- **Asking for approval:** `POST /v1/broadcasts/{id}/request-send` saves a request of kind `broadcast_send` through the approval gate (D-098) and stops. A person who is an owner or an admin decides. Nothing in this piece sends mail, queues a job or calls SES. `tests/approval/broadcast-draft.test.ts` reads the source and fails if the draft code touches the queue, SES or the mail builder.
- **An approval is for one revision.** Every real change makes a new `revision`, and the approval names `bct_xxx.r3`. Without this, an agent could get a person to approve one text and then change it. A change that sets the same values keeps the revision.
- **A person is asked only about something real.** The request is refused when the draft was discarded, when the domain of the sender is not verified, and when nobody has a stored opt-in and no suppression. The sentence the person reads says the name, the version and how many people it reaches.

**The choices**
- **No send route yet.** The approval is saved and stays unused. The send needs a marketing queue, a Workflow, the unsubscribe headers and a safe retry (CLAUDE.md, architecture notes). That is a later piece. The route `POST /v1/broadcasts/{id}/send` is not added now, so there is nothing half-built to rename later.
- **The audience is every contact with a stored opt-in** who is not suppressed. There are no lists or segments yet (`lst_` is reserved). When they come, a draft gets an optional audience field, and an old draft keeps meaning "everyone".
- **Discard keeps the row.** Deleting data goes through the approval gate (CLAUDE.md, rule 2). A discard drops a draft that nobody sent, and the row stays, so it is not a delete. It is logged.
- **The words are stored in Postgres,** as plain text columns, so a person can read what they approve. Transactional bodies live in R2 because they are many and never read again. A draft is few and is read often. Limits: name 100, subject 200, text 100,000, HTML 200,000 characters.
- **Subject and name are one plain line.** No line break (it would end the header), no control character, no character that changes the text direction (same list as the from name, D-020).
- **Repeat with `Idempotency-Key`.** The same key gives the first draft. Five calls at once make one draft.
- **Scopes:** `broadcasts:read` and `broadcasts:write`. No scope sends or approves. A key in the mode `blocked` (D-100) cannot ask. The daily limit (D-100) counts drafts, edits, discards and requests.
- **Migration `0024`** adds an enum, the `broadcasts` table and one unique rule on `sender_identities (account_id, id)`, so a broadcast can point at a sender of the same account. It is additive. The SQL was reordered by hand, because the generated file put the foreign key before the rule it needs. The file was new and not committed, so no old migration changed.

**What this does not do yet.** It does not send. It does not apply the first-broadcast review, the card check for the free plan, the marketing ceiling or the marketing warm-up caps (CLAUDE.md, rule 4): they belong to the send. It does not build the email (unsubscribe link, headers). No screen.

**Open questions for Mridu** (the default is built; each is a small change)
1. Should a person see the full words inside the approval card, or only the name and the number of people? Default: the dashboard (not built) reads the draft by ID, so the card can show both.
2. Should an approval run out after some days, so an old yes cannot send a stale text? Default: no, because a new revision already needs a new yes. See the same question in D-098.
3. Should a draft be allowed to say "send at this time"? Default: no. A send is a person's decision at that moment.

## D-100: Key control: make, revoke and pause keys, and limit what a key may do

**Date:** 2026-12-29
**Status:** Proposed. Third of the five separate pull requests that Mridu ordered. It starts from domain setup (D-099). Please review once.

**Why.** CLAUDE.md says agent keys have limits, an approval mode and a kill switch. Until now a key could only be made in the database by a person's code, and nothing could stop one that went wrong. A key needs a way to be made through the API, to be switched off at once, and to be held to a small box.

**What a key has now** (three new fields on every key, shown in `GET /v1/keys` and `GET /v1/keys/{id}`)
- `approvalMode`: `pending_approval` (the default) or `blocked`. A key that asks for something that needs a person (today: removing a sending domain) saves a request for a person. A `blocked` key never asks a person: the action is refused with `409 approval_required` and no request is saved.
- `pausedAt`: the kill switch. A paused key is refused on every route, reads too, with `403 key_paused`.
- `dailyWriteLimit`: the most changes the key may make in one UTC day, 1 to 1,000,000, or none. It counts the key's own changes in the activity log. Past the limit, a change gets `429 key_limit_reached`.

**The routes** (in `docs/API.md`, all additive, one new scope `keys:write`)
- `POST /v1/keys`: makes a key. The secret is in the answer once. A key can make only a **weaker** key than itself: only scopes it has, never `keys:write`, `blocked` if it is blocked, and a limit that is not higher than its own. So a key can never grow its own power by making a new key.
- `DELETE /v1/keys/{id}`: revokes a key. A key may revoke itself.
- `POST /v1/keys/{id}/pause`: the kill switch. A key may pause itself or any other key in the account.
- **No route resumes a key or changes its mode or limit.** Only a person who is an owner or an admin can (two functions in `packages/core` with no route, because sign-in is not built). If a key could resume or loosen, a key that went wrong could free itself. `tests/approval/key-control.test.ts` reads the source and fails if a door calls them.

**The choices**
- **Sending email is never counted and never stopped by the limit** (CLAUDE.md, rule 3). The limit applies to changes: contacts, domains, keys. Reads are not counted either.
- **Revoking and pausing are not counted and not stopped.** A key at its limit can still be switched off.
- **The limit is soft.** Two calls at the same moment can both pass at the edge. It counts from the activity log, so it cannot drift from what really happened. A hard, atomic limit would need a counter that a retry could double. It can be added later if needed.
- **The create route has no `Idempotency-Key`.** The secret is not saved, so a repeat could not give it again. A repeat would make a second key. This is written in the API doc.
- **The migration `0023`** adds an enum, three columns (`paused_at`, `approval_mode` with a default, `daily_write_limit`) and a range check. It is additive.
- **Old tests changed on purpose** (the key read shape gained three fields; `/v1/keys` now allows `POST`, and `DELETE` on a key is a real route). Listed in the PR.

**Open questions for Mridu** (the default is built; each is a small change)
1. Should a person be able to resume a key from an email link the owner gets when a key is paused? Default: no, the dashboard only (not built).
2. Should a key that hits its limit be paused by itself after many refused calls? Default: no.
3. Should the limit also count sends of marketing mail when broadcast drafts exist? Default: it counts only drafts that the key makes, never a send.

## D-099: Domain setup: add a domain, check its DNS records, remove it with approval

**Date:** 2026-12-29
**Status:** Proposed. Second of the five separate pull requests that Mridu ordered. It starts from the approval gate (D-098). Please review once.

**Why.** Only a verified domain can send (CLAUDE.md, rule 4). Until now a domain could only be read (D-061). Nobody could add one, check it or take it away, so every domain had to be made by hand in the database.

**How a domain gets verified.** SES does the proof. We ask SES for a "domain identity" with Easy DKIM. SES answers with three tokens. The owner of the domain adds three DNS records (`CNAME`, one for each token). SES then looks for them by itself. We never read the customer's DNS. We ask SES where it stands and save the answer. A domain is `verified` only when SES says the DKIM check passed **and** SES lets the domain send.

**The routes** (all in `docs/API.md`, all additive)
- `POST /v1/domains` with `{ "name": "mail.example.com" }`: adds the domain as `pending` and answers with the three DNS records. `201` for a new domain and `200` when the account already had it. It sends nothing, so it needs no approval. New scope `domains:write`.
- `POST /v1/domains/{id}/verify`: asks SES and saves the answer. `pending` stays `pending` while SES still waits. A verified domain that SES stops accepting goes back to `pending`, so it stops sending at once.
- `GET /v1/domains/{id}/dns-records`: the same records again, for an owner who comes back later. Scope `domains:read`.
- `DELETE /v1/domains/{id}`: **changing a sending domain goes through the approval gate.** The first call saves a request of kind `domain_change` and answers `202` with the approval ID. Nothing is removed. After an owner or an admin approved it, the same call removes the domain: status `removed`, and the identity is deleted in SES. The approval works once. A key cannot approve.

**The choices**
- **A removed domain stays as a row** with the status `removed`. Old emails, events and the activity log point at it. A removed domain never sends: both the door and the queue job refuse anything that is not `verified`. A test proves it for an email that was queued before the removal. A removed domain is not found by verify or by a second add of the same name in another account. The same account can add it again. It becomes `pending` with a new set of tokens and needs a new check.
- **A domain belongs to one account at a time.** SES holds one identity for each domain name, so a second account that adds the same name gets `409 domain_taken`. After the first account removed it, the name is free. A lock for the name makes sure that two accounts that add it at the same moment cannot both win.
- **Free mailboxes are refused** with `400 invalid_domain`, from the same list as senders (D-027). So is a name that is not a domain.
- **If SES is down, nothing is saved** (`503 domain_service_unavailable`). If SES cannot delete the identity during a removal, the whole removal is rolled back, the approval stays unused and the same call can be repeated. Deleting an identity that SES no longer knows counts as done.
- **SES settings.** The API Worker needs the same five SES settings as the queue Worker. They are read only when a domain route runs, so a missing one breaks the domain routes and nothing else (`503`). The AWS key needs the permissions `ses:CreateEmailIdentity`, `ses:GetEmailIdentity` and `ses:DeleteEmailIdentity`.
- **Every step is in the activity log:** `domain.added`, `domain.verified`, `domain.failed`, `domain.pending`, `domain.removed`, plus the approval steps. Reading is not logged (D-054).
- **No change to an existing route.** `GET /v1/domains` and `GET /v1/domains/{id}` keep their shape. The status list gets one new word, `removed`. `/v1/domains` now allows `GET` and `POST`, so `Allow` says `GET, POST`, and the tests that used `POST` as an example of a method that is not allowed now use `PUT`.
- The migration `0022` adds a value to the status type and two nullable columns (`dkim_tokens`, `checked_at`). It is additive.

**What this does not do yet.** No button or screen (the dashboard is not built). No automatic re-check: an owner or an agent calls `verify`. A job that checks pending domains by itself and tells the owner when one passes or fails is a later piece. Sender identities do not check the domain status when they are made, as before (D-020).

Open questions for Mridu:
1. **Should the platform re-check pending domains by itself?** Today only a call to `verify` asks SES. I recommend a job every 15 minutes for domains that are `pending` and younger than 3 days, and an email to the owner when one passes or fails.
2. **Should the API Worker use its own AWS key?** Today it uses the same SES settings as the queue Worker. A separate key that can only manage domain identities, and cannot send, is safer. I recommend a separate key before launch.
3. **Should a domain that fails the check for 3 days be removed by itself?** Today a `failed` domain stays until the owner removes it. It sends nothing, so the only cost is a leftover identity in SES.

## D-098: The approval gate: a request, a person decides, the action runs once

**Date:** 2026-12-29
**Status:** Proposed. Mridu asked for five separate pull requests, in this order: the approval gate, domain setup, key control, broadcast drafts, contact changes. This is the first. Please review once.

**Why.** `CLAUDE.md`, rule 2, says that a broadcast send, the release of a held send, a contact import over 1,000, a delete or a merge, and a change of a sending domain all go through one approval gate in `packages/core`. D-016 and D-052 name the gate, and several earlier decisions say "the gate is not built". The next four pull requests need it, so it comes first.

**What it is.** Three functions in `packages/core/src/approvals.ts`, and one table, `approval_requests`:
1. `openApproval`: whoever prepares an action asks. It saves a `pending` request and a log entry. It runs nothing. Asking twice for the same action gives the same request, even when five asks come at once.
2. `decideApprovalAs`: approves or rejects. **Only a person who is an owner or an admin can.** A key is refused with `missing_role`, whatever its scopes. A developer and a marketer are refused too. The check is in core, so the API, the dashboard and the MCP server cannot skip it. Safe to send twice, safe to send five times at once.
3. `useApproval`: the action calls this before it runs, inside the same database transaction. It finds an approved request for exactly this account, kind and subject that nobody used, and marks it used in one statement. If the action then fails, the use is rolled back and the approval stays good. A second try, a pending or rejected request, another subject or another account gets `approval_required`.

**What a customer can see.** Two read routes, `GET /v1/approvals` and `GET /v1/approvals/{id}`, with a new key scope `approvals:read`. They show the request, who asked, who decided, and when the action ran. **There is no route to make, approve or reject a request.** Sign-in is not built, so no person can call the decision function yet. That is on purpose, the same as lifting a pause (D-052).

**The choices**
- **Six kinds:** `broadcast_send`, `release_hold`, `contact_import`, `delete_data`, `merge_data`, `domain_change`. These are the ones that `CLAUDE.md` names. A new kind is added later, never renamed or removed.
- **A subject is an ID.** A request names its subject by kind and ID, and holds one plain sentence for the person. The checks refuse an address, a space, a new line or more than 300 characters. A request never holds a body or an address (CLAUDE.md, rule 6).
- **One open request per action.** The database allows one request that is `pending`, or `approved` and not yet used, for the same account, kind and subject. After the approval is used, or after a rejection, a new request can be made.
- **A rejected request stays rejected.** It cannot be turned into an approval. A person who changed their mind asks again.
- **Every step is in the activity log:** `approval.requested.<kind>`, `approval.approved.<kind>`, `approval.rejected.<kind>`, `approval.used.<kind>`. Each names the actor and the request ID.
- **Another account's request is `404`.** It gets the same answer as one that does not exist, as for every other resource.
- **Tests.** `pnpm test:approval` is new. It runs `tests/approval`: a source check (nothing outside `packages/core/src/approvals.ts` changes a request, no app calls the decision function, no route can approve) and a story for each kind (the agent asks, nothing runs, its own key cannot approve, a person approves, the action runs once).
- The migration `0021` only adds two types, one table and two indexes.

**What this does not do yet.** No feature calls `useApproval` yet. The next four pull requests do, one each: domain change, key control, broadcast send and contact import. No MCP tool exists (CLAUDE.md, rule 2: none of the 8 tools sends a broadcast).

Open questions for Mridu:
1. **Should an approval run out?** Today an approved request stays good until it is used. An agent could wait a month and then run it. I recommend a limit of 7 days, added with the first feature that uses the gate.
2. **May the person who asked also approve?** Today yes: an owner or an admin who prepares an action can approve it. A rule of two different people would be safer for big accounts, but a one-person account could then never approve.
3. **May a marketer approve a broadcast?** Today only an owner or an admin decides, for every kind. D-016 may want a marketer to approve marketing sends only.

## D-097: The pauses lifted in a time window, `liftedSince` and `liftedUntil` on the pause history

**Date:** 2026-12-29
**Status:** Proposed. This is the fifth piece of the eighth round. Mridu then asked for bigger pull requests and no more small ones, so it ships inside the approval gate PR (D-098). Please review once.

**What it does.** `GET /v1/streams/pauses` (D-069, D-084) could be cut by the time a pause began (`since`, `until`). A customer could not ask "which pauses did someone lift last week?". This adds two optional query fields, `liftedSince` and `liftedUntil`, with the same time shape as the other times. The contract is in `docs/API.md`. The change is in `listPausesAs` in `packages/core`.

**The choices**
- **The lift time, not the start time.** The two new fields look at `liftedAt`. `since` and `until` still look at when the pause began, so both windows can be used together.
- **A pause that is still on never matches.** It has no lift time. When either new field is sent, such a pause is left out. With `status=active` the answer is empty.
- **Same rules as the other windows.** The first time is in, the last is not. A first time after the last gives an empty page. A time with a zone, a day that does not exist or a field that comes twice is refused with `400 invalid_request` and the field name.
- **No new index.** The pause history is short and already limited to one account.
- The fields are optional. A call without them gives the same answer as before (CLAUDE.md, rule 8). No new error code, no new scope, no migration. Reading is not written to the activity log (D-054).

Open questions for Mridu:
1. **Should `status=active` with a lift time give an error, not an empty page?** An empty page is true, but it may hide a mistake in the call.
2. **Should the answer show who lifted a pause?** The activity log has the person. The pause row does not.
3. **Should the list be able to sort by the lift time?** Today it is always newest pause first.

## D-096: The emails that failed with one code, `failureCode` on the email list

**Date:** 2026-12-29
**Status:** Proposed. Mridu answered "yessir" to building the next five. This is the fourth of five stacked pieces (eighth round). Please review once.

**What it does.** `GET /v1/emails` (D-058) lists emails, and each one shows a `failureCode` when it failed, such as `recipient_suppressed` or `ses_rejected`. A customer could filter by `status=failed`, but could not ask "show me only the emails that SES rejected". This adds one optional query field, `failureCode`. The contract is in `docs/API.md`. The change is in `listMessagesAs` in `packages/core`.

**The choices**
- **The whole code, exactly.** It is not a part of a code and not a prefix. Capitals do not match.
- **The shape of a code, not a fixed list.** A code is lower case letters, digits and underscores, starts with a letter, and is 1 to 64 characters long. We do not list the codes in the door, because a new code can be added in the pipeline without changing the API (CLAUDE.md, rule 8: add, never remove). A code with another shape, an empty value or a field that comes twice is refused with `400 invalid_request` and the field `failureCode`. A code that is well formed but that no email has gives an empty page.
- **It works with every other filter.** With `status`, `stream`, `contactId`, `domainId`, the time range and `cursor`, all of them must match.
- **No new index.** The list is already limited to one account and ordered by time.
- The field is optional. A call without it gives the same answer as before, so the route stays as it was. No new error code, no new scope, no migration. Reading is not written to the activity log, as for D-054.
- This only reads. Nothing here holds or releases a send, so no transactional send is held back (CLAUDE.md, rule 3).

Open questions for Mridu:
1. **Should the door check the code against a list?** Today any well formed code is accepted, and a code that does not exist gives an empty page. A list would give a clear error for a typo, but each new code would need a change to the API.
2. **Should the filter also work on the event list?** An email that failed shows its code on the email, but an event does not carry one. This needs your view on what an event should show.
3. **Should a reader be able to ask for emails with any failure, or none?** `status=failed` already covers most of it. A "has a code" or "has no code" option would be new.

## D-095: The entries of one actor, `actorId` on the activity log

**Date:** 2026-12-29
**Status:** Proposed. Mridu answered "yessir" to building the next five. This is the third of five stacked pieces (eighth round). Please review once.

**What it does.** `GET /v1/activity` (D-066, D-076) reads the activity log. It could be cut by kind of actor (`actorType`), but not by one actor. A customer could not ask "what did this key do?" or "what did this person change?". This adds one optional query field, `actorId`, the ID of the person, agent or key that is shown in each entry. The contract is in `docs/API.md`. The change is in `readActivityAs` in `packages/core`.

**The choices**
- **The whole ID, exactly.** It is not a part of an ID and it is not a prefix. The same rule as `action`, `targetType` and `targetId`.
- **The same safe shape as the other text filters.** Letters, digits, dots, dashes and underscores, 1 to 100 characters. An empty value, a space, a slash or a field that comes twice is refused with `400 invalid_request` and the field `actorId`. This keeps odd text out of the query.
- **An ID, not an address.** The log holds IDs, never an email address (CLAUDE.md, rule 6), so this filter cannot be used to look a person up by address either (D-071).
- **It works with every other filter.** With `actorType`, `action`, `targetType`, `targetId`, the time range and `cursor`, all of them must match.
- **No new index.** The log is already limited to one account and ordered by time. A very large log would need an index on the actor. That is a question below, and not a change here.
- The field is optional. A call without it gives the same answer as before, so the route stays as it was (CLAUDE.md, rule 8). No new error code, no new scope, no migration. Reading is not written to the activity log, as for D-054.

Open questions for Mridu:
1. **Should an index on the actor be added when the log grows?** The log is the table that grows fastest. A filter on one actor will be slow on a very large log without it. The index is a migration, and I would add it when you ask, or when the log gets large.
2. **Should an actor ID of another account give an error?** Today it gives an empty page, the same as an ID that does not exist. This is the same rule as for the other filters, so a key cannot learn if an ID exists elsewhere.
3. **Should a reader see what an actor is called?** The log shows IDs only. A name would need a join to keys and people, and so a new decision about what a key name may show.

## D-094: The consent records from one source, `source` on the consent list

**Date:** 2026-12-29
**Status:** Proposed. Mridu answered "yessir" to building the next five. This is the second of five stacked pieces (eighth round). Please review once.

**What it does.** `GET /v1/contacts/{id}/consents` (D-068, D-089) lists the consent records of one contact, and each record shows how we learned of the consent: `api`, `form`, `import` or `dashboard`. A customer could not ask "which of these people were added by an import?", which matters when someone asks for proof of consent. This adds one optional query field, `source`, with one of the four names the answer already shows. The contract is in `docs/API.md`. The change is in `listConsentsAs` in `packages/core`.

**The choices**
- **The four names that the answer already shows, and nothing else.** Any other value, a name in capitals, an empty value, a list in one value or a field that comes twice is refused with `400 invalid_request` and the field `source`.
- **It works with the time range and `cursor`.** All of them must match.
- **The contact check comes first.** A contact of another account still gets `404 contact_not_found`, with or without a source.
- **No new index.** One contact has few records, and the list already has an index on account and contact (D-068).
- The field is optional. A call without it gives the same answer as before, so the route stays as it was (CLAUDE.md, rule 8). No new error code, no new scope, no migration. Reading is not written to the activity log, as for D-054.
- **One break test cannot be caught, and that is fine.** Removing the account check from the record query changes no answer, for the same reason as in D-089: the contact is looked up in the caller's account first, and the database ties each record to a contact of the same account. It stays as a second lock.

Open questions for Mridu:
1. **Should the list say which source counts as the proof now?** A person may agree through a form, leave, and agree again by import. Today the reader works that out from the order and the source.
2. **Should a record show who made it?** An import or a dashboard click has an actor in the activity log. Linking a record to that entry would help an audit, but it adds a field to every answer.
3. **Should the four names come from one shared list?** The same names are in the database, the door and the tests. One list would stop them from drifting apart.

## D-093: The pauses with one reason, `reason` on the pause history

**Date:** 2026-12-29
**Status:** Proposed. Mridu answered "yessir" to building the next five. This is the first of five stacked pieces (eighth round). Please review once.

**What it does.** `GET /v1/streams/pauses` (D-069) lists the pauses of the streams, with the reason of each. A customer could not ask "show me every pause that SES caused" or "how often did the bounce rate stop my marketing?". This adds one optional query field, `reason`, with one of the three reasons the answer already shows: `bounce_rate`, `complaint_rate` or `ses_block`. The contract is in `docs/API.md`. The change is in `listPausesAs` in `packages/core`.

**The choices**
- **The three names that the answer already shows, and nothing else.** Any other value, a name in capitals, an empty value, a list in one value or a field that comes twice is refused with `400 invalid_request` and the field `reason`.
- **It works with `stream`, `status`, the time range and `cursor`.** All of them must match.
- **No new index.** The pause history is short, and the list is already limited to one account and ordered by time.
- The field is optional. A call without it gives the same answer as before, so the route stays as it was (CLAUDE.md, rule 8). No new error code, no new scope, no migration. Reading is not written to the activity log, as for D-054.
- Pauses stay as they are. This only reads them. Nothing here pauses or lifts a stream, and no transactional send is held back (CLAUDE.md, rule 3).

Open questions for Mridu:
1. **Should a new reason be added to the filter when a new reason is added to a pause?** Today the three names are fixed in the door. A new reason in the pause code would need the door to change too. A shared list would stop that, but it is a bigger change.
2. **Should the answer say how many pauses match?** A count would help a dashboard, but a count over a long history is slower, so it needs your view.
3. **Should a reader be able to filter by when the pause was lifted?** That is the next piece (a time range on the lift time).

## D-092: The events of one stream, `stream` on the event search

**Date:** 2026-12-29
**Status:** Proposed. Mridu said "Pick next five". This is the fifth of five stacked pieces (seventh round). Please review once.

**What it does.** `GET /v1/events` (D-060) searches the SES events of the account. The email list and the stats already take `stream` (D-090), but the event search did not. A customer could not ask "which complaints came from my marketing mail?". This adds one optional query field, `stream`, with the value `transactional` or `marketing`. The events are then those of emails in that stream. It works with every other filter. The contract is in `docs/API.md`. The change is in `searchEventsAs` in `packages/core`.

**The choices**
- **Two values only, and nothing else.** Any other value, a name in capitals, an empty value, a list in one value or a field that comes twice is refused with `400 invalid_request` and the field `stream`. The same names as the email list, the stats and the pause list.
- **An event has no stream of its own.** It counts if its email is in that stream. The emails are looked up in the caller's account only, as for `contactId` and `domainId`.
- **It works with the other filters.** With `type`, `messageId`, `contactId`, `domainId`, `since`, `until` and `cursor`, all of them must match. A `messageId` of an email in the other stream gives an empty page.
- **No new index and no migration.** The event search is already limited to one account and ordered by time. The stream is a cheap check on the emails of the account.
- The field is optional. A call without it gives the same answer as before, so the route stays as it was (CLAUDE.md, rule 8). No new error code, no new scope. Reading is not written to the activity log, as for D-054.
- **One break test cannot be caught, and that is fine.** Removing the account check from the email sub-query changes no answer, because the event query is already limited to the account, and an event and its email are always in one account. It stays as a second lock, as in D-086.

Open questions for Mridu:
1. **Should `status` or `type` groups be added, such as "bounces" (hard and soft together)?** A reader of the marketing complaints often wants all bad news in one call. It would be a new field, so it needs your view.
2. **Should the event show its stream?** Today an event shows its email ID, and the reader looks up the email. Showing the stream would save a call, but it adds a field to every answer, so it should wait for a decision on the event shape.
3. **Should the list routes share one filter module?** The same filters now appear in four routes. Sharing the code would be cleaner, but it is a bigger change in many files, so I did not do it here.

## D-091: The numbers of one contact, `contactId` on the stats

**Date:** 2026-12-29
**Status:** Proposed. Mridu said "Pick next five". This is the fourth of five stacked pieces (seventh round). Please review once.

**What it does.** `GET /v1/stats` (D-062, D-087, D-090) counts the emails and the events of the account, of one domain, or of one stream. A customer could not ask "what did we send to this person, and how did it go?". This adds one optional query field, `contactId`. The emails and the events are then those of that contact only. It works with `domainId` and `stream`. The contract is in `docs/API.md`. The change is in `getStatsAs` in `packages/core`.

**The choices**
- **A contact ID, not an address.** The field must have the shape of a contact ID (`ctc_` and 24 letters or digits). An email address is refused with `400 invalid_request` and the field `contactId`. An address in a URL reaches the logs of every proxy on the way, so there is no read by address (D-071). The same rule as for the email list (D-078) and the event search (D-079).
- **The emails** are counted by the time they were made, as before, and must be sent to that contact. **The events** are counted by when they happened, as before, and their email must be sent to that contact. The emails are looked up in the caller's account only.
- **With `domainId` and `stream` all of them must match.**
- **A contact of another account gives zeros, the same as one that does not exist.** A key cannot learn if a contact ID exists in another account.
- **No new index and no migration.** The index from D-078 finds the emails of the contact.
- The field is optional. A call without it gives the same answer as before, so the route stays as it was (CLAUDE.md, rule 8). No new error code, no new scope. Reading is not written to the activity log, as for D-054.
- **One break test cannot be caught, and that is fine.** Removing the account check from the event sub-query changes no answer, because the event query is already limited to the account. It stays as a second lock, as in D-087 and D-090.

Open questions for Mridu:
1. **Should a count of the contacts also be given?** The stats count emails and events. A reader may also want "how many different people got mail". That is close to the idea of active contacts in `docs/BILLING.md`, so it needs your view first.
2. **Should the answer give the contact's last email too?** It would help support staff, but it mixes a count and a record, so it should be a new route.
3. **Should we allow a longer time than 92 days for one contact?** The limit is there so one call does not count a year of mail. For one contact the cost is small, but a rule that depends on the filter is harder to explain.

## D-090: The numbers of one stream, `stream` on the stats

**Date:** 2026-12-29
**Status:** Proposed. Mridu said "Pick next five". This is the third of five stacked pieces (seventh round). Please review once.

**What it does.** `GET /v1/stats` (D-062, D-087) counts the emails and the events of the account, and of one domain if `domainId` is sent. A customer could not ask "how did my marketing mail do, apart from my receipts and password resets?". This adds one optional query field, `stream`, with the value `transactional` or `marketing`. The emails and the events are then those of that stream only. It works with `domainId`. The contract is in `docs/API.md`. The change is in `getStatsAs` in `packages/core`.

**The choices**
- **Two values only, and nothing else.** Any other value, a name in capitals, an empty value, a list in one value or a field that comes twice is refused with `400 invalid_request` and the field `stream`. The email list and the pause list already use the same two names.
- **The emails** are counted by the time they were made, as before, and must be in that stream. **The events** are counted by when they happened, as before, and their email must be in that stream. The emails are looked up in the caller's account only.
- **With `domainId` both must match.** The email must be sent from that domain and be in that stream.
- **No new index and no migration.** The stats are already limited to one account and at most 92 days, and the stream is a cheap check on those rows. The index from D-085 still helps when a domain is sent.
- **Stats are a view, so nothing here holds back mail.** A marketing count never changes how a transactional email is sent (CLAUDE.md, rule 3).
- The field is optional. A call without it gives the same answer as before, so the route stays as it was (CLAUDE.md, rule 8). No new error code, no new scope. Reading is not written to the activity log, as for D-054.
- **One break test cannot be caught, and that is fine.** Removing the account check from the event sub-query changes no answer, because the event query is already limited to the account. It stays as a second lock, as in D-087.

Open questions for Mridu:
1. **Should `contactId` work on the stats too?** It would answer "what did we send to this person, and how did it go?". That is the next piece, so please say if you do not want it.
2. **Should the answer give one count for each stream in one call?** Today a reader makes one call for each stream. One call would be easier for a dashboard, but it changes the shape of the answer, so it should be a new route or a new field.
3. **Should marketing numbers show only for accounts that may send marketing?** Today a transactional-only account sees zeros for marketing. That seems right, but you may prefer a clear message.

## D-089: A time range on the consent list, `since` and `until`

**Date:** 2026-12-29
**Status:** Proposed. Mridu said "Pick next five". This is the second of five stacked pieces (seventh round). Please review once.

**What it does.** `GET /v1/contacts/{id}/consents` (D-068) lists the consent records of one contact, newest first. This adds two optional query fields, `since` and `until`, the same as the other lists. After this, every list route takes a time range. The contract is in `docs/API.md`. The change is in `listConsentsAs` in `packages/core`.

**The choices**
- **The same rules as the other lists.** A time is UTC, to the second, with up to three digits after it. `since` is in the window and `until` is not. A day that does not exist is refused. A time that comes twice is refused.
- **The window is on `createdAt`, the time the record was made.** That is also the order of the list, so a cursor works inside a window. A record is never changed, so this is also the time the person agreed.
- **`since` after `until` gives an empty page, not an error.** The same as the other lists.
- **The contact check comes first.** A contact of another account still gets `404 contact_not_found`, with or without a time. A time never shows whether a contact exists in another account.
- **No new index.** The list already has an index on account and contact (D-068), and one contact has few records.
- The fields are optional. A call without them gives the same answer as before, so the route stays as it was (CLAUDE.md, rule 8). No new error code, no new scope, no migration.
- Reading is not written to the activity log, as for D-054.
- **One break test cannot be caught, and that is fine.** Removing the account check from the record query changes no answer. The contact is looked up in the caller's account first, and the database links each record to a contact of the same account. So the check stays as a second lock.

Open questions for Mridu:
1. **Is a time range useful on a list that is almost always short?** One contact has a few records. The range is there so all lists work the same way.
2. **Should a list of all consent records of the account exist?** Today a reader needs a contact ID. A list of all records, with a time range, would help an audit. It would show every contact, so it needs your view on who may read it.
3. **Should the list tell if a record is the one that counts now?** A person may agree, leave and agree again. Today the reader works that out from the order.

## D-088: A time range on the domain list, `since` and `until`

**Date:** 2026-12-29
**Status:** Proposed. Mridu said "Pick next five". This is the first of five stacked pieces (seventh round). Please review once.

**What it does.** `GET /v1/domains` (D-061) lists the sending domains, newest first. This adds two optional query fields, `since` and `until`, the same as the other lists. After this, every list route takes a time range, except the consent list. The contract is in `docs/API.md`. The change is in `listDomainsAs` in `packages/core`.

**The choices**
- **The same rules as the other lists.** A time is UTC, to the second, with up to three digits after it. `since` is in the window and `until` is not. A day that does not exist is refused. A time that comes twice is refused.
- **The window is on `createdAt`, the time the domain was added.** That is also the order of the list, so a cursor works inside a window.
- **`since` after `until` gives an empty page, not an error.** The same as the other lists.
- **It works with `status` and `cursor`.**
- **No new index.** A customer has only a few domains, so the window is cheap.
- The fields are optional. A call without them gives the same answer as before, so the route stays as it was (CLAUDE.md, rule 8). No new error code, no new scope, no migration.
- Reading is not written to the activity log, as for D-054.

Open questions for Mridu:
1. **Is a time range useful on a list that is almost always short?** A customer has a few domains. The range is there so all lists work the same way. If you prefer fewer fields, we can stop adding it to short lists.
2. **Should the list also say when a domain was verified?** Today it shows only when it was added. A "verified at" time needs a new column, so it needs your view first.
3. **Should we refuse a window that is too wide?** The same as D-076 question 1.

## D-087: The numbers of one domain, `domainId` on the stats

**Date:** 2026-12-29
**Status:** Proposed. Mridu said "Pick next five". This is the fifth of five stacked pieces (sixth round). Please review once.

**What it does.** `GET /v1/stats` (D-062) counts the emails and the events of the whole account. A customer with more than one sending domain could not ask "which domain has the bounces?". This adds one optional query field, `domainId`. The emails and the events are then those of that domain only. The contract is in `docs/API.md`. The change is in `getStatsAs` in `packages/core`. It answers the open questions in D-079 (question 1), D-085 (question 2) and D-086 (question 1), for domains.

**The choices**
- **A domain, not a contact.** One piece, one idea. A count per domain shows a bounce problem. A count per contact is not needed by anyone yet. It stays a question below.
- **The same rules as D-085 and D-086.** The field must have the shape of a domain ID. A domain name, an ID of another kind, an empty value or a field that comes twice is refused with `400 invalid_request` and the field `domainId`. The time rules do not change: both times are needed and the time is at most 92 days.
- **The emails** are counted by the time they were made, as before, and must be sent from that domain. **The events** are counted by when they happened, as before, and their email must be sent from that domain. The emails are looked up in the caller's account only.
- **A domain of another account gives zeros, the same as one that does not exist.** A key cannot learn if a domain ID exists in another account.
- **No new index and no migration.** The index from D-085 finds the emails of the domain.
- The field is optional. A call without it gives the same answer as before, so the route stays as it was (CLAUDE.md, rule 8). No new error code, no new scope. Reading is not written to the activity log, as for D-054.

Open questions for Mridu:
1. **Should `contactId` work on the stats too?** It would answer "what did we send to this person, and how did it go?". Nobody has asked for it yet.
2. **Should the answer give one count for each domain in one call?** Today a reader makes one call for each domain. One call would be easier for a dashboard, but it changes the shape of the answer, so it should be a new route or a new field.
3. **Should we allow a longer time than 92 days for one domain?** The limit is there so one call does not count a year of mail. With a domain filter the cost is smaller, but a large domain can still be large.

## D-086: The events of one domain, `domainId` on the event search

**Date:** 2026-12-29
**Status:** Proposed. Mridu said "Pick next five". This is the fourth of five stacked pieces (sixth round). Please review once.

**What it does.** `GET /v1/events` (D-060) searches the events of the whole account. A reader who sees bounces could not ask "which domain do they come from?". This adds one optional query field, `domainId`, the same as `contactId` (D-079). The search then gives only the events of the emails sent from that domain, newest first. The contract is in `docs/API.md`. The change is in `searchEventsAs` in `packages/core`.

**The choices**
- **The same rules as D-079 and D-085.** The field must have the shape of a domain ID. A domain name, an ID of another kind, an empty value or a field that comes twice is refused with `400 invalid_request` and the field `domainId`.
- **An event has no domain of its own.** It belongs to an email, and the email was sent from a domain. So the search asks "is the email of this event one of the emails sent from this domain, in this account?". The emails are looked up in the caller's account only, so a domain of another account finds no email and gives an empty page, the same as a domain that does not exist.
- **It works with every other filter,** `contactId` and `messageId` included. If the filters do not fit together, the page is empty.
- **No new index and no migration.** The index from D-085 (`messages` by account and domain) finds the emails of the domain fast.
- The field is optional. A call without it gives the same answer as before, so the route stays as it was (CLAUDE.md, rule 8). No new error code, no new scope.
- Reading is not written to the activity log, as for D-054.

Open questions for Mridu:
1. **Should `GET /v1/stats` take `domainId` and `contactId`?** It is the same question as D-079 question 1 and D-085 question 2. A count per domain would show which domain has a bounce problem.
2. **Is a slow search a problem for a very large domain?** A domain with millions of emails makes the search look at many email IDs. Today no domain is that large. We can see it in the beta.
3. **Should an event show the domain ID?** The same as D-079 question 3.

## D-085: The emails of one domain, `domainId` on the email list

**Date:** 2026-12-29
**Status:** Proposed. Mridu said "Pick next five". This is the third of five stacked pieces (sixth round). Please review once.

**What it does.** `GET /v1/emails` (D-058) lists the emails of the whole account. A customer with more than one sending domain could not ask "what did we send from this domain?". This adds one optional query field, `domainId`. The list then shows only the emails sent from that domain, newest first. The contract is in `docs/API.md`. The change is in `listMessagesAs` in `packages/core`.

**The choices**
- **A domain ID, not a name.** The same rule as `contactId` (D-078). The ID is opaque, has one fixed shape, and a reader gets it from `GET /v1/domains`. Anything else is refused with `400 invalid_request` and the field `domainId`.
- **A domain of another account gives an empty page, the same as one that does not exist.** The query always checks the account first, so a key cannot learn if a domain ID exists in another account. A list answers with an empty page; one item answers `404`.
- **It works with every other filter and with `cursor`,** `contactId` included.
- **One new index,** `messages_account_id_domain_id_created_at_idx` on `(account_id, domain_id, created_at, id)`, for the same reason as D-078: without it, a domain with few emails in a large account would make Postgres read the whole account. The migration (`0020`) is one `CREATE INDEX` and nothing else, so it is additive. A test checks that the index exists.
- The field is optional. A call without it gives the same answer as before, so the route stays as it was (CLAUDE.md, rule 8). No new error code, no new scope.
- Reading is not written to the activity log, as for D-054.

Open questions for Mridu:
1. **Should the same filter go on the event search?** `GET /v1/events` took `contactId` in D-079. A `domainId` would help a reader who sees bounces and wants to know which domain they come from.
2. **Should `GET /v1/stats` take `domainId`?** A count per domain would show which domain has a bounce problem. It is the same question as D-079 question 1, for domains.
3. **Should we build the index with `CONCURRENTLY` later?** The same as D-078 question 1.

## D-084: A time range on the pause history, `since` and `until`

**Date:** 2026-12-29
**Status:** Proposed. Mridu said "Pick next five". This is the second of five stacked pieces (sixth round). Please review once.

**What it does.** `GET /v1/streams/pauses` (D-069) lists the pauses of the streams, newest first. This adds two optional query fields, `since` and `until`, the same as the other lists. A reader can ask "which pauses began last week?", for example to see what a bad send caused. With this, every list in the API takes a time range. The contract is in `docs/API.md`. The change is in `listPausesAs` in `packages/core`.

**The choices**
- **The same rules as the other lists.** A time is UTC, to the second, with up to three digits after it. `since` is in the window and `until` is not. A day that does not exist is refused. A time that comes twice is refused.
- **The window is on `pausedAt`, the time the pause began.** That is also the order of the list, so a cursor works inside a window. It is not the time the pause was lifted. A pause that began before the window and was lifted inside it is not in the window.
- **`since` after `until` gives an empty page, not an error.** The same as the other lists.
- **It works with `stream`, `status` and `cursor`.**
- **No new index.** The list already has an index on account and `createdAt` (D-069).
- The fields are optional. A call without them gives the same answer as before, so the route stays as it was (CLAUDE.md, rule 8). No new error code, no new scope, no migration.
- Reading is not written to the activity log, as for D-054.

Open questions for Mridu:
1. **Should the window also work on the time a pause was lifted?** A reader may want "pauses that were lifted yesterday". It needs a second pair of fields, such as `liftedSince` and `liftedUntil`.
2. **Should we refuse a window that is too wide?** The same as D-076 question 1.
3. **Should the list that shows a pause also show who lifted it?** Today it shows when. The name would come from the activity log, so it needs your view on what a key may see.

## D-083: A time range on the sender list, `since` and `until`

**Date:** 2026-12-29
**Status:** Proposed. Mridu said "Pick next five". This is the first of five stacked pieces (sixth round). Please review once.

**What it does.** `GET /v1/senders` (D-065) lists the sender identities, newest first. This adds two optional query fields, `since` and `until`, the same as the other lists. The contract is in `docs/API.md`. The change is in `listSendersAs` in `packages/core`.

**The choices**
- **The same rules as the other lists.** A time is UTC, to the second, with up to three digits after it. `since` is in the window and `until` is not. A day that does not exist is refused. A time that comes twice is refused.
- **The window is on `createdAt`, the time the sender was made.** That is also the order of the list, so a cursor works inside a window.
- **`since` after `until` gives an empty page, not an error.** The same as the other lists.
- **It works with `domainId` and `cursor`.**
- **No new index.** The list already has an index on account and `createdAt` (D-065). The list is short in practice, so the window is cheap.
- The fields are optional. A call without them gives the same answer as before, so the route stays as it was (CLAUDE.md, rule 8). No new error code, no new scope, no migration.
- Reading is not written to the activity log, as for D-054.

Open questions for Mridu:
1. **Is a time range useful on a list that is usually short?** A customer has a few senders. The range is there so all lists work the same way. If you prefer fewer fields, we can stop here and leave the pause history without it.
2. **Should we refuse a window that is too wide?** The same as D-076 question 1.
3. **Should the list also show how many emails each sender sent?** It would need a count over the emails of each sender, so it needs your view on the cost.

## D-082: A time range on the API key list, `since` and `until`

**Date:** 2026-12-29
**Status:** Proposed. Mridu said "Pick next five". This is the fifth and last of five stacked pieces (fifth round). Please review once.

**What it does.** `GET /v1/keys` (D-067) lists the keys of the account, newest first. This adds two optional query fields, `since` and `until`, the same as the other lists. A reader can ask "which keys were made last week?", for example to check a key that nobody remembers. The contract is in `docs/API.md`. The change is in `listKeysAs` in `packages/core`.

**The choices**
- **The same rules as the other lists.** A time is UTC, to the second, with up to three digits after it. `since` is in the window and `until` is not. A day that does not exist is refused. A time that comes twice is refused.
- **The window is on `createdAt`, the time the key was made.** That is also the order of the list, so a cursor works inside a window. It is not the time the key was revoked. A reader who wants the revoked keys uses `status=revoked`.
- **`since` after `until` gives an empty page, not an error.** The same as the other lists.
- **It works with `status` and `cursor`.**
- **No new index.** The list already has an index on account and `createdAt` (D-067), and a window uses the same index.
- **Nothing new is shown.** A key still shows only its ID, name, last four characters, scopes and times. The hash and the secret are never read, and a test checks that the hash is not in a windowed answer.
- The fields are optional. A call without them gives the same answer as before, so the route stays as it was (CLAUDE.md, rule 8). No new error code, no new scope, no migration.
- Reading is not written to the activity log, as for D-054.

Open questions for Mridu:
1. **Should a key show the last time it was used?** It would help to find keys that nobody uses. It needs a new column that changes on every call, so it is a bigger change, and it needs your view on the cost.
2. **Should we refuse a window that is too wide?** The same as D-076 question 1.
3. **Should the sender and pause lists get the same time range?** They are the last two lists without one. After that, all lists would work the same way.

## D-081: A time range on the suppression list, `since` and `until`

**Date:** 2026-12-29
**Status:** Proposed. Mridu said "Pick next five". This is the fourth of five stacked pieces (fifth round). Please review once.

**What it does.** `GET /v1/suppressions` (D-063) lists the blocked addresses, newest first. This adds two optional query fields, `since` and `until`, the same as the lists of emails, events, contacts and the activity log. A reader can ask "which addresses were blocked last week?", for example to see what a bad send did. The contract is in `docs/API.md`. The change is in `listSuppressionsAs` in `packages/core`.

**The choices**
- **The same rules as the other lists.** A time is UTC, to the second, with up to three digits after it. `since` is in the window and `until` is not. A day that does not exist is refused. A time that comes twice is refused.
- **The window is on `createdAt`, the time the entry was made.** That is also the order of the list, so a cursor works inside a window. An entry is never changed or removed (CLAUDE.md, rule 4), so this time is also when the address was blocked.
- **`since` after `until` gives an empty page, not an error.** The same as the other lists.
- **It works with `reason`, `scope` and `cursor`.**
- **No new index.** The list already has an index on account and `createdAt` (D-063), and a window uses the same index.
- The fields are optional. A call without them gives the same answer as before, so the route stays as it was (CLAUDE.md, rule 8). No new error code, no new scope, no migration.
- Reading is not written to the activity log, as for D-054.

Open questions for Mridu:
1. **Should the suppression list work with the same filter as the email list: by contact?** A support person may ask "is this contact blocked?". It would need a contact ID filter, because an address in a URL is not allowed (D-071).
2. **Should we refuse a window that is too wide?** The same as D-076 question 1.
3. **Should the API keys list get the same time range?** It is the next piece. Senders and pauses could follow.

## D-080: A time range on the contact list, `since` and `until`

**Date:** 2026-12-29
**Status:** Proposed. Mridu said "Pick next five". This is the third of five stacked pieces (fifth round). Please review once.

**What it does.** `GET /v1/contacts` (D-059) lists the contacts, newest first. This adds two optional query fields, `since` and `until`, the same as the lists of emails (D-077), events (D-060) and the activity log (D-076). A reader can ask for "the contacts made last week" without paging through all of them. The contract is in `docs/API.md`. The change is in `listContactsAs` in `packages/core`.

**The choices**
- **The same rules as the other lists.** A time is UTC, to the second, with up to three digits after it. `since` is in the window and `until` is not. A day that does not exist is refused. A time that comes twice is refused.
- **The window is on `createdAt`, the time the contact was made.** That is also the order of the list, so a cursor works inside a window. A contact has no other time (no "last changed" time), so there is no other choice.
- **`since` after `until` gives an empty page, not an error.** The same as the other lists.
- **It works with `subscriptionStatus`** and with `cursor`.
- **No new index.** The list already has an index on account and `createdAt` (D-059), and a window uses the same index.
- The fields are optional. A call without them gives the same answer as before, so the route stays as it was (CLAUDE.md, rule 8). No new error code, no new scope, no migration.
- Reading is not written to the activity log, as for D-054.
- The rows still show the address of each contact, as they did before. Nothing new is shown.

Open questions for Mridu:
1. **Should the contact also have a "last changed" time?** Then a reader could ask "contacts that changed since yesterday", which is what a sync with another tool needs. It means a new column and a migration.
2. **Should we refuse a window that is too wide?** The same as D-076 question 1.
3. **Should the suppression list get the same time range?** It is the next piece. Keys, senders and pauses could follow.

## D-079: The events of one contact, `contactId` on the event search

**Date:** 2026-12-29
**Status:** Proposed. Mridu said "Pick next five". This is the second of five stacked pieces (fifth round). Please review once.

**What it does.** `GET /v1/events` (D-060) searches the events of the whole account. A reader who wants "what happened to the emails we sent to this person?" had to read the emails of that contact first (D-078), then the events of each email. This adds one optional query field, `contactId`. The search then gives only the events of the emails to that contact, newest first. The contract is in `docs/API.md`. The change is in `searchEventsAs` in `packages/core`.

**The choices**
- **The same rules as the email list (D-078).** The field must have the shape of a contact ID. An address, an ID of another kind, an empty value or a field that comes twice is refused with `400 invalid_request` and the field `contactId`. There is no read by address (D-071).
- **An event has no contact of its own.** It belongs to an email, and the email belongs to a contact. So the search asks "is the email of this event one of the emails to this contact, in this account?". The emails are looked up in the caller's account only, so a contact of another account finds no email and gives an empty page, the same as a contact that does not exist.
- **It works with the other filters.** With `messageId`, the event must be of that email, and that email must be to that contact. If they do not fit together, the page is empty. It also works with `type`, `since`, `until` and `cursor`.
- **No new index and no migration.** The index from D-078 (`messages` by account and contact) finds the emails of the contact fast. The events of those emails are found with the index on the email (`email_events_account_id_message_id_idx`).
- The field is optional. A call without it gives the same answer as before, so the route stays as it was (CLAUDE.md, rule 8). No new error code, no new scope.
- Reading is not written to the activity log, as for D-054.

Open questions for Mridu:
1. **Should the stats route take `contactId` too?** `GET /v1/stats` counts emails and events for the whole account. A count for one contact would help a support person.
2. **Is it a problem that a contact with a very large number of emails makes a slow search?** Today a contact has few emails. If one day a contact has thousands, the search may need a different query. We can see it in the beta.
3. **Should the event show the contact ID?** Today an event shows the email ID only. The contact ID would save a step, but it adds a field to a route that is already in use.

## D-078: The emails of one contact, `contactId` on the email list

**Date:** 2026-12-29
**Status:** Proposed. Mridu said "Pick next five". This is the first of five stacked pieces (fifth round). Please review once.

**What it does.** `GET /v1/emails` (D-058) lists the emails of the whole account. A reader who wants to know "what did we send to this person?" had to page through everything. This adds one optional query field, `contactId`. The list then shows only the emails to that contact, newest first. The contract is in `docs/API.md`. The change is in `listMessagesAs` in `packages/core`.

**The choices**
- **A contact ID, not an address.** D-071 says there is no read by address, because an address in a URL reaches the logs of every proxy. A contact ID is opaque and safe to log. A reader gets the ID from the contact list or one contact.
- **The ID must have the right shape.** Anything else is refused with `400 invalid_request` and the field `contactId`. This includes an address, an ID of another kind, and an empty value. A name that comes twice is refused, as for the other fields.
- **A contact of another account gives an empty page, the same as one that does not exist.** The query always checks the account first. So a key cannot learn if a contact ID exists in another account. This follows the rule that another account's resource is never shown (CLAUDE.md, tenant isolation). A list answers with an empty page; one item answers `404`.
- **It works with every other filter and with `cursor`.** The order is the same, so a cursor works.
- **One new index,** `messages_account_id_contact_id_created_at_idx` on `(account_id, contact_id, created_at, id)`. Without it, a contact with few emails in a large account would make Postgres read the whole account. The migration (`0019`) is one `CREATE INDEX` and nothing else, so it is additive. A test checks that the index exists.
- The field is optional. A call without it gives the same answer as before, so the route stays as it was (CLAUDE.md, rule 8). No new error code, no new scope.
- Reading is not written to the activity log, as for D-054.

Open questions for Mridu:
1. **Should we build the index while the table is large?** Today the table is small, so a plain `CREATE INDEX` is fast. Later, on a big table, we would want `CREATE INDEX CONCURRENTLY`. It needs its own migration step, so I left it out. Tell me if you want it now.
2. **Should the contact read show how many emails the contact has?** It would save a call, but it needs a count on every contact read.
3. **Should the same filter go on the event search?** `GET /v1/events` could take `contactId` too. Today a reader must read the emails first, then the events of each email.

## D-077: A time range on the email list, `since` and `until`

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "Pick next five". This is the fifth and last of five stacked pieces (fourth round). Please review once.

**What it does.** `GET /v1/emails` (D-058) lists the emails, newest first. This adds two optional query fields, `since` and `until`, the same as `GET /v1/events` (D-060) and `GET /v1/activity` (D-076). A reader can ask for "the emails of yesterday" without paging through all of them. The contract is in `docs/API.md`. The change is in `listMessagesAs` in `packages/core`.

**The choices**
- **The same rules as the other two lists.** A time is UTC, to the second, with up to three digits after it. `since` is in the window and `until` is not. A day that does not exist is refused. A time that comes twice is refused.
- **The window is on `createdAt`, the time the email was made.** That is also the order of the list, so a cursor works inside a window. It is not the time SES took the email (`sentAt`). A queued email has no `sentAt`, so a window on it would hide queued emails.
- **`since` after `until` gives an empty page, not an error.** The same as the other two lists.
- **The fields are optional.** A call without them gives the same answer as before, so the route stays as it was (CLAUDE.md, rule 8). No new error code, no new scope, no migration.
- **One small move in `apps/api/src/app.ts`:** the time check (`queryTime`) now sits above the email query, because the email query uses it. Nothing in it changed.
- Reading is not written to the activity log, as for D-054.

Open questions for Mridu:
1. **Should the window be on the time SES took the email as well?** A reader may want "emails sent yesterday". It needs a second pair of fields, such as `sentSince` and `sentUntil`.
2. **Should we refuse a window that is too wide?** The same as D-076 question 1.
3. **Should the contact list get the same time range?** It would use the time the contact was made. It is the next list without one, with suppressions, keys, senders and pauses.

## D-076: A time range on the activity log, `since` and `until`

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "Pick next five". This is the fourth of five stacked pieces (fourth round). Please review once.

**What it does.** `GET /v1/activity` (D-066) lists the log, newest first. A reader who wants "what happened yesterday" had to page through everything. This adds two optional query fields, `since` and `until`, the same as `GET /v1/events` (D-060). The contract is in `docs/API.md`. The change is in `readActivityAs` in `packages/core`.

**The choices**
- **The same rules as the event search.** A time is UTC, to the second, with up to three digits after it. `since` is in the window and `until` is not. A day that does not exist is refused. A time that comes twice is refused.
- **The window is on the time the entry was made.** That is also the order of the list, so a cursor works inside a window.
- **`since` after `until` gives an empty page, not an error.** The same as the event search. It is not wrong to ask, and there is nothing in such a window.
- **The fields are optional.** A call without them gives the same answer as before, so the route stays as it was (CLAUDE.md, rule 8). No new error code, no new scope, no migration.
- Reading is not written to the log, as for D-054.

Open questions for Mridu:
1. **Should we refuse a window that is too wide?** Today a reader can ask for years. The list is paged, so it is safe, but a limit would protect the database.
2. **Should we add the same time range to the other lists?** The email list is the next one (the next piece). Contacts, suppressions, keys, senders and pauses could follow.
3. **Should an empty window with `since` after `until` be an error?** It helps a reader find a mistake. It differs from the event search, so it would be a change there too.

## D-075: Reading one stream pause, `GET /v1/streams/pauses/{id}`

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "Pick next five". This is the third of five stacked pieces (fourth round). Please review once.

**What it does.** `GET /v1/streams/pauses` (D-069) lists the pauses. This reads one by its ID. It follows the pattern of `GET /v1/events/{id}` (D-074). The contract is in `docs/API.md`. The core function is `getPauseAs` in `packages/core`.

**The choices**
- **Scope `emails:read`, no new scope.** The same as the list.
- **The answer is the same as one entry of the list.** It is not wrapped in `data`. It shows the stream, the reason, when it started and when it was lifted. A pause that was lifted can be read, because it stays as history.
- **A pause of another account, one that does not exist and an ID of the wrong shape all give `404 pause_not_found`.** The wrong shape is answered without a database call. The scope is checked first.
- **One new error code, `pause_not_found`.** It is added, and nothing is renamed. No migration.
- **Only GET is on this path.** Another method gets the "no such route" answer. A route to lift a pause needs sign-in first (D-052) and is not part of this piece.
- Reading is not written to the activity log, as for D-054.

Open questions for Mridu:
1. **Should the answer say who lifted the pause?** The activity log has the entry for each lift, so a program with `activity:read` can find it. The pause table does not keep the person.
2. **Should the answer say the numbers that caused the pause?** For example the bounce rate at that time. We do not keep them yet. Keeping them needs a new column.
3. **Should the answer say when the pause will be checked again?** Today a pause ends only when a person lifts it, so there is no such time.

## D-074: Reading one email event, `GET /v1/events/{id}`

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "Pick next five". This is the second of five stacked pieces (fourth round). Please review once.

**What it does.** `GET /v1/events` (D-060) searches the events. This reads one by its ID. It follows the pattern of `GET /v1/activity/{id}` (D-073). The contract is in `docs/API.md`. The core function is `getEventAs` in `packages/core`.

**The choices**
- **Scope `emails:read`, no new scope.** The same as the search.
- **The answer is the same as one entry of the search.** It is not wrapped in `data`. It shows the email, the type and when it happened. It shows no address, no SES ID and no source key.
- **An event of another account, one that does not exist and an ID of the wrong shape all give `404 event_not_found`.** The wrong shape is answered without a database call. The scope is checked first.
- **One new error code, `event_not_found`.** It is added, and nothing is renamed. No migration.
- **Only GET is on this path.** Another method gets the "no such route" answer.
- Reading is not written to the activity log, as for D-054.

Open questions for Mridu:
1. **Should the answer say which email address the event is about?** It is useful, but then an event shows an address. Today a reader gets it from the email (`GET /v1/emails/{id}`).
2. **Should the answer say why a bounce happened?** SES gives a reason, such as "mailbox full". We do not keep it yet. Keeping it needs a new column and a rule about what text is safe to show.
3. **Should we mark an event that is likely machine activity?** Opens and clicks are not stored yet (CLAUDE.md, gotchas). Decide before we store them.

## D-073: Reading one activity entry, `GET /v1/activity/{id}`

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "Pick next five". This is the first of five stacked pieces (fourth round). Please review once.

**What it does.** `GET /v1/activity` (D-066) lists the log. This reads one entry by its ID. It follows the pattern of `GET /v1/keys/{id}` (D-072). The contract is in `docs/API.md`. The core function is `getActivityEntryAs` in `packages/core`.

**The choices**
- **Scope `activity:read`, no new scope.** The same as the list.
- **The answer is the same as one entry of the list.** It is not wrapped in `data`. The log holds IDs and action names, never an address, a body or a key.
- **An entry of another account, one that does not exist and an ID of the wrong shape all give `404 activity_not_found`.** The wrong shape is answered without a database call. The scope is checked first.
- **One new error code, `activity_not_found`.** It is added, and nothing is renamed. No migration.
- **Only GET is on this path.** Another method gets the "no such route" answer. The log is never changed by a route.
- Reading is not written to the log, as for D-054.

Open questions for Mridu:
1. **Should a reader be able to ask for the entries that follow one entry?** For example "what happened after this?". Today a reader can filter by `targetId` instead.
2. **Should the answer include the request ID of the call that made the entry?** The log does not store one yet. It would need a new column.
3. **Should we keep the log for a set time, and then remove old entries?** Today nothing is removed. It needs a rule about how long customers must be able to see their history.

## D-072: Reading one API key, `GET /v1/keys/{id}`

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "Pick next five". This is the fifth and last of the third round of five stacked pieces. Please review once.

**What it does.** `GET /v1/keys` (D-067) lists the keys. This reads one by its ID. The activity log points at keys by ID, so a program that reads the log can look up the key behind an entry. It follows the pattern of `GET /v1/domains/{id}` (D-061). The contract is in `docs/API.md`. The core function is `getKeyAs` in `packages/core`.

**The choices**
- **Scope `keys:read`, no new scope.** The same as the list.
- **The answer is the same as one entry of the list.** It is not wrapped in `data`. It shows `id`, `name`, `last4`, `scopes`, `createdAt` and `revokedAt`. The query names each column, so the hash is never read. The secret is not saved anywhere, so it cannot be shown.
- **A revoked key can be read.** The activity log still points at it, and `revokedAt` tells the reader that it no longer works.
- **A key of another account, one that does not exist and an ID of the wrong shape all give `404 key_not_found`.** The wrong shape is answered without a database call. The scope is checked first, so a key without the scope cannot learn anything about IDs.
- **No new error code and no migration.** `key_not_found` already exists (D-034).
- **Only GET is on this path for now.** Another method gets the "no such route" answer, because later pieces (make, revoke) will take this path.
- Reading is not written to the activity log, as for D-054.

**What this does not do yet**
- No route to make or revoke a key. A key that makes keys needs limits, an approval mode and a kill switch first (CLAUDE.md, rule 2).
- No MCP tool.

Open questions for Mridu:
1. **Should the answer say who made the key?** The table has no such column. The activity log has an entry for each key made (D-034), so a program with `activity:read` can find it.
2. **Should the answer show when the key was last used?** It helps to find keys that nobody uses. It means a write on every request, so I left it out (the same as D-067 q2).
3. **Should a key be able to read itself without `keys:read`?** A program may want to ask "what can I do?" That would be a useful call for an agent, and it shows nothing that the key does not already have. I left it out, because it is a different route (for example `GET /v1/key`).

## D-071: Reading one suppression, `GET /v1/suppressions/{id}`

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "Pick next five". This is the fourth of the third round of five stacked pieces. Please review once.

**What it does.** `GET /v1/suppressions` (D-063) lists the blocked addresses. This reads one by its ID. A program that saw a suppression ID (in the list, or in the activity log) can read it without paging. It follows the pattern of `GET /v1/domains/{id}` (D-061). The contract is in `docs/API.md`. The core function is `getSuppressionAs` in `packages/core`.

**The choices**
- **Scope `contacts:read`, no new scope.** The same as the list.
- **The answer is the same as one entry of the list.** It is not wrapped in `data`.
- **A new error code, `suppression_not_found` (404).** The other reads of one item have their own code (`contact_not_found`, `domain_not_found`, `sender_not_found`). A new code is additive (CLAUDE.md, rule 8).
- **A suppression of another account, one that does not exist and an ID of the wrong shape all give `404 suppression_not_found`.** The wrong shape is answered without a database call. The scope is checked first.
- **No read by address,** for the same reason as for contacts (D-059): an address in a URL would reach the logs of every proxy on the way. A program that holds an address can ask `GET /v1/contacts` or the list. Nothing re-adds a suppressed address (CLAUDE.md, rule 4), so there is no route to remove one either.
- **No migration.** The table is read by its ID.
- **Only GET is on this path for now.**
- Reading is not written to the activity log, as for D-054.

**What this does not do yet**
- No search of suppressions by address.
- No route to add a manual suppression.
- No MCP tool.

Open questions for Mridu:
1. **Should there be a way to ask "is this address suppressed?"** It would be a common question for an agent. It needs the address in the query or the body, so it needs a decision about logs. I left it out.
2. **Should a manual suppression be allowed through the API?** A person can block an address now (`suppressAddress` in `packages/core`), but there is no route.
3. **Should the answer say which message caused the suppression?** The table keeps no such link today.

## D-070: Reading one sender identity, `GET /v1/senders/{id}`

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "Pick next five". This is the third of the third round of five stacked pieces. Please review once.

**What it does.** `GET /v1/senders` (D-065) lists the senders. This reads one by its ID. A program that holds a `senderId` (for example the one it passes to `POST /v1/emails`) can check it without paging through the list. It follows the pattern of `GET /v1/domains/{id}` (D-061). The contract is in `docs/API.md`. The core function is `getSenderAs` in `packages/core`.

**The choices**
- **Scope `domains:read`, no new scope.** The same as the list.
- **The answer is the same as one entry of the list.** It is not wrapped in `data`, as for the other reads of one item.
- **A sender of another account, a sender that does not exist and an ID of the wrong shape all give `404 sender_not_found`.** The wrong shape is answered without a database call. The scope is checked first, so a key without the scope cannot learn anything about IDs.
- **No read by address.** An address in a URL would reach the logs of every proxy on the way (D-059 has the same rule for contacts).
- **No new error code and no migration.** `sender_not_found` already exists. The table is read by its ID.
- **Only GET is on this path for now.** Another method gets the "no such route" answer, because later pieces (change, remove) will take this path.
- Reading is not written to the activity log, as for D-054.

**What this does not do yet**
- No route to make, change or remove a sender. Changing a sending domain goes through the approval gate, and that gate is not built.
- No MCP tool.

Open questions for Mridu:
1. **Should the answer say if the domain of the sender is verified?** It saves a second call. It is also an easy field to add later.
2. **Should a sender that was removed give a different answer from one that never existed?** Senders cannot be removed yet, so this is for later.
3. **Should the list and the one-item read use one shared type?** They already share `SenderRead`, so the two cannot drift apart.

## D-069: The history of stream pauses, `GET /v1/streams/pauses`

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "Pick next five". This is the second of the third round of five stacked pieces. Please review once.

**What it does.** `GET /v1/streams` (D-064) says where each stream stands now. A customer, or an agent with a key, also needs to know what happened before: when a stream was paused, why, and when a person lifted the pause. This is how someone sees that the marketing stream was paused three times this month. The contract is in `docs/API.md`. The core function is `listPausesAs` in `packages/core`.

**The choices**
- **Scope `emails:read`, no new scope.** It is the same scope as `GET /v1/streams`.
- **A pause shows `id`, `stream`, `reason`, `pausedAt` and `liftedAt`.** The names match `GET /v1/streams`.
- **Filters `stream` and `status`** (`active` or `lifted`), with the same cursor and page rules as the other lists.
- **A new index,** `stream_pauses_account_id_created_at_idx` on the account, the time and the ID. The only index on this table was for the one active pause per stream. A history grows with every pause, so the list needs its own. The migration (0018) is one `CREATE INDEX`, which is additive.
- **Reading only.** Pausing and lifting already exist in `packages/core` (D-014, D-052). Lifting has no route, because it needs a person to sign in.
- Reading is not written to the activity log, as for D-054.

**What this does not do yet**
- No read of one pause by ID.
- No route to lift a pause. That waits for sign-in.
- No MCP tool.

Open questions for Mridu:
1. **Should the list say who lifted a pause?** The table has no such column today. The activity log has an entry for each lift (D-052).
2. **Should a pause show the numbers behind it** (the bounce rate or the complaint rate at the time)? It would help a customer see how close they are. The table does not keep them, so this means a new column.
3. **Should this be a path under `/v1/streams` or its own `/v1/pauses`?** I used the first, because a pause belongs to a stream.

## D-068: Reading the consent records of a contact, `GET /v1/contacts/{id}/consents`

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "Pick next five". This is the first of the third round of five stacked pieces. Please review once.

**What it does.** A customer, or an agent with a key, can see when a contact agreed to marketing mail and how we learned of it. CLAUDE.md says marketing goes only to contacts with a stored opt-in. Until now nobody could read the proof back. If a person says "I never signed up", this is the answer. The contract is in `docs/API.md`. The core function is `listConsentsAs` in `packages/core`.

**The choices**
- **Scope `contacts:read`, no new scope.** A consent record is part of a contact.
- **A record shows `id`, `source`, `note` and `createdAt`.** The contact is in the path, so it is not repeated.
- **The note is shown as the customer wrote it.** It is short text (up to 500 characters) and never a message body.
- **A contact of another account, or one that does not exist, gives `404 contact_not_found`, the same answer for both.** A contact with no record gives an empty page, because that is a true answer.
- **The limit and the cursor are checked before the contact is looked up,** so a bad page request is always a `400`.
- **No new index and no migration.** The table has an index on the account and the contact, and one contact has few records.
- **Reading only.** Records are only added by `recordOptIn`, as before.
- Reading is not written to the activity log, as for D-054.

**What this does not do yet**
- No list of consent records for the whole account, and no filter by source.
- No MCP tool.

Open questions for Mridu:
1. **Should the list show the address of the contact?** I left it out. The contact ID is in the path, and `GET /v1/contacts/{id}` gives the address.
2. **Should a record show who made it** (a person, an agent or a key)? The table has no such column today. The activity log may hold it.
3. **Should the note be shown to agent keys?** A customer could put a personal detail in a note. I show it, because the same key can read the contact.

## D-067: Listing API keys, `GET /v1/keys`

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "Pick next five". This is the fifth of the next five stacked pieces. Please review once.

**What it does.** A customer, or an agent with a key, can see which API keys the account has: the name, the last 4 characters, what each key may do, and whether it was revoked. This is how a person finds an old key that should go. The contract is in `docs/API.md`. The core function is `listKeysAs` in `packages/core`.

**The choices**
- **A new scope, `keys:read`.** Keys are the most sensitive thing an account holds. A key that only reads emails should not see which other keys exist and what they may do. A new scope is additive, and no key has it until someone asks for it.
- **The list shows `id`, `name`, `last4`, `scopes`, `createdAt` and `revokedAt`.** The query names each column. The hash is never read from the database, so no later change to the table can leak a new column through this list. The secret is not saved anywhere, so it cannot be shown. CLAUDE.md rule 5 says the dashboard shows only the last 4 characters. The API does the same.
- **A filter `status`** (`active` or `revoked`), with the same cursor and page rules as the other lists.
- **A revoked key stays in the list,** with its `revokedAt`. The activity log (D-066) points at keys by ID, and each ID should still lead somewhere.
- **No new index and no migration.** The table already has an index on the account (`api_keys_account_id_idx`), and an account has few keys.
- **Reading only.** Making and revoking keys exist in `packages/core` (D-034), but they have no route. A key that makes keys needs limits, an approval mode and a kill switch first (CLAUDE.md rule 2).
- Reading is not written to the activity log, as for D-054.

**What this does not do yet**
- No read of one key by ID.
- No route to make or revoke a key.
- No MCP tool.

Open questions for Mridu:
1. **Should an agent key ever hold `keys:read`?** An agent that can list keys can see how much power the other keys have. I would keep this scope for keys that a person makes for a dashboard.
2. **Should the list show when a key was last used?** It helps to find keys that nobody uses. The table has no such column today, and adding it means a write on every request, so I left it out.
3. **Should the key name be shown as it is?** The name is text that the customer chose. It is not a secret, but a customer could put one in it by mistake.

## D-066: Reading the activity log, `GET /v1/activity`

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "Pick next five". This is the fourth of the next five stacked pieces. Please review once.

**What it does.** A customer, or an agent with a key, can read what people, agents and keys did on the account. CLAUDE.md says every action goes in the log. Until now nobody could read it back. The contract is in `docs/API.md`. The core function is `readActivityAs` in `packages/core`.

**The choices**
- **A new scope, `activity:read`.** The log tells who did what: which key was made, which pause was lifted. That is more sensitive than the numbers in the other reads. A key that only reads emails should not see it. A new scope is additive, and no key has it until someone asks for it.
- **An entry shows `id`, `actorType`, `actorId`, `action`, `targetType`, `targetId` and `createdAt`.** The log holds no address, body or key, so none can leak here.
- **Filters `actorType`, `action` (exact), `targetType` and `targetId`.** They work with the cursor. "What happened to this email?" is `targetId`.
- **The filter text is narrow** (letters, digits, dots, dashes and underscores, 1 to 100 characters). The log holds nothing else in these fields, and a narrow set keeps odd text out of the query.
- **Reading the log is not written to the log.** The log holds changes. If a read wrote an entry, reading the last page would add a new first page, and a program that follows the log would never reach the end.
- **No new index and no migration.** The table already has an index on the account and the time. Postgres sorts the tie-break by ID from there.

**What this does not do yet**
- No time filter. The cursor walks back in time, and a time filter is easy to add later, as for the event search.
- No export, and no read of one entry by ID.
- No MCP tool.

Open questions for Mridu:
1. **Should an agent key ever hold `activity:read`?** An agent that can read the log can see what other agents did. I think this is useful for an agent that reports to a person. The other choice is to keep this scope for keys that a person makes for a dashboard.
2. **Should a time filter come with this?** I left it out to keep the first version small.
3. **Should key and person IDs be shown as they are?** They are opaque IDs, not secrets. A person's name is not in the log.

## D-065: Listing sender identities, `GET /v1/senders`

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "Pick next five". This is the third of the next five stacked pieces. Please review once.

**What it does.** A customer, or an agent with a key, can see which from addresses and names an account can send from. An agent that prepares an email needs to know them. The contract is in `docs/API.md`. The core function is `listSendersAs` in `packages/core`.

**The choices**
- **Scope `domains:read`, no new scope.** A sender identity is a from address on a domain. It is part of the sending setup, not of the mail itself.
- **The list shows `id`, `domainId`, `fromEmail`, `fromName` and `createdAt`.**
- **A `domainId` filter,** with the same cursor and page rules as the other lists. A domain of another account gives an empty page, the same as a domain that does not exist.
- **No new index and no migration.** An account has a few senders. The table has a unique key that starts with the account.
- **Reading only.** Making a sender already exists in `packages/core` (D-020), but it has no route. Changing a sending domain goes through the approval gate, and that gate is not built.
- Reading is not written to the activity log, as for D-054.

**What this does not do yet**
- No read of one sender by ID.
- No way to make or remove a sender through the API.
- The send route does not take a sender ID yet. That is a separate piece.
- No MCP tool.

Open questions for Mridu:
1. **Should senders use `domains:read` or their own scope?** I kept the number of scopes small.
2. **Should the list say if the domain of a sender is verified?** It would save a second call. It is easy to add as a field later.
3. **Should the send route take a sender ID next?** Then an agent can pick one of these senders and send as it.

## D-064: Reading the stream status, `GET /v1/streams`

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "Pick next five". This is the second of the next five stacked pieces. Please review once.

**What it does.** A customer, or an agent with a key, can ask "is my marketing stream paused, and why?". Before this, the only sign was a send that did not go out. The contract is in `docs/API.md`. The core function is `getStreamsAs` in `packages/core`.

**The choices**
- **Scope `emails:read`, no new scope.** It says whether mail can leave, which is a fact about emails.
- **Both streams are always in the answer,** transactional first. A program does not have to guess if a stream is missing. A stream with no active pause is `running`.
- **A pause shows `id`, `reason` and `pausedAt`.** Not the numbers behind it. A lifted pause is history, and does not show.
- **No list and no cursor.** There are two streams, and at most one active pause for each (D-014).
- **A new route, not a field on another route,** so the answer to "can I send?" has one place.
- **No migration.** The table has the data.
- Reading is not written to the activity log, as for D-054.

**What this does not do yet**
- No history of pauses, and no way to lift one through the API. Lifting needs a signed-in person (D-052).
- It does not say if the account may send for other reasons (an unverified domain, a billing limit). Those come with their own pieces.
- No MCP tool.

Open questions for Mridu:
1. **Should a key see why a stream is paused?** I think yes: an agent that knows the reason can tell the person what to fix. The other choice is to show only `paused`.
2. **Should this route also tell if the account may send at all?** It would be one answer for "can I send?". It mixes in domain status and, later, billing. I kept it to streams.
3. **Should pause history be readable?** A person who lifted a pause may want to see the last ones. It is an easy list to add.

## D-063: Listing suppressed addresses, `GET /v1/suppressions`

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "Pick next five". This is the first of the next five stacked pieces. It uses the same cursor and page rules as D-058 to D-062. Please review once.

**What it does.** A customer, or an agent with a key, can see which addresses are blocked and why. Before this, the only way to know was to try to send. The contract is in `docs/API.md`. The core function is `listSuppressionsAs` in `packages/core`.

**The choices**
- **Scope `contacts:read`, no new scope.** A suppression entry is an address with a note about it, the same kind of data as a contact. A key that may read contacts may read this.
- **The list shows `id`, `email`, `reason`, `scope` and `createdAt`.** The address is shown, as in the contact list (D-059). It is never written to a log.
- **Filters `reason` and `scope`,** and they work with the cursor.
- **Reading only.** Blocking an address by hand is a different piece. Removing an entry is not offered at all: nothing re-adds a suppressed address (CLAUDE.md, rule 4).
- **A new index** (migration `0017`, one `CREATE INDEX`): `suppressions (account_id, created_at, id)`. Additive.
- Reading is not written to the activity log, as for D-054.

**What this does not do yet**
- No read of one entry by ID, and no search by address. An address in a URL reaches proxy logs.
- No manual block.
- No MCP tool.

Open questions for Mridu:
1. **Should this list have its own scope?** I reused `contacts:read` to keep the number of scopes small. The cost: a key that may read contacts may also see who bounced.
2. **Should the list show the reason for a bounce (hard or soft)?** It is not stored on the entry. The events show it (`GET /v1/events`).
3. **Is it right to show the address?** The other choice is to show only the ID and make the caller read the contact. I think the address is what a customer needs.

## D-062: Counting emails and events, `GET /v1/stats`

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "Pick next five". This is the last of the five. It is the core of the MCP tool `get_stats`. Please review once.

**What it does.** A customer, or an agent with a key, can ask "how many emails did I send, and how did they go?" for a time that they choose. The answer has the emails by status and the SES events by type. The contract is in `docs/API.md`. The core function is `getStatsAs` in `packages/core`.

**The choices**
- **Scope `emails:read`, no new scope.** These are numbers about emails, and they show less than the emails themselves.
- **The two counts are separate.** `emails` counts the emails that we accepted in the time. `events` counts what SES told us in the time. They are not the same set: an email from the start of the time can bounce after the end of it. I could join them, but then a number would depend on the time of two things, and a customer could not tell why two numbers differ. Two simple counts are easy to explain.
- **`byStatus` is where each email stands now.** Not where it stood on the last day of the time. We store the current status only. The doc says so.
- **Both times are needed, and there is no default.** A default such as "the last 7 days" gives a different answer each day, and a program that asks twice gets two answers. An agent can compute a time as well as we can.
- **A time can be at most 92 days.** One call counts stored rows, so a long time is a long scan. 92 days is three months, enough for a quarter. The number is a constant, `MAX_STATS_WINDOW_DAYS`, next to the code that uses it. It is a limit of ours and not a plan limit (CLAUDE.md, rule 9). If it ever becomes a setting, it moves to settings.
- **Every status and every type is always in the answer, with `0` when there is none.** A program never has to guess if a name is missing.
- **Counted from stored rows each time.** Not from a counter that could drift (CLAUDE.md, architecture invariants).
- **No new index and no migration.** The count uses the indexes that D-058 and D-060 added: `messages (account_id, created_at, id)` and `email_events (account_id, occurred_at, id)`.
- Reading is not written to the activity log, as for D-054.

**What this does not do yet**
- No split by stream (transactional or marketing). Events do not store a stream. To split them, the query must join to the email. I left it out to keep the first version simple.
- No split by day, and no opens or clicks (D-016).
- No billing numbers. Active contacts and plan limits come with billing.
- No MCP tool.

Open questions for Mridu:
1. **Is 92 days the right longest time?** It is easy to make longer later. It is not easy to make shorter later without breaking a customer.
2. **Should the numbers be split by stream?** A customer with both streams may want it. The cost is a join for the events.
3. **Should a day-by-day split come next?** A chart in the dashboard needs it. It is a separate piece.

## D-061: Reading sending domains, `GET /v1/domains` and `GET /v1/domains/{id}`

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "Pick next five". This is the fourth of the five. It uses the same cursor and page rules as D-058 to D-060. It is the core of the MCP tool `get_domain_status`. Please review once.

**What it does.** A customer, or an agent with a key, can ask "is this domain verified yet?". They can list their domains, with an optional status filter, or read one by its ID. The contract is in `docs/API.md`. The core functions are `listDomainsAs` and `getDomainAs` in `packages/core`.

**The choices**
- **A new scope, `domains:read`.** A domain is not an email and not a contact. Whether a key may see the domains of an account, and whether it may send mail, are two different questions. An agent that only sends should not need to see domains, and one that only checks the setup should not need to send. A new scope is additive. Keys that exist keep what they have. Nobody gets the new scope until they ask for it.
- **A domain shows `id`, `name`, `status` and `createdAt`.** Nothing else. The DNS records and the SES tokens are not in the table yet, and when they are, they are for a person to read in the dashboard (D-018).
- **Reading only.** Adding a domain, checking its DNS records and removing a domain change what the account can send, so they go through the approval gate (CLAUDE.md, rule 2). They come in later pieces. The paths `/v1/domains` and `/v1/domains/{id}` give `405` and `404` for other methods for now, and the later pieces will take them.
- **No new index and no migration.** An account has a few domains, not thousands, and the table already has an index that starts with the account. The list sorts a few rows. If this changes, an index is easy to add later, and it is additive.
- **One answer for "not yours" and "not there".** A domain of another account gives `404 domain_not_found`, the same as an ID that does not exist (CLAUDE.md, tenant isolation). An ID that cannot be one of ours is answered at the door, with no database call.
- Reading is not written to the activity log, as for D-054.

**What this does not do yet**
- No add, verify or remove.
- No DNS records and no reason for a `failed` status.
- No MCP tool.

Open questions for Mridu:
1. **Should `domains:read` be its own scope?** I think yes, for the reason above. The other choice is to let `emails:read` read domains. That is less to learn, but a key that reads email would also read the setup of the account.
2. **Should a `failed` domain say why?** A customer who sees `failed` will ask why. The reason is not stored yet. It comes with the verify piece.
3. **Should the list ever show domains of other members of the account?** For now every domain of the account is shown to any key with the scope. Roles come with sign-in.

## D-060: Searching email events, `GET /v1/events`

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "Pick next five". This is the third of the five. It is built on D-058 and D-059 (the same cursor and the same page rules). It is the core of the MCP tool `search_events`. Please review once.

**What it does.** A customer can read what SES told us about their emails (delivered, bounced, complained, rejected, delayed), across all their emails, newest first, one page at a time. Before this, they could only read the events of one email, at most 100 (D-054). The contract is in `docs/API.md`. The core function is `searchEventsAs` in `packages/core`.

**The choices**
- **Scope `emails:read`, no new scope.** Events are facts about emails, and a key that may read emails may read these. An event holds no address, so it shows less than an email does.
- **Newest first by when it happened (`occurredAt`), as SES says, and not by when we saved it.** SES news can arrive late or out of order (D-012). A customer who asks "what happened in the last hour" wants the first. The cursor holds that time to the microsecond, like the other lists.
- **Filters:** `type`, `messageId`, `since` (included) and `until` (not included). They work with the cursor. A `messageId` of another account, or one that does not exist, gives an empty page and not a `404`. The query is always scoped to the caller's account, so the two cases cannot be told apart.
- **Times in the query have one shape:** UTC, to the second, with up to three digits after it, ending in `Z`. Other programs write times in many ways (offsets, dates only, `24:00`), and two programs may not agree on what they mean. One shape leaves no room for doubt. A day that does not exist is refused. JavaScript would move 30 February to 2 March, so the door checks that the parsed time reads the same as the text. The tests found that JavaScript also accepts `24:00:00`, and the check now refuses it.
- **An event shows `id`, `messageId`, `type` and `occurredAt`.** Not the SES event ID (`sourceEventId`), which is ours to deduplicate with (D-012), and not the address.
- **A new index** (migration `0016`, one `CREATE INDEX`): `email_events (account_id, occurred_at, id)`. Additive. It takes a short write lock on `email_events` while it builds, which is fine for the beta.
- Reading is not written to the activity log, as for D-054.

**What this does not do yet**
- No search by address. An address in a URL reaches proxy logs.
- No count and no export.
- No opens and clicks. They do not exist yet (D-016).
- No MCP tool.

Open questions for Mridu:
1. **Is it right that events show the email ID but not the address?** A customer who needs the address reads the email. I think this is safer, and it costs one more call.
2. **Is one time shape too strict?** It is easy to loosen later. It is not possible to tighten later without breaking a customer. So I started strict.
3. **Is an empty page right for an email of another account?** The other choice is `404`. An empty page is the same for both cases, which is the point.

## D-059: Reading contacts, `GET /v1/contacts` and `GET /v1/contacts/{id}`

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "Pick next five". This is the second of the five. It is built on D-058 (the same cursor and the same page rules). The contact list is the "list" half of the MCP tool `list_contacts`. Please review once.

**What it does.** A customer can list the contacts of their account, newest first, one page at a time, and read one contact by its ID. A contact has an `id`, an `email`, a `subscriptionStatus` and a `createdAt`. The contract is in `docs/API.md`. The core functions are `listContactsAs` and `getContactAs` in `packages/core`, so the MCP tool can call them later.

**The choices**
- **A new scope, `contacts:read`.** Reading the people on your list is not the same as reading your emails, and a key that only sends mail should not see every address. The scope is added to the list. None is removed or renamed. It is a new word that old keys do not have, so no old key can read contacts until its owner makes a new key.
- **The page rules are shared with the email list.** The limit (1 to 100, default 20) and the cursor checks moved into one function, `readPage`, in `packages/core/src/cursor.ts`. A cursor made for the email list is refused by the contact list, because the ID inside has another prefix.
- **A filter by subscription status** (`never_subscribed`, `subscribed`, `unsubscribed`). It works with the cursor. A filter by address is not in this piece.
- **No read by address.** An address in a URL would reach the logs of every proxy on the way (CLAUDE.md, rule 6 says never log addresses). A customer who needs one contact keeps the `id` that `POST /v1/contacts` gave. To search by address later, the address should go in a POST body.
- **The answer holds no consent text and no suppression flag.** Those need their own decisions: a contact's consent notes are proof we keep for the customer's protection, and a "suppressed" flag needs a join with a table that has its own rules (D-016).
- **Another account's contact is `404 contact_not_found`**, never `403`, the same as an ID that does not exist (CLAUDE.md, tenant isolation). A new error code, added to the list.
- **Other methods on `/v1/contacts/{id}` still get `404 not_found`**, as before. I did not add a `405` there, because the next pieces (change, delete) will take that path, and a `405` now would only change twice.
- **`/v1/contacts` now answers `405` with `Allow: GET, POST`** for other methods. That is an addition. One existing test said that GET on `/v1/contacts` is `405` (the test file `apps/api/src/contacts-app.test.ts`). GET is now a real route, so that test no longer lists `GET`, and its `Allow` line says `GET, POST`. The new tests cover GET.
- **A new index** (migration `0015`, one `CREATE INDEX`): `contacts (account_id, created_at, id)`. Additive. It takes a short write lock on `contacts` while it builds, which is fine for the beta.
- Reading is not written to the activity log, as for D-054.

**What this does not do yet**
- No search by address, no count, no export. A large export is a bigger piece, and it needs the approval gate (CLAUDE.md, rule 2: an import over 1,000 goes through it).
- No change or delete of a contact.
- No MCP tool.

Open questions for Mridu:
1. **Should `contacts:read` be a separate scope, as I did?** The other way is to let `emails:read` read contacts too, with fewer scopes. I think separate is safer.
2. **Do you want the "suppressed" flag in the answer later?** It is useful, but it needs a join and a decision about what a suppressed address may show.
3. **Should an agent key be able to hold `contacts:read`?** Agents prepare and people approve. Reading is not sending, so I think yes. A key that holds it can read every address of the account.

## D-058: Listing emails, `GET /v1/emails`

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "Pick next five", and later said that the five pieces must merge in order with no clashes. This is the first of the five. The list of emails is the "list" half of the reads that the MCP tools `get_email` and `search_events` need (D-054). Please review once.

**What it does.** `GET /v1/emails` gives the emails of one account, newest first, one page at a time. Scope `emails:read`, the same as reading one email. The contract is in `docs/API.md`. The core function is `listMessagesAs` in `packages/core`, so the MCP server can call it later and not write its own.

**The choices**
- **Cursor, not offset** (CLAUDE.md). A page answer has `data` and `nextCursor`. `nextCursor` is `null` on the last page. The customer sends it back as it is.
- **The cursor holds a time and an ID, and nothing else.** No address, no text. It is made of letters, digits, `-` and `_`, so it is safe in a URL. It is only a place in the list. It cannot give access to anything: every query is still scoped to the account of the key. A test uses a cursor that points at another account's email and sees only its own emails.
- **The time in the cursor keeps microseconds.** Postgres keeps microseconds. A JavaScript date keeps only milliseconds. With milliseconds, two emails made in the same millisecond could be skipped or shown twice at the edge of a page. A test makes emails 0.1 ms apart and reads them one at a time. The ID only breaks a tie between two emails made at the very same microsecond. Nothing is ordered by ID alone (CLAUDE.md, IDs are opaque).
- **Limit.** 1 to 100, default 20. Below or above that is `invalid_limit`. A cursor that we did not make is `invalid_cursor`. Both are new error codes, added to the list, none removed.
- **Filters.** `status` and `stream`. They work with the cursor. More filters (by address, by date) are not in this piece.
- **Each email has the same fields as one email read alone, without `events`.** That keeps a page small, and it avoids one more query for every email. The events of one email are in `GET /v1/emails/{id}`.
- **The query is checked as strictly as a body.** A name that we do not know is refused, and so is a name that comes twice (a program that reads the first and one that reads the last would disagree). `limit` is digits only, so `2.5` and `1e1` are not read as numbers.
- **The scope is checked first**, before the query, so a key that may not read gets `missing_scope` and learns nothing from the way we check a query. Core checks it again.
- **The method rule changed.** `GET /v1/emails` used to be `405`, with `Allow: POST`. It is now the list, and any other method gets `405` with `Allow: GET, POST`. That is an addition, not a break: a call that worked before still works. Four older tests said "GET is still 405", and I changed them to use `PUT` and the new `Allow` header. Their idea (a wrong method is refused, with the right `Allow` header) is the same.
- **A new index** (migration `0014`, one `CREATE INDEX`): `messages (account_id, created_at, id)`. Postgres reads it backwards for "newest first". The migration is additive. It takes a short write lock on `messages` while it builds. That is fine for the beta, with few rows. A big table would need the index built without the lock, which a migration in one transaction cannot do.
- A reader is not written to the activity log, as for D-054.

**What this does not do yet**
- No search by text, address or date range.
- No count of all emails. A count over a big table is slow. The customer reads to the end.
- An email made while a customer reads the list does not show on a page that was passed already.
- No MCP tool. The tool needs the MCP package, which is not approved.

Open questions for Mridu:
1. **Is the recipient address right in the list?** The same question as D-054 q2. I think yes, because a person needs it to find an email.
2. **Is 100 a good largest page?** It keeps an answer small. A bigger page is a small change.
3. **Do you want a count of all emails later?** It would cost a slow query on a big table. I think no for now.

## D-057: Dead-letter news is read again

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "You say. Pick the next 5 PRs and build". This is the fifth of the five. The queues and their names are in `wrangler.jsonc` since D-037. What happens to news that fails is the agent's design. Please review once.

**The problem.** The queue that holds SES news retries a failed item 5 times, 30 seconds apart. That is about 2.5 minutes. After that the item goes to the dead-letter queue, `altsend-ses-events-dlq`. **Nothing read that queue.** Cloudflare deletes unread dead-letter news after 4 days. So a database outage of only 3 minutes would lose every bounce, complaint, delivery and reject in that window. SES cannot send the same news again. A lost hard bounce or complaint means that we keep mailing a bad address, and that hurts the sender's reputation (D-012, D-018).

**What happens now**
- The pipeline Worker also reads `altsend-ses-events-dlq`. It saves the news the same way as for the main news queue. Saving is safe to repeat (D-037), so news that was saved before is simply acknowledged.
- A failed item is tried again every 10 minutes, up to 100 times. That is about 16 hours, which covers a long outage.
- The queue is named in a new setting, `SES_EVENTS_DEAD_LETTER_QUEUE_NAME`, in the `vars` of `wrangler.jsonc`. It works like `SES_EVENTS_QUEUE_NAME`: a missing or empty setting never matches, so a batch with no name is not read as news.
- The log line of such a batch carries `"deadLetter": true`, so it shows when news came back late. It holds counts only, as before.
- **The dead-letter queue has no dead-letter queue of its own.** After the 100th failure the news is deleted. I did not chain a second queue, because it would only move the same problem further out.
- A test reads `wrangler.jsonc` and fails if a name drifts, if the reader is removed, or if the retry numbers become too small.

**What did not change**
- **The transactional dead-letter queue has no reader, on purpose.** A job there left its email `queued` in Postgres, and the sweep puts a new job back after a while (D-036). Nothing is lost, so a reader would only add a second way to send the same email.
- No new package, and no migration.

**What this does not do yet**
- No alert when news reaches the dead-letter queue, or when it is finally deleted. Cloudflare shows queue sizes in its dashboard. A real alert needs a place to send it to (D-018 item 3).
- News that fails for 16 hours is still lost.

**Before the first deploy.** Nothing to set by hand. The deploy job makes the consumer, and the dead-letter queue is already in the list of queues to create (`docs/DEPLOYMENT.md`). The new setting is in the file.

Open questions for Mridu:
1. **Are 100 tries, 10 minutes apart, right?** That is the most tries that Cloudflare allows. A longer outage than 16 hours needs a person.
2. **Do you want an alert when the dead-letter queue is not empty?** I think yes, but it needs a place to send it: e-mail, chat, or the dashboard.
3. **Is it right to leave the transactional dead-letter queue unread?** I think yes, for the reason above.

## D-056: Adding a contact, `POST /v1/contacts`

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "You say. Pick the next 5 PRs and build". This is the fourth of the five. It is the base of the MCP tool `upsert_contact`. The route, the two scopes and the consent rule are the agent's design. **This one touches consent, so please read the questions.**

Until now a contact could be made only by a transactional send, and a person could be subscribed only by code in core. A customer had no way to add a contact, or to record that a person agreed to marketing mail.

- **The route:** `POST /v1/contacts`, with an email, and optionally `subscribe` and `consentNote`. The contract is in `docs/API.md`. It is additive.
- **Two new scopes.** `contacts:write` adds or finds a contact. `contacts:subscribe` is needed on top of it to record consent. A key made only to add contacts, such as one for an agent, **cannot subscribe anyone**. The customer chooses which keys get `contacts:subscribe`.
- **A new contact is `never_subscribed`,** the same as one that a transactional send makes. Marketing goes only to a contact with a stored opt-in (CLAUDE.md, rule 4).
- **`subscribe: true` uses `recordOptIn`** (D-008) with the source `api`. It saves one consent row, with the note, and logs `contact.subscribed` by the key. A note is **required**, so every opt-in made through the API says how the person agreed. This is stricter than `recordOptIn`, where a note is optional.
- **All checks come first.** A key without the scope, a bad address or a missing note changes nothing. No contact is made by a refused call.
- **A suppressed address can be added as a plain contact but cannot be subscribed.** The answer is `recipient_suppressed`. This keeps "nothing re-adds a suppressed address". A person who unsubscribed stays out.
- **The route never unsubscribes and never deletes.** `subscribe: false` leaves the status alone. Unsubscribing and deleting have their own paths (D-007, and the approval gate for deleting).
- **It is safe to repeat.** The same call twice gives one contact and one consent row. Five at once do too. The route does not read an `Idempotency-Key`, because it needs none.
- **A new contact is logged as `contact.created`** by the key, with the contact's ID. The log holds no address.
- **The address is stored in lower case,** and the answer shows it that way.

**What this does not do yet**
- No list, no read of one contact, no change of other fields, and no delete. A contact has only an address and a status today.
- No limit on how many contacts one key may add, and no approval for an import of more than 1,000 (CLAUDE.md, rule 2). This route adds one contact per call. The import is its own piece, and it needs the approval gate.
- No MCP tool. The MCP server needs a new package, which needs your approval.
- No way to make a key with these scopes through the API.

Open questions for Mridu:
1. **Should an API key be able to record consent at all?** The customer's own sign-up form needs it, and the source `api` was made for it (D-008). But a key that says "this person agreed" is a claim that we cannot check. I made it a separate scope with a required note, so it is easy to give to a back end and hard to give to an agent by mistake. I think this is right. If you prefer, we can remove `subscribe` for now, and subscribe only from a hosted form, which is not built.
2. **Should agent keys ever get `contacts:subscribe`?** CLAUDE.md says text from outside is untrusted, and an agent may read a list from a web page. I think the dashboard should refuse to give this scope to an agent key, and the MCP tool `upsert_contact` should not offer `subscribe`. That belongs to the piece that makes keys and the MCP server.
3. **Is a note enough proof?** Same as D-008 question 2. Double opt-in is not built.
4. **The route does not read an `Idempotency-Key`.** The rule says every create route accepts one. This route repeats safely without it. Do you want it to read one anyway?

## D-055: A reject and a delivery delay are kept

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "You say. Pick the next 5 PRs and build". This is the third of the five. D-037 listed these two SES events as "not built". How they are handled is the agent's design. Please review once.

**The problem.** Two kinds of SES news were thrown away:
- **Reject.** SES took the email, then refused to send it, for example because it found a virus. The email stayed `sent` for ever. Nobody could see that it never went out.
- **Delivery delay.** SES could not deliver yet and will try again. A customer could not see that.

**What happens now**
- The edge Worker queues both. The job holds only our message ID, the type and the time. The reason that SES gives is **not kept**, so no text from outside enters our data.
- **A reject** moves an email that is still `queued` or `sent` to `failed`, with the failure code `ses_reject_event`. This is the one place where a status goes down, and it is safe: SES never rejects and delivers the same email. An email that is already `delivered`, `bounced` or `complained` is not touched, and an email that already failed keeps its first failure code.
- **A reject does not suppress the address.** The address did nothing wrong. The fault is in our content or on our side.
- **A delivery delay** is saved as an event and changes nothing else. The email stays `sent`. A later delivery or bounce still moves it as before.
- Both are written to the activity log as `email.reject` and `email.delivery_delay`, by ID only, as the other events are.
- Both can be repeated safely. A second news item of the same type for the same email is one event. This means **only the first delay of an email is kept**, even if SES delays it twice. I think this is enough: the first delay says "this is slow", and the final delivery or bounce says what happened.
- **A migration** adds the two values `reject` and `delivery_delay` to the event type list. It only adds values, so it is safe to run on live data.

**What did not change**
- `Rendering Failure` is still dropped. It comes only from SES templates, and we never use them: we send our own finished mail.
- Opens, clicks, sends and subscription news are still dropped (D-012).
- The auto-pause counts. A reject is not a bounce and not a complaint. It counts as neither.

**One side effect.** A rejected email is no longer `sent`, so it leaves the count of sent mail that the bounce rate divides by. The rate rises a little, never falls. I think this is right: the email never went out.

**What this does not do yet**
- No one is told about a rejected email (D-018 item 3). It shows in `GET /v1/emails/{id}` (D-054).
- No retry of a rejected email. A person decides.

Open questions for Mridu:
1. **Should a rejected email be marked `failed`?** I think yes. The other option is a new status, `rejected`. A new status would change every list of statuses, so I kept `failed` and gave it its own code.
2. **Should only the first delay be kept?** I think yes. Keeping each delay needs a different key for each one.
3. **Should we tell the customer when SES rejects their mail?** A reject on a customer's mail is rare and may mean our own content scanner flagged it. I think we should, but it needs the "tell an owner" piece (D-018 item 3).

## D-054: Reading one email, `GET /v1/emails/{id}`

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "You say. Pick the next 5 PRs and build". This is the second of the five. It is the read half of the MCP tool `get_email`, and it is the first `/v1` route that reads. The route, the scope and the answer are the agent's design. Please review once.

A customer, or an agent working for one, can now ask what happened to an email. Until now the API could send an email and say "queued", and there was no way to learn that it was delivered, bounced or failed.

- **The route:** `GET /v1/emails/{id}`. The contract is in `docs/API.md`. It is additive: no existing route, field or code changed.
- **A new scope, `emails:read`.** A key that only sends cannot read, and a key that only reads cannot send. A key with both works for both. The new scope is added to the list in the code, and a key can be made with it. Keys that already exist keep what they have.
- **`getMessageAs` in `packages/core`** checks the scope and takes the account from the key, as the send does (D-034). The route checks the key first, then the ID, then calls core. Core checks the scope again, so no door can skip it.
- **What the answer holds:** the ID, the stream, the status, the from address and name, the recipient address, the subject, the created and sent times, the failure code, and the events SES told us about (type and time only, oldest first, at most 100). **It holds no body and no SES ID.** The body is in R2 and is not given back (D-031).
- **The recipient address is in the answer.** It is the customer's own data and the customer needs it to match the email to a person. It is not logged anywhere (CLAUDE.md, rule 6).
- **Another account's email is `404`, never `403`** (tenant isolation). It gets the same answer as an email that does not exist. An ID that is not shaped like ours (`msg_` and 24 letters or digits) also gets the same 404 without a database call.
- **A key without the scope gets `403 missing_scope` even for a bad ID**, so it learns nothing about IDs.
- **Reading is not written to the activity log.** The log holds changes, and a read changes nothing. This is question 1.

**What this does not do yet**
- No list of emails and no search. A list needs a cursor and an order, and `search_events` is its own tool.
- No MCP tool. The MCP server needs a new package, which needs your approval.
- No way to make a key with this scope through the API. Keys are made in core only, until sign-in exists.

Open questions for Mridu:
1. **Should reads go in the activity log?** I think no for now. A log row for every read would be large and would hide the changes. If a customer needs to know who read what, a separate access log can come later.
2. **Is the recipient address right in the answer?** I think yes. Without it a customer cannot tell which person an email went to.
3. **Is 100 events enough?** One email has a handful. The cap only stops a long run of soft bounces from making a huge answer.

## D-053: An SES account block pauses the stream

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "You say. Pick the next 5 PRs and build". This is the first of the five. The rule comes from D-018 item 7, which Mridu confirmed: only errors that say the whole account cannot send pause a stream, the list is a setting, and the reason is `ses_block`. How it is built is the agent's design. Please review once.

**The problem.** When SES says that the whole sending account cannot send, for example `AccountSuspendedException`, SES answers with a plain "refused" (HTTP 400). Until now the queue job read that as "this email is bad" and marked it **failed for good**. So while an account was blocked, every email would have been lost, one by one.

**What happens now**
- The setting `SES_BLOCK_ERROR_TYPES` lists the SES error names that mean "the whole account cannot send", separated by commas. I recommend `AccountSuspendedException,SendingPausedException` (the two names in D-018). The list can grow without a code change.
- When SES answers with a name on the list, the email was not taken. So the job **gives the claim back, pauses the transactional stream with the reason `ses_block`, and holds the email** like any email on a paused stream. Nothing is failed and nothing is lost.
- The next emails are held without a call to SES. New sends are refused at the door with `stream_paused` (D-014). This is the one way that CLAUDE.md allows to stop transactional mail ("an SES block").
- The pause is lifted by an owner or an admin (D-052). The held emails go out when their jobs retry.
- Five emails that hit the block at once make one pause. The log has one `stream.paused.transactional` entry by the system, naming the pause by ID.
- An error that may have come after SES took the email still fails with `outcome_unknown`. It is never read as a block, so an email is never sent twice.
- A name must be plain letters. A list entry that is not is refused when the Worker starts, and the message does not show the value.
- The setting is **required in the queue Worker**, with no default. A missing one makes the Worker stop at the first batch, so a forgotten setting is found at once. The sweep and the auto-pause job do not need it. A message that is not on the list changes nothing: it fails or is held as before.

**What this does not do yet**
- **Marketing.** Only the transactional queue exists. The same rule must be added when the marketing queue exists.
- **No one is told** that a stream paused (D-018 item 3).
- **No check that the account is working again.** A person lifts the pause.

Open questions for Mridu:
1. **Our SES account is shared by all customers.** If SES blocks our whole account, each customer's stream pauses when its first email hits the block, and an owner or admin of each customer has to lift the pause. Is that acceptable? I think yes for now: a block of the whole account is rare, and the pause stops the losses at once. A later piece could add one switch for the whole platform that we lift ourselves.
2. **Is the list of two names right?** `AccountSuspendedException` and `SendingPausedException`, from D-018. Tell me if SES gives other names for this case.
3. **Should the stream lift itself when SES works again?** I think no. D-016 says a person lifts a pause, and a block that clears for a minute and comes back would flip the stream on and off.

## D-052: Lifting a pause, and counting from the lift

**Date:** 2026-12-28
**Status:** Proposed. Mridu said "You say" and chose "Lift a pause" from four options. The rules come from D-016 item 2 (an owner or an admin lifts a pause) and D-018 item 11 (only mail after the lift counts), which Mridu confirmed. How they are built is the agent's design. Please review once.

Until now a pause could not be lifted. A stream that stopped for bounces or complaints stayed stopped for good, unless someone edited the database by hand. Now a person can lift it, and the auto-pause check does not stop the stream again over the same old mail.

**Who may lift**
- **Only a person who is an owner or an admin.** A developer, a marketer and every agent key are refused, even a key with every scope. The check is in `liftStreamPause` in `packages/core`, so the API, the dashboard and the MCP server cannot skip it.
- **A new caller type, `PersonCaller`:** the account, the user ID and a role (`owner`, `admin`, `developer`, `marketer`, from D-016). Sign-in is not built, so nothing makes one in production yet. A key still has scopes and never a role.
- **A new error code, `missing_role`** (403): "Only an owner or an admin can lift a pause. Ask one of them to do it." It is added to the API's list. Nothing was renamed or removed.
- **The approval gate.** D-016 says "through the approval gate", and that gate does not exist. I read it this way: the owner or admin who lifts the pause is the person who approves, so no second step is needed. An agent can never do it. This is question 1 below.

**What a lift does**
- It lifts the active pause on **one stream of the caller's account**. The account comes from the caller only, so another account's pause cannot be named or touched. The other stream stays as it was.
- The pause row stays as history (`lifted_at` is set). A later pause is a new row.
- The activity log gets `stream.lifted.<stream>`, naming the pause and the person by ID. It holds no address.
- The stream sends again at once. Mail that waited in the queue while the stream was paused goes out when its job retries.
- A second call finds no active pause and changes nothing (`lifted: false`). Five calls at once make one lift and one log entry.
- Any reason can be lifted, also `ses_block`. If SES still blocks the account, the next send fails again and the stream pauses again.

**What the check counts after a lift** (`checkAutoPause`)
- It looks up the **latest lift of that stream** in that account. A stream that was never lifted counts as before.
- Only mail that **SES took after the lift** counts: the sent count and the 500-email bounce window both use the time SES took the email (`sent_at`). An email that was queued before the lift but taken after it counts, because it is new mail for the stream. An email with no SES time does not count.
- A complaint still counts by **the time it arrived** (D-015), but not before the lift. So a late complaint about old mail counts if it arrives after the lift. I think that is right: it is real news.
- The 30-day window still applies. A lift older than 30 days changes nothing.
- While a stream is paused again after a lift, the check still counts from the last lift.

**What this does not do yet**
- **No route and no button.** A route needs a signed-in person, and sign-in is not built. The function is tested through core only.
- **No one is told** when a stream pauses or when it is lifted (D-018 item 3).
- **No request step.** An agent cannot ask for a lift, and a developer cannot ask an owner.
- **No written reason** for a lift.

Open questions for Mridu:
1. **Is a direct lift by an owner or an admin enough, or do you want a request and approve step?** I think a direct lift is enough: the person who clicks is the person who approves. A request step (an agent or a developer asks, an owner approves) is a bigger piece that also covers other approvals, so it can come with the approval gate.
2. **Should a lift need a written reason that is kept in the log?** I think not yet. Free text can hold an address, and the log must not. A fixed list of reasons could come later.
3. **Should mail that waited during the pause count after the lift?** I think yes. It is sent after the lift, and bad news about it should be able to pause the stream again.

## D-051: The unsubscribe page

**Date:** 2026-12-28
**Status:** Proposed. Mridu asked for this ("Build the unsubscribe page"). It is the route that D-024 left for later. Where it lives, how it asks, and what the page says are the agent's design. Please review once.

A person who gets a marketing email can now leave. The link in the email (D-024) opens a small page on the tracking host. This is the last piece the rule "every marketing email has one-click unsubscribe" needs on our side.

- **Where it lives.** In the `api` Worker (`apps/api`), on the path `/unsubscribe/<token>`. The path word is permanent (D-024). Any other path in this Worker keeps working as before. When the tracking host is chosen, a `routes` entry points it at this Worker. No new Worker, and the same Hyperdrive config.
- **A GET only shows a page.** It shows who the email came from and one button, "Unsubscribe". It changes nothing, because link scanners and mail programs open every link in an email with a GET (`CLAUDE.md`, Gotchas). A `HEAD` request is answered like a GET.
- **A POST unsubscribes.** The button sends one. A mail program's one-click unsubscribe (RFC 8058, the `List-Unsubscribe-Post` header) sends one too. The body is not read, so `List-Unsubscribe=One-Click` and the empty body of the button both work.
- **What an unsubscribe does.** `unsubscribeByMessage` in `packages/core` finds the account and the address from the email ID in the link, then calls `suppressAddress` with the reason `unsubscribe`. So the rules of D-017 apply with no new code: marketing only, a password reset still arrives, a bounce stays wider, a second click changes nothing, and the activity log holds IDs only.
- **Only this account.** The email ID belongs to one account, so only that account's suppression and contact change. The same address in another account is not touched.
- **A bad link, and a link for an email that is gone, give the same page** and the status 404. The page never says which one it was.
- **No address on the page, in a log or in the activity log.** The page shows the sender name (or the from address, when there is no name). The sender name came from a customer, so it is escaped in the page.
- **The page loads nothing.** No script, no font, no image, and no other host. Its policy header says so (`default-src 'none'`), no other site may frame it, the browser sends no Referer (the address holds the token), and search engines are told to keep away. Every answer has `Cache-Control: no-store`. The colors pass WCAG 2.2 AA in light and dark. Every status shows a word and an icon.
- **The actor in the activity log is `system`.** The person who clicked is not a user of ours, and there is no actor type for them. Adding one needs a database change that I did not make.
- **Two new settings,** read by this route only, so a missing one never stops `/v1`: `UNSUBSCRIBE_SECRET` (a secret, 32 characters or more) and `UNSUBSCRIBE_PREVIOUS_SECRETS` (optional, a JSON list of old secrets, D-026). They must have the same values as the Worker that builds the links. A missing or short secret gives a plain "something went wrong" page, and the log names the setting and never shows a value.
- **No new package.** `apps/api` now depends on `@altsend/email`, a workspace package of ours.

**What this does not do yet.**
- **Nothing sends marketing mail,** so no real link exists yet. The page is tested with real links made by the real builder.
- **The tracking host.** No domain is chosen and no `routes` entry exists. Until then the page is not reachable on the web.
- **Telling the customer.** The customer does not see unsubscribes anywhere yet (no dashboard).
- **A preference page,** such as "fewer emails" or "pick lists". Not asked for.
- **Opting in again.** D-017 question 2 is still open.

Open questions for Mridu:
1. **Should the page live in the `api` Worker?** I think yes: one less Worker to run, and the tracking host can point at it with a route. The other choice is the `edge` Worker, which today only receives SES events.
2. **Is a button on the page the right design?** I think yes. A page that unsubscribed on the first open would unsubscribe people whose mail program or company scanner opened the link. The cost is one extra click for a person. A mail program's own one-click button needs no click on the page.
3. **Should a recipient be a new actor type in the activity log?** I think not yet. `system` is honest enough, and a new type needs a migration.

## D-050: Claude adds the approval labels

**Date:** 2026-12-26
**Status:** Confirmed by Mridu in the session, in these words: "Some tests failed. So not merging. Also you add the labels now and in future." Mridu then answered "Yes, change it" to question 1, so `CLAUDE.md` hard rule 7 now says this. The limits below are the agent's reading, so please review them once.

**What happened.** PR 53 changed a protected test setting file, and the "Test change check" failed until the label `approved-test-change` was on it. Mridu told the agent to add the labels. None of the three labels existed in the repository.

**Done now**
- The three labels were created: `approved-test-change`, `approved-migration-edit` and `destructive-migration`. Creating a label approves nothing.
- `approved-test-change` was added to PR 53. The check ran again and passed.

**From now on**
- **The agent adds `approved-test-change` and `approved-migration-edit` itself,** when a check flags a change that the agent made on purpose. Before it does, the PR description must name the flagged file and say why, in plain words, and the agent says so in its message to Mridu. Mridu still reads and merges every PR.
- **The agent never adds a label to hide a change.** It does not skip, remove or loosen a test and then add the label. The label is only for a change that the PR description names.
- **`destructive-migration` stays with Mridu.** `CLAUDE.md` says "never add `destructive-migration`: only Mridu does". The agent read "the labels" as the two approval labels and did not add this one to any PR. This is a question below.

**A conflict with `CLAUDE.md`, now settled.** Hard rule 7 said the agent adds `approved-test-change` "only for a change Mridu named in this session". This answer goes further, because it covers future sessions. `CLAUDE.md` is the highest authority, so the agent asked first. Mridu said yes, and rule 7 was changed in the same pull request. It now says the agent adds `approved-test-change` and `approved-migration-edit` itself, only when a check flags a change it made on purpose and the PR description names the flagged file and says why. A label never covers a test that was skipped, removed or loosened. `destructive-migration` stays with Mridu.

**What this changes.** The two labels were a way for a person to agree to a risky change. With this decision the agent adds them, so Mridu's merge is the only human step. The PR description must make the flagged change easy to see. Text that said "only Mridu adds the label" was updated for the two approval labels: the comments in `migration-edit.yml` and `test-change.yml` (comments only, no change to what they do) and `docs/DEPLOYMENT.md`. The comment in `migration-label.yml` stays, because that label is still only Mridu's. The older entries D-043, D-044 and D-046 say "only Mridu" as it was then. This entry replaces that.

1. **(Answered: yes. `CLAUDE.md` hard rule 7 was changed.)** Should rule 7 say the agent adds the two approval labels itself, with the limits above?

Open question for Mridu:
2. **Should `destructive-migration` stay with Mridu only?** I recommend yes. It allows SQL that destroys data. Rule 7 says so now.

## D-049: The auto-pause job

**Date:** 2026-12-25
**Status:** Proposed. Mridu chose it as the next piece ("Auto-pause job"). It builds D-018 item 13, which Mridu confirmed: the job runs every 5 minutes, and only for streams that have news. The details below are the agent's choices.

**Why.** `checkAutoPause` (D-013, D-019) could already judge a stream and pause it. Nothing called it. So bounces and complaints were saved but nothing acted on them. This is the job that calls it.

**What it does.** The timer of the `altsend-pipeline` Worker already ran every 5 minutes for the sweep (D-036). It now runs two jobs, one after the other: the auto-pause check first, then the sweep. Each runs even if the other fails. For each stream that had news, the job calls `checkAutoPause`, which pauses the stream when the rules say so. The pause is saved with the reason, the activity log gets `stream.paused.<stream>` with the system as actor, and the queue Worker holds that stream's mail (D-014, D-032).

**A stream has news when,** in the last `AUTO_PAUSE_LOOKBACK_MS`:
- SES took an email of that stream, or
- a hard bounce or a complaint for that stream was **saved by us**. This uses the time we saved the event, not the time SES says it happened, because a complaint can come days after the email. Soft bounces and "delivered" events are not news, because they cannot cause a pause.

A stream that is already paused is looked at again. That is safe: the first pause stays.

**What changed**
- `packages/core`: new `findActiveStreams` (finds the streams with news).
- `apps/pipeline`: new `auto-pause.ts` (`runAutoPause`, `reportAutoPause` and the rules), a new setting reader, and the timer handler runs both jobs.
- **One new setting:** `AUTO_PAUSE_LOOKBACK_MS`, no default. I recommend `900000` (15 minutes), three times the 5 minute timer, so a missed run is covered. Checking a stream twice costs only some reads.
- **The rates and sample sizes are not settings.** They are the numbers in `packages/safeguards`: 4% hard bounces, 0.08% complaints, minimums of 1,000 and 200 emails, and the latest 500 emails. A Worker setting could loosen them without a decision, and `CLAUDE.md` (hard rule 4) says loosening needs a decision approved by Mridu. A test checks the job uses exactly those numbers.
- **No migration, no API change, no new package, no new queue.** The Worker's cron line is unchanged.

**If one stream cannot be checked,** the others are still checked. The failed stream is logged by its account and stream IDs and the name of the error (never the error text, which can hold data), and the run fails at the end so it is seen. If both jobs fail, both messages are in the error.

**If `AUTO_PAUSE_LOOKBACK_MS` is not set,** the auto-pause job throws before it opens the database, and every run fails in plain sight until it is set. **Streams are not judged while this happens.** The sweep still runs. So the setting must be added in Cloudflare before or at the first deploy.

**One test setting changed** (`apps/pipeline/vitest.config.ts`, a protected file): the Workers test files now run one at a time (`fileParallelism: false`). The timer jobs look at every account in the shared test database, so two files at once judged and swept each other's data. This does not skip, loosen or remove any test. It only changes the order. The existing sweep tests failed without it once the new file was added.

**What it does not do**
- **No one is told.** The email to owners and admins and the dashboard banner (D-018 item 3) are not built. A paused stream is only visible in the database, the activity log and the send refusals.
- **Lifting a pause was not built here.** It is built now, with the count from the lift (D-052).
- **Marketing bounces are not judged** (they are judged per send, and broadcasts do not exist). Marketing complaints are judged.
- **An SES account block was not turned into a `ses_block` pause here.** It is now (D-053).
- **A stream with no new news is not judged.** A stream that stays quiet keeps its state.

**What was checked**
- Lint (172 files) and typecheck (15 of 15) are clean. `pnpm test`: 917 passed in 35 files (897 on `main`, plus 20). `pnpm test:db`: 360 passed in 16 files (343 on `main`, plus 17). `pnpm test:workers`: all 8 files pass (6 in the pipeline Worker, 1 in the API Worker, 1 in the edge Worker).
- **Tests:** 17 for `findActiveStreams` against a real Postgres (the cutoff to the millisecond, the kinds of event, the two streams, accounts kept apart, a late complaint). 16 plain tests for the job and its report. 4 for the setting. 15 in the real Cloudflare runtime with a real Postgres: the pause at exactly 8 in 200 emails, 7 in 200 does not pause, a small stream does not pause, marketing complaints pause only marketing, one account, a second run, the lookback, and how it runs beside the sweep (order, one failing, both failing).
- **One old test file changed:** `sweep.workers.test.ts` got the new setting in its list, because the timer now needs it. No test was removed or weakened.
- **48 deliberate breaks** of the new code. 47 were caught. 1 got through, and it changes nothing: joining events to messages without the account check gives the same rows, because a message ID is unique by itself and the event table already ties each event to its message's account. In the first run, 3 breaks of the Worker's report step got through, because only the unit-level job was tested in detail. I moved that step into `auto-pause.ts` as `reportAutoPause`, tested it, and those breaks are caught.
- **Not checked:** a real run in Cloudflare.

Open questions for Mridu:
1. **Is a lookback of 15 minutes right?** (`AUTO_PAUSE_LOOKBACK_MS=900000`.) I recommend yes.
2. **Should a stream that stays quiet also be re-judged now and then?** Today a stream is judged only when it has news. A quiet stream that is already bad was judged when it went bad. I recommend no.
3. **Should a failed run alert someone?** Today it only fails in the Cloudflare log. The dead letter alarm piece is the place for that. I recommend adding it there.

## D-048: CI type-checks the `tests` folder

**Date:** 2026-12-24
**Status:** Proposed. Mridu asked for "the tests folder type-check". This answers D-046, question 3. The rest is the agent's choice.

**Why.** CI ran `turbo run typecheck`, which only runs the packages that have a `typecheck` script. The `tests` folder is not a package, so none of its files were type-checked. They were only run, and a test runner does not check types. That covered the workflow tests and the new check scripts and their tests in `tests/deploy`, and it will cover the access, approval, safeguard and fixture tests that are planned there. I had to type-check my own files by hand with a temporary config in the last three pieces.

**What changed.**
- `tests/tsconfig.json` is new. It extends the strict settings of `tsconfig.base.json` and adds only two settings: the Node types, and the right to import a file with its `.ts` ending (the scripts and tests do that). It includes every `.ts` file of the folder.
- The root `package.json` has a new script, `typecheck:tests` (`tsc --noEmit -p tests/tsconfig.json`), and `typecheck` now runs the packages first and then this script: `turbo run typecheck && pnpm typecheck:tests`.
- **The CI workflow file is not changed.** The job "Typecheck, lint, unit tests" already runs `pnpm typecheck`, so it now covers the folder. A failing type in a test fails that job.
- **No new package.** The root already had `typescript`, `@types/node` and `vitest`. **No existing test file needed a fix.** The folder was already clean.

**Choices I made**
- **One script at the root, not a package.** Making `tests` a package would add a `package.json`, a lock file change and a Turborepo task. A script is smaller. The price is that Turborepo does not cache this step.
- **Packages first, then the tests.** The tests import code from the packages, so a type error in a package shows up first.
- **Strict, as everywhere.** The settings are not loosened. A test (below) fails if someone adds a setting here or turns `strict` off in the base file.
- **Only `.ts` files.** There are no `.tsx` or `.js` files in `tests/` yet. When Playwright tests or other kinds are added, the include list may need a change, and Playwright may need its own types. A test fails if the include list changes, so that change is seen.
- A Worker test that needs the Cloudflare types would need its own settings. Today no test of that kind is in `tests/`. Those live next to their app (`*.workers.test.ts`) and are type-checked with the app.

**What was checked**
- `pnpm typecheck` runs in the same way as in CI and passes: the 15 packages, then the tests folder. Lint (167 files) and `actionlint` are clean. `pnpm test` passes: 897 tests in 34 files (885 on `main`, plus 12 new). I did not run `test:db` or `test:workers`, because nothing they use changed.
- I checked by hand that the compiler sees all 9 files of `tests/deploy`, and that a planted type mistake makes it fail.
- **12 new tests** in `tests/deploy/tests-typecheck.test.ts`. Five read the wiring: the root script runs the tests step after the packages, the step runs the right config without writing files, CI runs `pnpm typecheck`, the settings are strict and add only the two settings, and the include list covers every `.ts` file. Seven run the real compiler on small sample files with the real settings: a correct file passes, and a wrong type, a parameter without a type, a list item that may be missing and an unknown name are caught. An import ending in `.ts` and a Node import are allowed.
- **22 deliberate breaks** of the root script, the new settings, the CI step and the base settings. 21 were caught at once. 1 got through, and it was my mistake: I put `"strict": false` at the top of the file, where TypeScript ignores it. The real version of that break (`strict` off inside the settings) was caught.
- **Not checked:** a run in CI on GitHub. (The CI step is the same command, but I have not seen it run there.)

**Not done here**
- A cache for this step, and a type-check for the Workers tests under `tests/` when they exist.

Open question for Mridu:
1. **Should the other checks and scripts under `.github` and `.claude/hooks` be type-checked too?** The hook script is plain JavaScript, so a type-check would not help much. I recommend no.

## D-047: A deleted workflow file needs the `approved-test-change` label

**Date:** 2026-12-24
**Status:** Proposed. Mridu asked for "the workflow file delete check". This answers D-046, question 2. The rule is the agent's reading of the request, and it is stated below so Mridu can change it. **It has never run on real GitHub.** It is part of the "Test change check" (D-046), so it stops a merge only when that check is required.

**Why.** A workflow file is what runs the tests, the lint, the deploy and the three pull request checks. If a pull request deletes one, a check disappears, and nothing says so. That is one of the largest ways to weaken the tests. It was not on the list in D-046.

**What changed.** In `tests/deploy/test-change-rules.ts`, a file straight inside `.github/workflows` (`*.yml` or `*.yaml`) that is **deleted or renamed** now fails the "Test change check", unless the pull request has the label `approved-test-change`. A workflow file that is replaced by a link fails too (its type changed). A new or a changed workflow file is not reported by this rule (the `continue-on-error` rule from D-046 still applies to it). The stop message now says "tests, test settings or workflow files".

**Choices I made**
- **Any workflow file, not only the ones that run the tests.** A script cannot tell which file runs the tests, and deleting `migration-label.yml` or `deploy.yml` also removes a protection. The cost is a label for a harmless deletion, which a person reads anyway. If you want fewer labels, say so.
- **Same label.** The new rule uses `approved-test-change`. A new label would need a new check, a new setting and a new name for you to remember.
- **A rename is a delete.** Rename finding is off, so a renamed workflow file shows as a deleted one and an added one. Renaming a file also changes the name of its checks, which can break a required check, so a person should know.
- **One old test changed on purpose.** In `test-change-rules.test.ts`, the test "passes a workflow change that does not add one" said at its end that a deleted workflow file gives no reasons. That is the opposite of this decision. I removed that one line from it, and wrote a new test that a deleted one is reported. The new rule is stricter, not weaker. No other old test changed.
- No new package, no new action, and no change to the workflow file. The workflow runs the script from `main`, so the new rule works after this is merged.

**What it does not catch** (the same net as D-046): a workflow file that stays but has its test steps taken out, a job that is made to do nothing, or a trigger that is changed so it no longer runs. A person who reads the pull request must see these. Files in `.github/actions` (composite actions) are not covered.

**What was checked**
- `actionlint`, lint (165 files), typecheck (15 of 15) and a hand type-check of the new files are clean. `pnpm test`: 885 tests in 33 files (878 on `main`, plus 7 new). I did not run `test:db` or `test:workers`, because nothing they use changed.
- **7 new tests:** 3 for the rule (a deleted or changed-type workflow file, an added or changed one is not reported, a deleted file that is not a workflow file is not reported) and 4 that run the real script (a deleted, a renamed and a linked workflow file, and a deleted file that is not a workflow file).
- **35 deliberate breaks** (9 new ones for this rule, plus the earlier breaks that touch workflow files, the changed-file kinds, the commit checks and git). 34 matched, and in the first run 33 were caught and 1 got through: the wording of the stop message was not tested. I added a check for it, and that break is now caught. One older break text no longer applies, because its code is gone.
- **Not checked:** a run on real GitHub.

Open question for Mridu:
1. **Do you want a label only for workflow files that run the tests?** I recommend no. A script cannot tell, and the other workflow files protect the repo too.

## D-046: The pull request check for changes that can weaken the tests

**Date:** 2026-12-23
**Status:** Proposed. Mridu asked for "the approved-test-change check" and answered two questions: the check covers **removed tests and looser settings** (my recommendation), and I may **build the sample skip text from pieces** in the tests (see below). The rest is the agent's choice. **It has never run on real GitHub.** It does nothing to stop a merge until Mridu makes it a required check (see `docs/DEPLOYMENT.md`, "The test change check"). It answers D-043, question 3 and D-044, question 2.

**Why.** `CLAUDE.md`, hard rule 7, says never to skip, delete or weaken a test, lower a size or coverage limit, update snapshots, loosen lint rules or add `continue-on-error`, unless a person agreed, and then the label `approved-test-change` goes on the pull request. Until now nothing checked that.

**What it is.** A new workflow, `.github/workflows/test-change.yml`, with one job named **Test change check**. The script is `tests/deploy/check-test-changes.ts`, and the rules are in `tests/deploy/test-change-rules.ts`. It compares the pull request with the point where its branch left `main`. **A script cannot judge if a test is weaker.** It can see what a diff shows, so it fails the pull request, unless the label is there, for these things:
- A **test file was deleted or renamed** (a rename shows as a delete and an add), or changed its type.
- A changed test file has **fewer tests** or **fewer checks** (`expect` and `assert` calls) than before.
- A changed test file has **more skip markers**, or a new test file has any. This covers the skip, todo, only, skipIf, runIf, fails and fixme forms, the old `x` prefix forms, and a skip call made while the test runs.
- A **saved snapshot** was changed or deleted (a new one is fine).
- A **test or lint setting file** was changed or deleted: `biome.json`, the `vitest` config, workspace and setup files, `playwright.config`, and the usual size-limit and coverage files (a new one is fine).
- A workflow file got **more `continue-on-error` lines** (the value `false` does not count).

Adding new tests never fails.

**Choices I made**
- **The same safe shape as the other two checks.** `pull_request_target`, so the workflow and the script come from `main`. It reads files with `git show` and runs nothing from the pull request. No secret, no install, read-only rights, only the `checkout` action, no path filter, four values from the event. File names are shown with `shownName` (D-045). Tests guard each rule. A change to this workflow only works after it is merged, so **this pull request is not checked by it.**
- **Where the files are.** In `tests/deploy`, beside the other tests of CI files, so the repo map in `CLAUDE.md` does not change. The script imports `shownName` from `packages/db`.
- **A rough count, on purpose.** The counts ignore comments and text in quotes. They are the same method on both sides of the diff, so the same mistake on both sides does not matter. A real refactor that removes checks needs the label, so you see it.
- **A skipped test is still a test.** Deleting a skipped test counts as one test fewer.
- **Only the label is checked**, not who added it (the same as D-043 and D-044). The rule in `CLAUDE.md` stays: add `approved-test-change` only for a change Mridu named.
- **Sample skip text is built from pieces in the tests.** A safety hook (`.claude/hooks/guard.mjs`) stops the text of a skipped test from being written in any file of the `tests` folder. My tests need that text as sample input. I did not work around the hook silently. I asked Mridu, who agreed: each sample is joined from small parts when the test runs, for example the word `it`, a dot and the word `skip`. The hook is unchanged. The samples are text in a string or in a file of a temporary repository, and they never run.
- No new package and no new action.

**What it does not catch** (it is a net, not a proof)
- A check that was made weaker without changing the count, for example a strict check turned into a loose one.
- Rows removed from a table of cases (`it.each`), or a change inside an inline snapshot.
- A change to a test script in `package.json`, a size or coverage file with a name that is not in the list, and the size limits inside a file that is not a setting file. (A deleted workflow file is now caught, see D-047.)
- A test or its text hidden in a way that the rough count does not see (for example inside a template literal). A person who reads the pull request would see it.

**What was checked**
- `actionlint`: no problems. Lint passes (165 files). Typecheck passes (15 of 15). `pnpm test` passes: 878 tests in 33 files (784 on `main`, plus 94 new). **`tests/` has no type-check in CI** (that was already so). I type-checked the new files with a temporary config, and it was clean. I did not run `test:db` or `test:workers`, because nothing they use changed.
- **94 new tests.** 45 for the rules (`test-change-rules.test.ts`), 30 that **run the real script** in small git repositories (`check-test-changes.test.ts`), and 19 that guard the workflow file (`test-change-workflow.test.ts`). No old test changed.
- **159 deliberate breaks** of the rules, the script and the workflow. In the first run 147 were caught and 12 got through. Nine were real gaps in my tests, and I added tests: a skip marker with `.each`, a `suite` marker, chained markers, a name that only ends in a test word, two words joined by a comment, a test file or setting file replaced by a link, a file that main changed after the branch point, a shortened head commit id, and a weak check of the label message. Two were code that could never matter (cleaning comments out of a line that must start with a key, and a filter for files of interest), and I removed that code. One reads more text than needed and gives the same result. After the fixes, **153 breaks matched the new code, 152 were caught at once and 1 got through** (the one that changes nothing). 6 break texts no longer apply, because the code they changed is gone.
- **Not checked:** a run on real GitHub (the event, the fetch of the pull request commits, the label list, the required check).

**Not done here**
- Making it a required check. That is a setting in GitHub that only Mridu can change.
- A check of who added a label.
- Catching a weaker check that keeps the same counts (that needs a person).

Open questions for Mridu:
1. **Please make this a required check** after it has run once on a pull request (steps in `docs/DEPLOYMENT.md`), and make sure the label `approved-test-change` exists.
2. **(Answered: yes, built as D-047.)** Should deleting a workflow file that runs the tests also need the label? That is a big way to weaken CI, but it was not on your list. I recommend yes, as a small later change.
3. **(Answered: yes, built as D-048.)** Should the `tests/` folder get a type-check in CI? Today no file in it is type-checked. I recommend yes, as a small separate piece.

## D-045: Safe file names in the migration check logs

**Date:** 2026-12-23
**Status:** Proposed. Mridu asked for "the safe file names change", which answers D-044, question 3. The rest is the agent's choice. **It has never run on real GitHub.**

**Why.** The two migration checks (the label check, D-043, and the edit check, D-044) print the names of the migration files in a pull request into the GitHub log. A person who writes a pull request chooses those names. A name can hold a new line or a control character. Then the name could add a fake line to the log, such as a line that starts with `::error::`, or it could hide text. The edit check already handled this. The label check printed names as they were.

**What changed.**
- One shared function, `shownName`, in `packages/db/src/migration-check.ts`. Both scripts use it, so the rule lives in one place. The edit check's own private copy is gone.
- A name made only of printable ASCII characters is shown as it is. Any other name is shown in quotes, and **every character that is not printable ASCII is written as a code** like `\u00e9`. The output is always plain ASCII.
- **This is stricter than before.** The edit check used `JSON.stringify`, which leaves the DEL character and characters like the right-to-left override (`U+202E`) as they are inside the quotes. A test I wrote for this piece found the DEL case. I changed the rule to write them as codes.
- **One old test changed on purpose.** In `check-migration-edits.test.ts`, the test for a name with an accented letter expected the letter to be shown as it is. It now expects `\u00e9`. The new output is stricter, not weaker. No other old test changed.
- No new package, no new action, no change to a workflow file.

**What was checked**
- 9 new tests: 7 for `shownName` (plain names, new line, other control characters, characters outside ASCII, characters outside the first plane, empty name, output is always printable ASCII), and 2 that run the real label check script on a name with a new line and a fake `::error::` line, and on a safe file with an accented name.
- **21 deliberate breaks** of the helper and the two scripts. 19 failed a test at once. 2 survived, both in the edit check, and both are breaks that change nothing: in those two places the path is the fixed text `packages/db/migrations/meta/_journal.json`, which is always plain.
- Lint passes (159 files). Typecheck passes (15 of 15). `pnpm test` passes: 784 tests in 30 files (775 on `main`, plus 9 new). I did not run `test:db` or `test:workers`, because nothing they use changed.
- **Not checked:** a real run on GitHub, and how GitHub shows the escaped names in the log.

Open question for Mridu:
1. **Do you want the same care in other places that print text from a pull request?** I found none in the other workflows (they print no names from the pull request), so I recommend no change now.

## D-044: The pull request check for edits to a migration that is already in main

**Date:** 2026-12-23
**Status:** Proposed. Mridu asked for "the migration edit check" and answered one question with my recommendation: **a label, `approved-migration-edit`, lets a pull request through.** The rest is the agent's choice. **It has never run on real GitHub.** It does nothing to stop a merge until Mridu makes it a required check (see `docs/DEPLOYMENT.md`, "The migration edit check"). It answers D-043, question 2. The label check (D-043) was merged while this was built, so the two checks now sit side by side in `main`.

**Why.** The live database runs a migration once. drizzle does not look at a file again after that. If someone changes a migration file that is already in `main`, the file and the database no longer agree, and nothing tells us. The fix for a wrong migration is a new migration.

**What it is.** A new workflow, `.github/workflows/migration-edit.yml`, with one job named **Migration edit check**. The script is `packages/db/src/check-migration-edits.ts`. It compares the pull request with the point where its branch left `main` (the merge base).
- A file in `packages/db/migrations` that exists at that point and is **changed, deleted, renamed or replaced by a link** is a problem. That covers the SQL files and the snapshots in `meta/`.
- A new file is never a problem.
- The list file `meta/_journal.json` may **grow at the end** and that is all. Every old entry must still be there, in the same place, unchanged, and the settings at the top must not change. The rule is a pure function, `journalProblems`, in `packages/db/src/migration-check.ts`.
- If there is a problem and the pull request has no `approved-migration-edit` label, the check fails. The message says to make a new migration instead, or to ask Mridu for the label.

**Choices I made**
- **"Already in main" means "in the base of the pull request".** It does not mean "has run on a database". A file that is in `main` but not applied yet is also locked. This is simpler, and a person with a real typo can use the label.
- **The same safe shape as the label check.** It runs on `pull_request_target`, so the workflow and the script come from `main` and a pull request cannot weaken them. It never runs anything from the pull request: it fetches the commits and reads files with `git show`. No secret, no install, read-only rights, only the `checkout` action, no path filter, four values from the event. Tests guard each rule. A change to this workflow only works after it is merged, so **this pull request is not checked by it.**
- **Two checks, two names, two labels.** The label check and this one are separate required checks. Each has its own label. Only Mridu adds either of them.
- **A file name from a pull request is shown safely.** A name with special characters is shown in quotes. A name inside the list file is shown only if it looks like a drizzle file name. So text from a pull request cannot add lines to a log.
- **Renames are not followed.** A rename shows as a deleted file and a new file. The deleted one is the problem.
- **I removed one line of my own that could never run** (a second check of the merge base output). `git merge-base` always prints a commit id or fails.
- **No new package and no new action.**

**What was checked**
- `actionlint`: no problems. Lint passes (159 files). Typecheck passes (15 of 15). `pnpm test` passes after `main` was merged in: 775 tests in 30 files (718 on `main`, plus the 57 new tests below). I did not run `test:db` or `test:workers` again, because nothing that they use changed.
- **57 new tests.** 26 for the script (`packages/db/src/check-migration-edits.test.ts`) build small git repositories and **run the real script**: a new migration with its snapshot and a longer list passes; a changed, deleted, renamed or linked file, a changed or removed entry, a changed top setting, broken JSON and a deleted list file each fail; the label lets them through; `main` moving on is not blamed on the pull request; a file that both sides changed is; an odd file name is shown in quotes; the file contents are never printed; bad values and bad commits fail with code 2. 12 for the list rule (`migration-check.test.ts`). 19 guard the workflow file (`tests/deploy/migration-edit-workflow.test.ts`).
- **85 deliberate breaks** of the workflow, the script and the list rule. 82 failed a test at once and 3 survived. One was a real gap (a file replaced by a link), and I added a test. One was a line that could never run, and I removed it. One was a change that no run can see (running git through a shell, when no value that is passed can hold a shell character). I added a test that reads the script for the rule. After that, all the remaining 84 breaks failed a test.
- No old test was changed.
- **Not checked:** a run on real GitHub (the event, the fetch of the pull request commits, the label list, the required check), and a pull request that adds a migration with `drizzle-kit generate` end to end.

**Not done here**
- Making it a required check. That is a setting in GitHub that only Mridu can change.
- The same safe printing of file names in the label check script (question 3). That is a small change to a merged file, so I left it out of this piece.
- A check of who added a label (Mridu chose not to, for the other label).

Open questions for Mridu:
1. **Please make this a required check** after it has run once on a pull request (steps in `docs/DEPLOYMENT.md`), and make sure the label `approved-migration-edit` exists.
2. **(Answered: yes, built as D-046.)** Do you want the same check for the `approved-test-change` label? `CLAUDE.md` names it. I recommend yes, later. It is harder, because it must find the changed tests.
3. **(Answered: yes, built as D-045.)** Should the label check script show odd file names in quotes too?

## D-043: The pull request check for the `destructive-migration` label

**Date:** 2026-12-23
**Status:** Proposed. Mridu asked for "the label check" and answered one question with my recommendation: **the check only looks that the label is there. It does not check who added it.** The rest is the agent's choice. **It has never run on real GitHub.** It does nothing to stop a merge until Mridu makes it a required check (see `docs/DEPLOYMENT.md`, "The migration label check"). This answers D-042, question 2.

**What it is.** A new workflow, `.github/workflows/migration-label.yml`, with one job named **Migration label check**. It looks at the migration SQL files that a pull request adds or changes. If one matches the data-deleting rule of D-042 and the pull request has no `destructive-migration` label, it fails. The script is `packages/db/src/check-migration-label.ts`. It uses `findDestructive`, the same function as the database job, so the two cannot disagree.

**Choices I made**
- **It runs on `pull_request_target`, not `pull_request`.** So the workflow and the script come from `main`. A pull request cannot weaken the check that judges it. That mode has more rights than a normal pull request job, so the job is built so that it **never runs anything from the pull request**: it fetches the commits and reads the files with `git show`. It has no install step, no secret, read-only rights, and only the `checkout` action. A test makes sure of each of these. A cost: a change to this workflow only works after it is merged, so **this pull request is not checked by the new check.**
- **Values from the pull request go through environment variables.** Only four values are used (the number, the two commit ids and the label list). No title, branch name or text that a person types. The script checks each one again before it uses it, and runs `git` with no shell.
- **No path filter.** A required check that is skipped on some pull requests stays pending, and those pull requests can never be merged. With no filter, it passes in a few seconds when no migration changed.
- **It compares with the merge base** (`base...head`), so a file that only `main` changed is not blamed on the pull request. A test covers it.
- **Only added and changed files are read.** A deleted file has no SQL left to run.
- **The label name is in one place** (`LABEL` in the workflow), and a test makes sure.
- **No new package and no new action.** It needs no install: Node runs the TypeScript script directly (Node 22.18 or newer, as for the database job).

**What was checked**
- `actionlint`: no problems. Lint, typecheck and all the tests pass (see the session log for the numbers).
- **17 tests for the script** (`packages/db/src/check-migration-label.test.ts`). They build small git repositories and **run the real script**: no migration changed, a safe migration, a data-deleting one with and without the label, a changed old file, several files, a deleted file, SQL outside the migrations folder, a file name with spaces, main moving on, a value that is not allowed, a commit that does not exist. They also check that the SQL is never printed.
- **18 tests for the workflow** (`tests/deploy/migration-label-workflow.test.ts`): the trigger and the label events, no filter, read-only rights, no secret, main is checked out and never the pull request, no install, one command, the four values only, the label name in one place, the order of the steps.
- **60 deliberate breaks** of the workflow and the script. At first 56 failed a test at once, and 4 survived or did not match. Those showed 3 real gaps (the compare with the merge base, other files in the migrations folder, and `.sql` files elsewhere in `packages/db`). I added a test for each, and I fixed the text of the 4th break. After that **all 60 failed a test**.
- No old test was changed.
- **Not checked:** a run on real GitHub (the `pull_request_target` event, the fetch of the pull request commits, the label list in the event, and the required check).

**Not done here**
- Making it a required check. That is a setting in GitHub that only Mridu can change.
- A check of who added the label (Mridu chose not to).
- A check for a migration file that was edited after it ran, or deleted.
- The same kind of label check for `approved-test-change`.

Open questions for Mridu:
1. **Please make this a required check** after it has run once on a pull request (steps in `docs/DEPLOYMENT.md`).
2. **(Answered: yes, built as D-044.)** Do you want a check that stops a change to a migration file that already ran? drizzle does not notice such a change, so the live database and the file would no longer agree. I recommend yes, as a small later piece.
3. **(Answered: yes, built as D-046.)** Do you want the same check for the `approved-test-change` label? `CLAUDE.md` names it. I recommend yes, later, because it is a harder check (it must find changed tests).

## D-042: The CI job that updates the live database

**Date:** 2026-12-23
**Status:** Proposed. Mridu asked for "production database job" as the next piece and answered two questions with my recommendations: **the job waits for Mridu's approval**, and **a migration that deletes or changes data stops the job, and only a manual start can allow it.** The rest is the agent's choice. **It has never run against a real database or a real GitHub.** It needs setup that only Mridu can do (see `docs/DEPLOYMENT.md`, "Updating the live database").

**What it is.** A new workflow, `.github/workflows/database.yml`, with two jobs.
- `review`: no secret, no environment. It writes the SQL of the migration files that changed in the push to the run summary, so the person who approves can read it.
- `migrate`: after `review`, from `main` only, and only when the variable `DATABASE_ENABLED` is `true`. It uses the environment `database-production`, which has Mridu as a required reviewer, so it **waits for approval**. It lists the pending migrations, applies them, and fails if any is still pending.

It starts after a push to `main` that changes `packages/db/migrations`, or by hand (`workflow_dispatch`). It never runs on a pull request. The only secret is `DATABASE_URL`, and only four steps get it (not the install step).

**Choices I made**
- **Two new scripts.** `pnpm db:pending` (in `packages/db/src/pending-migrations.ts`) lists the migrations the database has not run, the same way drizzle decides (the newest time in `drizzle.__drizzle_migrations`). It prints only file names, never the address, and exits 0 (fine), 1 (refused) or 2 (could not check). `pnpm db:migrate:production` is the same drizzle command as the local one, but it does **not** read `.dev.vars`, so a file on a laptop can never point it at another database. The logic is in a small module, `packages/db/src/migration-check.ts`.
- **What counts as data-deleting.** `DROP`, `TRUNCATE`, `DELETE FROM`, `RENAME` and a change of a column type. Comments, quoted text and quoted names are removed before the check. `ON DELETE` in a foreign key does not match. The list is wide on purpose: a wrong match only stops the job. All 13 migrations that exist pass it (a test checks this, so the first run is not stopped).
- **Why the stop is in the job and not a label check.** `CLAUDE.md` says destructive SQL needs the `destructive-migration` label. No pull request check for that label existed yet (it was built after this, in D-043). So this job is a second stop. It reads the database to know what is pending, so it also catches a file from an earlier push that was never applied. A manual start has a box, `allow_destructive`, which is off by default. Only that box adds `--allow-destructive`.
- **All pending migrations run in one transaction.** I checked this: a wrong migration at the end of the list made `drizzle-kit` exit with code 1, and the whole list stayed pending (nothing was kept).
- **The final check.** After the update, `pnpm db:pending --expect-none` fails if anything is still pending. It guards against a silent fault in the update step.
- **The Workers deploy does not wait for this job.** See question 1.
- **No new package and no new action.** It uses `postgres` and `drizzle-kit` (already in `packages/db`) and the same three first-party actions as the other workflows.

**What was checked**
- **A full rehearsal on a throwaway Postgres:** on an empty database it listed 13 pending, applied them, listed 0, and a second update did nothing. Without `DATABASE_URL`, the update fails.
- `actionlint`: no problems. Lint, typecheck (15 of 15), `pnpm test` (683 passed), `pnpm test:db` (343 passed), the Workers tests (79 passed), `pnpm db:check`: all clean.
- **67 new tests.** `packages/db/src/migration-check.test.ts` has 25: the rules, the comments, the quotes, and every existing migration. `packages/db/src/pending-migrations.db.test.ts` has 10: it **runs the real script** against a real database (up to date, a new safe migration, a new data-deleting one with and without the flag, the strict check, an empty database, no address, no connection, a missing file, a missing list). `tests/deploy/database-workflow.test.ts` has 32: when it runs, who approves, where the address goes, the order of the steps, and it **runs the review step's script** in a small git repository.
- **67 deliberate breaks** of the workflow, the scripts and the code. 63 failed a test at once. 4 survived: 3 showed real gaps (the review step showing files that it should not show, the missing full history for the compare, and a migration file that is listed but missing). I added a test for each, and all three now fail. The fourth is a change that gives the same result (it removes the new line with a comment), so no test can tell the difference.
- No old test was changed.
- **Not checked:** a run on real GitHub (the environment, the approval, the summary), and a real Neon database (cold start, the direct address).

**Not done here**
- A check on pull requests for the `destructive-migration` label. (Built after this, in D-043.)
- Anything that backs up the database before an update.
- A separate database user for the Workers.

Open questions for Mridu:
1. **When one pull request has both a migration and the code that uses it, which goes first?** I recommend two pull requests: the migration first, and the code after the job is green. It is a rule in `docs/DEPLOYMENT.md` and nothing enforces it. The other way is to make the Workers deploy wait for this job, but then every deploy would wait for you too.
2. **Do you want a pull request check for the `destructive-migration` label?** I recommend yes, as the next small piece. **Answered by Mridu: "Build the label check". Built in D-043.**
3. **Should the Workers use a database user with fewer rights than the one that changes tables?** I recommend yes, before real customers. It needs a second Hyperdrive config.
4. **Which database host?** The doc assumes Neon (an open decision in `CLAUDE.md`). The direct connection string is needed, not the pooled one.

## D-041: The Hyperdrive binding, with a placeholder ID

**Date:** 2026-12-23
**Status:** Proposed. Mridu asked for "Hyperdrive binding" as the next piece. I asked how to handle the ID that Cloudflare gives, and Mridu chose my recommendation: **build it now with a placeholder, and replace it later.** That settles D-032, question 1. **The real ID does not exist yet.** Mridu must make the Hyperdrive config in Cloudflare.

**What it is.** The `api` and `pipeline` Workers get a `hyperdrive` binding named `HYPERDRIVE` in their `wrangler.jsonc`. The `edge` Worker gets none, because it only fills a queue and never reads the database. Both Workers use one Hyperdrive config, so they have the same ID. The ID is `00000000000000000000000000000000` (the placeholder) until Mridu makes the real config.

**Why a fake ID is safe here.** D-032 worried that a made-up ID is a fake value in the config. So the deploy job (D-040) has a new first step, **"Stop if a database ID is still the placeholder"**. While an all-zero ID is in either file, the deploy stops before it installs or sends anything. This keeps the three Workers from ending up on different versions. `DEPLOY_ENABLED` also stays off until the setup is done.

**Choices I made**
- **`localConnectionString` is in both bindings.** I found that without it the Workers test runner refuses to start once a binding is in the config, and `wrangler dev` would refuse too. The value is the made-up local address from `compose.yaml` and CI (`altsend` on `localhost:5432`). Cloudflare's docs describe this field as the address for local development. A test makes sure that nothing else is ever written there.
- **The tests still use `DATABASE_URL`.** I checked this on a database at port 5433, where nothing listens at 5432: all 79 Workers tests passed. So the test configs still decide which database a test uses.
- **Cost: the tests' own "DATABASE_URL is not set" message can no longer run.** The binding now always exists, so a test with a real database that has no `DATABASE_URL` fails at the connection ("connection attempt failed"). It still fails, so nothing passes by mistake. To keep the advice, the two `vitest.config.ts` files now print the same message as a warning. The old check stays in four test files. It is now dead code. I did not delete it. I only changed comments and the warning, and no test logic.
- **Two code comments** that said the binding was "not in `wrangler.jsonc`" were changed. The Workers still check for a missing binding, as before.

**What was checked**
- A dry run of the `api` and `pipeline` Workers builds, and each shows `env.HYPERDRIVE` as a Hyperdrive config. Typecheck and lint are clean.
- `tests/deploy/deploy-workflow.test.ts` has 15 new tests (43 in all): the new step is first and needs no login; **the step's script is run on sample config files** (placeholder in `api`, in `pipeline`, in both: it stops; real IDs, or an ID that only starts with zeros: it passes); one binding named `HYPERDRIVE` in `api` and `pipeline`; an ID in the shape Cloudflare uses; the same ID in both; only the local address; none in `edge`.
- 18 deliberate breaks (pattern one zero short, one config skipped, `exit 0`, an inverted check, a login on the step, the step after the install, a renamed or doubled binding, a remote address, a binding in `edge`, and more). All 18 failed a test. None survived.
- `pnpm test`: 626 passed. The Workers tests with a real throwaway database: 79 passed. I stopped that database. Without `DATABASE_URL`, the warning shows and the database test fails, as it should. `actionlint`: no problems.
- **Not checked:** a real deploy, and a real Hyperdrive config. I cannot see whether query caching is off. That is a setting in Cloudflare, so `docs/DEPLOYMENT.md` says to check it there.

**Not done here**
- The real Hyperdrive config and its ID. It needs the database address and password, so only Mridu should make it.
- Changing the production database from CI.
- The public address of `edge` and `api`.

Open questions for Mridu:
1. **Please make the Hyperdrive config with query caching OFF and send me its ID.** The steps are in `docs/DEPLOYMENT.md`, step 5. I will replace the zeros in both files in a small pull request. You can also do that yourself.
2. **Which piece is next?** I recommend the job that changes the production database from CI, with its own approval. After that, the domains for `api` and `edge`.

## D-040: The CI job that deploys the Workers

**Date:** 2026-12-23
**Status:** Proposed. Mridu asked for "Workers deploy job" as the next piece and answered two questions with my recommendations: deploy right after a merge, and keep the production database out of this job. The rest is the agent's choice. **Only the `build` job has run anywhere. `deploy` has never run.** It needs setup that only Mridu can do (see `docs/DEPLOYMENT.md`).

**What it is.** One workflow, `.github/workflows/deploy.yml`. It runs when a change touches `apps/`, `packages/` or the lockfile.
1. **`build`**: builds the three Workers without sending them anywhere (`wrangler deploy --dry-run`). No secret, no account. Every pull request and every push to `main`. Never switched off.
2. **`deploy`**: only on a push to `main`. Sends the Workers to Cloudflare one at a time: `pipeline`, `edge`, `api`. It runs once at a time and is never cancelled once started.

**Mridu's two answers**
- **Deploy right after the merge, with no approve button.** This matches the branch rules in `CLAUDE.md` ("CI deploys after a merge"). Mridu reads and merges every pull request, so the merge is the approval. The infra job (D-039) is different on purpose: it changes AWS and waits for a person.
- **The production database is a separate piece.** This job never runs migrations. It would need the real database password in GitHub and its own approval for dangerous changes.

**Choices I made**
- **No new helper and no new package.** The job runs `pnpm exec wrangler deploy`. Wrangler is already approved and pinned in the lockfile, so the version that runs is the one we tested. I did not use Cloudflare's own GitHub action.
- **`deploy` stays off until the repository variable `DEPLOY_ENABLED` is `true`.** Without it, every merge would fail until Mridu finishes the setup. `build` is never switched off.
- **The Cloudflare login goes only on the steps that need it.** It is on the check of the settings and on the three deploy steps. It is not on the whole job, and not on the install step, because installing runs code from other people's packages.
- **The environment `cloudflare-production` holds the login and has no reviewer.** It only lets the `main` branch use it, so a pull request can never use the token.
- **The order is pipeline, edge, api.** The pipeline Worker reads the queues. The Workers that fill the queues come after it. If one step fails, the next ones do not run, and those Workers keep their old version.
- **All three Workers get `"workers_dev": false` and `"preview_urls": false`.** I found that without these lines Cloudflare gives a Worker with no route a public `workers.dev` address at its first deploy. The pipeline Worker has nothing to serve. For `edge` and `api`, nobody has chosen the real address yet (D-038, question 2), so they stay closed. A later pull request adds a `routes` entry when the domain is chosen.
- **All three Workers get `"keep_vars": true`.** I found that without it, a deploy removes every plain setting that was typed in by hand in Cloudflare and is not written in the config file. The real numbers and keys are typed in by hand, so every deploy would have broken the Workers. Secrets are never removed by a deploy. The cost: a setting that someone deletes from a config file stays in Cloudflare until it is removed there by hand.
- **I did not use `secrets.required`.** It would make a deploy fail early when a secret is missing, which is nice. But Cloudflare says it also changes how `wrangler types` finds the names of the settings, and that could break the typecheck. It is a possible later change.
- **The new test folder `tests/deploy/`** is added to the repo map in `CLAUDE.md`.

**What was checked**
- A dry run of each of the three Workers builds here (before and after the config changes). The workflow linter `actionlint` finds no problems.
- `tests/deploy/deploy-workflow.test.ts`: 28 tests. 25 read the workflow as text and check the safety rules: deploy only on a push, only with the switch, only once at a time, only after the build; exactly three deploy commands in the right order; no secret or environment in `build`; the login only on four steps and never on the install step; the token only from secrets and never written in the file; no new action; no `continue-on-error`; no database, no secret, rollback or remote command; the path filters. Three more read the three configs.
- **44 deliberate breaks** (38 of the workflow, 6 of the configs). All 44 failed a test. None survived.
- The Workers tests with a real database: 79 passed, after the config changes. `pnpm test`: 611 passed. No old test changed.
- **Not checked:** a run in GitHub (`build` runs first on the pull request that adds this file), and a real deploy to Cloudflare. The token rights are a first draft. The tests read text. They do not prove that GitHub runs the file as I expect.

**Not done here**
- The setup by hand: the Cloudflare resources, the token, the GitHub environment and the Worker settings. See `docs/DEPLOYMENT.md`.
- Changing the production database from CI.
- The address of `edge` and `api`.
- An alert when a deploy fails.

Open questions for Mridu:
1. **Is "deploy right after the merge, no button" still right once real customers use it?** I recommend yes for the beta. An approval environment can be added later by adding a reviewer in GitHub. No code change is needed.
2. **Which domains do you want for the `api` and `edge` Workers?** Both stay closed until you choose. This is the same question as D-038, question 2.
3. **Should the next piece be the Hyperdrive binding?** Answered: yes. Mridu chose it, and it is built (D-041). The real ID is still to come.

## D-039: The CI job for `infra/`: check, plan, and apply with approval

**Date:** 2026-12-23
**Status:** Proposed. Mridu asked for "CI job for infra" as the next piece and then answered three questions with my recommendations: add two official helpers, a short-lived AWS login, and apply only after approval. The rest of the design is the agent's. **Only the `check` job has run anywhere. `plan` and `apply` have never run.** They need setup that only Mridu can do (see `docs/DEPLOYMENT.md`).

**What it is.** One workflow, `.github/workflows/infra.yml`. It runs when a change touches `infra/`.
1. **`check`**: `tofu fmt`, `validate` and `test`. It needs no secret and no account. It runs on every infra pull request and every push to `main` that touches `infra/`.
2. **`plan`**: shows what would change in AWS, in the job summary. Read-only AWS role, read-only R2 key, no state lock (a read-only key cannot lock, and a plan changes nothing).
3. **`apply`**: only on a push to `main`. It uses the `infra-production` GitHub environment, which has a required reviewer, so **the job waits until Mridu approves**. It runs once at a time and is never cancelled once started. It uses the read-and-write R2 key and the apply AWS role, with the state lock on.

**Mridu's three answers**
- **Two new helpers** (GitHub Actions): `opentofu/setup-opentofu` v2.0.2 and `aws-actions/configure-aws-credentials` v6.3.3. Both are official. I pinned each to a **full commit**, not a tag, because these jobs can hold AWS rights. I checked that the inputs I use exist at those commits (`tofu_version`, `tofu_wrapper`, `role-to-assume`, `aws-region`).
- **A short-lived AWS login.** GitHub proves who it is to AWS (OpenID Connect), and AWS gives a login for about an hour. There is no AWS key in GitHub. There are two roles. The trust policy of each names one GitHub environment, so only a job that runs in `infra-plan` can use the plan role, and only an approved `infra-production` job can use the apply role.
- **Apply waits for approval.**

**Choices I made**
- **`plan` and `apply` stay off until the repository variable `INFRA_ENABLED` is `true`.** Without this switch, every pull request that touches `infra/` would fail until Mridu finishes the setup, including the pull request that adds this file. `check` is never switched off.
- **The R2 keys go into `backend.hcl`, which the job writes at run time, and not into `AWS_ACCESS_KEY_ID`.** The AWS provider reads that variable too, and it must keep the short-lived AWS login. The file is made on the runner with mode 600 and is deleted with the runner. The job stops with a clear message if a setting is empty.
- **The apply plans again inside the apply.** It does not apply the plan that the `plan` job showed. A saved plan file holds the sensitive values in plain text, and a plan file in an artifact would give the key to anyone who can read the repository. The cost: if AWS changed between the merge and the approval, the apply can differ from the plan you read. The workflow says so in a comment, and `docs/DEPLOYMENT.md` says so.
- **All names and values come from GitHub variables and secrets.** No account ID, role ARN, bucket, region or domain is in the repo.
- **The new page `docs/DEPLOYMENT.md`** has every step that you must do by hand, with the trust policies and a first draft of the role permissions.

**What was checked**
- `actionlint` (the workflow linter): no problems, also for `ci.yml`.
- I ran the "write the backend file" step on this machine with made-up values: OpenTofu accepts the file it makes (it stopped only at the network step), the file has mode 600, and an empty setting stops with a clear message.
- `infra/workflow.test.ts`: 22 tests that read the workflow as text and check the safety rules: apply only on a push, only with the approval environment, only once at a time, only after the plan, never in `check` or `plan`; the plan environment never mixes with the production one; no secret or AWS login in `check`; the identity token only in `plan` and `apply`; read-only repository access; no role ARN in the file; no R2 key in an AWS variable; the helpers pinned to a commit; no `continue-on-error`; no printed secret; the backend file closed to others; the triggers. `pnpm test` runs them in CI.
- 34 deliberate breaks of the workflow. All 34 failed a test. None survived.
- No old test changed.
- **Not checked:** a run in GitHub. `check` will run for the first time on the pull request that adds this file. `plan` and `apply` cannot run until Mridu does the setup. The role permissions in `docs/DEPLOYMENT.md` are a first draft that I could not test. The tests read text. They do not prove that GitHub runs the file as I expect.

**Not done here**
- The setup by hand: the R2 bucket and keys, the AWS identity provider and roles, the two GitHub environments, the secrets and variables. See `docs/DEPLOYMENT.md`.
- A CI job that deploys the Workers. `docs/DEPLOYMENT.md` says so.
- An alert when the apply fails or when the dead-letter queue is not empty.

Open questions for Mridu:
1. **Is "required reviewer = Mridu only" right for the apply?** I recommend yes for now. A second person can be added later in GitHub.
2. **Should the next piece be the deploy job for the Workers?** Answered: yes. Mridu chose it, and it is built (D-040).
3. **Do you want to do the setup in `docs/DEPLOYMENT.md` now?** Until you do, `plan` and `apply` do nothing, and no AWS change can happen.

## D-038: The AWS setup for SES events, in OpenTofu

**Date:** 2026-12-23
**Status:** Proposed. Mridu said "Yes, build the infra setup" after D-037. The design is the agent's. **Nothing was applied, and a real plan was never run against AWS** (see "What was checked"). Question 1 (the state) was settled by Mridu on 2026-12-23: a private R2 bucket. Please review the rest once.

**What it builds** (`infra/`):
1. An SES **configuration set**. Every email we send already names it (the pipeline Worker setting `SES_CONFIGURATION_SET` is required).
2. An SES **event destination** on that set. It sends only `DELIVERY`, `BOUNCE` and `COMPLAINT` to the **default event bus**. These are the three events the edge Worker uses (D-037). Sends, opens, clicks and the rest are not sent at all, so they cost nothing and make no noise.
3. An EventBridge **rule** on the default bus. It matches `source: aws.ses` and three detail types: `Email Delivered`, `Email Bounced`, `Email Complaint Received`.
4. An EventBridge **connection** with the key in the header `x-api-key`, and an **API destination** that sends a `POST` to the edge Worker address.
5. A **role** that lets EventBridge call that one API destination, and nothing else.
6. A **dead-letter queue** (SQS, encrypted, 14 days) for events that EventBridge could not deliver. Without it, EventBridge drops an event after its retries (24 hours or 185 tries, whichever comes first). A dropped bounce or complaint means we keep mailing a bad address. The queue accepts messages only from our rule.

**Values.** Five variables, none with a default: `aws_region`, `configuration_set_name`, `name_prefix`, `ses_events_url` (must be `https://` with a path) and `ses_events_secret` (sensitive, at least 32 characters). No domain, region or key is in the repo.

**Choices I made**
- **No filter on the message ID tag in the rule.** If our tag does not come back in the events (the open fact in D-037), a filter would hide every event on the AWS side, with no sign. Without it, the Worker answers "ignored" and counts it, so we see the problem.
- **The default retry numbers.** I did not set my own.
- **One configuration set for all customers** for now.
- **The provider version is pinned** (`hashicorp/aws` 6.75.0) and the lock file holds checksums for Linux, Mac and Windows.

**What was checked**
- `tofu fmt` and `tofu validate`: clean.
- `tofu test`: 14 tests with a fake AWS provider. They check the event types, the rule pattern, the header name, the method, the address, the role and queue policies, the dead-letter queue, the names, and that the key is marked secret. Bad values (an `http://` address, an address with no path, a short key) are refused.
- 33 deliberate breaks of the setup. All 33 failed a test. None survived.
- **Not checked:** a real plan or apply. There is no AWS account here, and the guard blocks apply by design. The fake provider does not know AWS rules, so a wrong value that only AWS refuses would pass. Two facts I could not confirm from the AWS pages I could read: (1) the exact SES event type names `DELIVERY`, `BOUNCE`, `COMPLAINT` (they come from the provider, which checks them at plan time), and (2) that an API key set on a connection is sent as a header with the name we give. A real plan, and later one real test email, settle both. The pages did confirm that SES sends to the default bus, and the exact policy the dead-letter queue needs.

**The state (added 2026-12-23, settled by Mridu).** OpenTofu keeps its state in a **private Cloudflare R2 bucket**, not in AWS. I first suggested an S3 bucket. Mridu asked why, because the app runs on Cloudflare and AWS holds only SES and EventBridge. Mridu chose R2. R2 speaks the S3 protocol, so `infra/versions.tf` uses OpenTofu's S3 backend with the R2 settings.
- **Locking.** `use_lockfile = true` locks the state while a run is going. R2 supports the write that this needs ("create only if it does not exist yet") and says that two writes at once cannot both win (Cloudflare docs, R2 conditional operations and consistency). OpenTofu 1.10 is the first version with this setting, so `required_version` is now `>= 1.10.0`.
- **What is in the repo.** Only the fixed R2 settings: region `auto`, path style, and six checks that OpenTofu must skip because they are AWS-only. The bucket name, the state key and the endpoint (it holds the Cloudflare account ID) come from `infra/backend.hcl`, which git does not track. `infra/backend.hcl.example` shows the shape with made-up values. The R2 keys come from the `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` environment variables.
- **`encrypt` is not set.** R2 encrypts every object at rest. I did not check that R2 takes the `encrypt` header, so I left it out. A test checks that it stays out.
- **The state holds our EventBridge key.** Make the bucket private, and make the R2 key bucket-scoped. Cloudflare suggests two keys: read and write for the apply job only, and read-only for plans on pull requests. The read-only key cannot lock, so those plans run with `-lock=false`. A plan changes nothing, so this is safe.
- **Someone makes the bucket once, by hand,** in the Cloudflare dashboard. This piece did not create it.
- **A typo can turn the lock off, and OpenTofu says nothing.** I checked this with a small fake S3 server on my machine. With `use_lockfile = true`, OpenTofu writes a lock file with `If-None-Match: *` and deletes it after. With the name misspelled, it takes no lock and gives no error. So `infra/backend.test.ts` checks every setting of the block by exact name and value. It runs with `pnpm test`. 12 deliberate breaks of the block, all caught.
- **Not checked:** a real R2 bucket. I have no Cloudflare keys here. The fake server is not R2. The settings come from Cloudflare's own page on keeping Terraform state in R2.
- **A small risk:** if Cloudflare is down, we cannot change the AWS setup until it is back. Sending email and the apps are not affected.

**Not done here**
- **The CI job** that runs a plan on a pull request and an apply after a merge, and the AWS login it needs. `.github/workflows` was not touched. The new checks do not run in CI yet.
- **The edge Worker's public address.** `ses_events_url` needs a domain or route on Cloudflare. This is question 2.
- The SES account itself, the verified domains, the alarm for the dead-letter queue, and the bounce and complaint alarms in AWS.

Open questions for Mridu:
1. **Settled: a private R2 bucket in Cloudflare** (see "The state").
2. **What public address should the edge Worker have?** For example an `edge.` name under our own domain. I need one real address for `ses_events_url`. I recommend a Cloudflare custom domain on the edge Worker, set in `wrangler.jsonc` by a later piece.
3. **Should the next piece be the CI job** for the plan and the apply? I recommend yes. It needs two sets of secrets: an AWS login (I recommend a login with no stored AWS key) and the two R2 keys.

## D-037: The SES event path: the edge Worker, a queue, and the pipeline Worker

**Date:** 2026-12-23
**Status:** Proposed. Mridu picked "SES news Worker (Recommended)" as the next piece. The design is the agent's. Please review once. Four questions are open at the end, and one fact needs a real SES test (see "What I could not confirm").

**The path.** SES → EventBridge → the **edge Worker** (`POST /ses-events`) → the queue `altsend-ses-events` → the **pipeline Worker** → Postgres. The edge Worker checks the news, puts one small job on the queue, and answers at once. It never waits for the database (CLAUDE.md: "verified, queued and answered at once"). The pipeline Worker saves each job with `recordEmailEvent` (D-012). That saving already suppresses an address after a hard bounce or a complaint and moves the message status up.

**The edge Worker (`apps/edge`).** In this order:
1. The method must be `POST`, or it answers 405.
2. The key must be right, or it answers 401. EventBridge sends the key in the `x-api-key` header. The Worker hashes both keys and compares them in a way that does not stop at the first different byte. It checks the key **before** it reads the body.
3. It reads the body with a size limit (`SES_EVENTS_MAX_BYTES`), counted as the bytes arrive, so a body that lies about its size is stopped too. Too large is 413.
4. It reads the news with Zod. News it cannot read is 400. A 400 shows up in the EventBridge delivery metrics, so a change in the SES format is seen and not lost without a sign.
5. It puts one job on the queue. If the queue is down it answers 503, and EventBridge sends the news again.

**What "verified" means here.** EventBridge cannot sign a request. So "verified" is a long random key in a header, over HTTPS, kept as a Worker secret. Anyone who has the key can send false news, for example a false bounce for a message ID that they know. Message IDs are 24 random characters, so they cannot be guessed, but the key must be kept secret and changed if it leaks. This is question 3.

**What is queued.** Four fields: our message ID, the type, a key, and the time. Never an address, a subject, a body, or any text from SES. A test checks that an address in the event does not reach the queue. The job shape and its checker (`SesEventJob`, `parseSesEventJob`) are in `packages/core`, so the two Workers cannot disagree. The edge tests check that its jobs pass the checker.

**What each SES event becomes.**
- `Delivery` → `delivered`.
- `Complaint` → `complaint`.
- `Bounce` with `bounceType` `Permanent` → `hard_bounce` (suppresses the address).
- `Bounce` with `Transient` → `soft_bounce` (does not suppress, D-012).
- `Bounce` with `Undetermined` → `soft_bounce`. I chose this because a block on an address needs a clear reason. This is question 1.
- Anything else (`Send`, `Open`, `Click`, `Subscription`) is answered 200 and dropped. (`Reject` and `DeliveryDelay` were dropped here too, until D-055. `Rendering Failure` is still dropped.) Opens and clicks need their own rule (D-012 question 3).
- Mail that has no `message_id` tag, or an ID that is not valid, is answered 200 and dropped. It was not sent by us.

**The key of an event.** `recordEmailEvent` saves the same key once. I use `ses:<type>:<our message ID>`, and not the EventBridge ID, because I could not confirm that EventBridge keeps the same ID when it sends the same news again. With this key, a repeat is one event whatever ID it carries. The cost: a second complaint for the same message is not saved. It would add nothing, because the address is already suppressed.

**The time of an event.** The `time` of the EventBridge event, not the time inside the SES body.

**The pipeline Worker (`apps/pipeline`).**
- One Worker reads both queues. It tells them apart by the name in the setting `SES_EVENTS_QUEUE_NAME` (a `vars` entry in `wrangler.jsonc`). A batch is SES news only when the setting is a real name and the batch has exactly that name. An empty setting never matches. I found this one the hard way: with both empty, the first version sent every transactional batch down the SES path, and 9 old tests failed. Now a test covers it.
- The SES path needs only the database. A missing SES setting cannot hold back a bounce or a complaint.
- A job that is saved, or that was saved before, is acknowledged. A job that is not valid, or for a message we do not know, is acknowledged and dropped, and counted. An unexpected error (the database is down) is retried with the queue's own settings, then goes to the dead-letter queue. Saving is safe to repeat.
- `recordEmailEventByMessageId` in `packages/core` finds the account from the message ID, then calls `recordEmailEvent`, which checks again that the message is in that account. SES gives us only our message ID, so this is the **one read of a message that is not scoped by account**. It is safe because the ID is unique across all accounts, the answer stays inside the function, and nothing in the event chooses the account. The other way (a second tag with the account ID on every email) would change the send path, and I did not want that in this piece.
- The log lines hold counts only.

**Packages.** None new. `apps/edge` now uses Zod 4.6.7, Wrangler 4.176.2 and `@cloudflare/vitest-plugin` 1.13.2. These are the same packages and versions you approved for `apps/api`. The lockfile changes only by the new `apps/edge` entry. The edge bundle is 778 KiB (122 KiB compressed). Most of it is Zod. The core and database code are not in it.

**What I could not confirm.** I read the AWS pages for the SES events. They show the EventBridge envelope and the field names `eventType`, `bounceType` and `bounce.timestamp`. They do **not** show a full EventBridge example for a delivery, a bounce or a complaint, and they do **not** say whether a tag set with `EmailTags` comes back in `detail.mail.tags` under the same name. My test events are made up from the documented fields. If the tag does not come back, the Worker drops every event as "no message ID", and no bounce would be saved. That is the most important thing to check. Please send one real test email from the SES sandbox with the configuration set, let EventBridge deliver one event, and compare it with the test events. The Worker counts "ignored: no_message_id" in its log, so the problem would show.

**Tests.**
- Core: 37 plain tests for the job checker, 7 database tests for the lookup.
- Edge: 82 plain tests (67 for the handler: every answer code, the key, the size limit and its exact boundary, every event type, every shape that is not valid, the queue down, and that no address is queued; and 15 for the settings) and 9 tests in the real Cloudflare runtime for the Worker itself (the path, the settings, the queue).
- Pipeline: 19 plain tests for the consumer and 13 tests in the real runtime with a real Postgres: a delivery, a hard bounce, a complaint and a soft bounce saved through the queue, a repeat, a late delivery after a bounce, an unknown message, a body that is not a job, the activity row, and the routing of both queues.
- 49 deliberate breaks of the new code. All 49 failed a test at once. None survived.
- No old test changed.

**Not done here.**
- The EventBridge rule, its connection and API destination, the SES configuration set and its event destination, and the route or domain of the edge Worker. These belong in `infra/` (OpenTofu), which is not started. The two settings `SES_EVENTS_SECRET` and `SES_EVENTS_MAX_BYTES` are not in `wrangler.jsonc` on purpose.
- The 5-minute check that pauses a stream after too many bounces or complaints (`checkAutoPause` exists, the job that calls it does not).
- `Reject`, `Rendering Failure` and `DeliveryDelay`. A message that SES rejects stays `sent`. A person cannot see why. (`Reject` and `DeliveryDelay` are built in D-055. `Rendering Failure` is not needed: we use no SES templates.)
- An alert for the dead-letter queue.
- A test that sends news through the real queue from the edge Worker to the pipeline Worker. Each side is tested against the same job checker.
- No deploy.

Open questions for Mridu:
1. **A bounce that SES calls "Undetermined": block the address or not?** I recommend not (treat it as soft). A block is forever, and SES itself is not sure.
2. **Are these names and numbers right?** Queue `altsend-ses-events` and its dead-letter queue `altsend-ses-events-dlq`, 5 tries 30 seconds apart, the path `/ses-events`, and a size limit of 262144 bytes (256 KiB, the largest event EventBridge sends). I recommend all of them.
3. **Is a shared key in a header enough to check the news?** EventBridge cannot sign. I recommend yes, with a long random key stored as a secret, and a new key if it ever leaks.
4. **Should the next piece be the `infra/` setup (EventBridge, the SES configuration set, the route)?** Without it, nothing reaches the Worker. It also lets us run the real test above. I recommend yes.

## D-036: The sweep for saved emails that no job has reached

**Date:** 2026-12-23
**Status:** Proposed. Mridu said "Yes, build the sweep", after I asked about a sweep for saved emails that have no queue job. Then Mridu said "Yes, add that", after I asked whether the sweep should also fail claims that nobody finished. Both parts are in this decision. The design is the agent's. Please review once. Three questions are open at the end.

**The problem.** The door (D-035) saves an email and then queues a job. If the queue fails, or if the queue drops a job after its last try (it goes to the dead-letter queue, D-032), the email stays `queued` in Postgres and nothing ever sends it.

**The hard part.** The queue cannot be asked what it holds. So the sweep cannot see "this message has no job". It can only see "this message is still `queued`, nobody has claimed it, and no job has reached it for a while". A held message (D-032) is in that state for a long time on purpose: its job puts itself back on the queue every minute or so. If the sweep added a job for every such message, each run would add one more job for every held message, and each of those would also be held and put back. The jobs would multiply.

**The answer: one new column, `messages.last_queued_at`.** It is empty at first. Two things write it:
- The queue Worker, each time it holds a job and sends a new delayed one.
- The sweep, each time it queues a job for a message.

A message is stale only when `created_at` and `last_queued_at` are both older than the cutoff. A held message is stamped every minute or so, so it is never stale. A message whose job is lost stops being stamped, and after the cutoff the sweep puts one job back and stamps it. Migration `0011`: one nullable column and one partial index (`status = 'queued'` and no claim). Nothing is removed.

**Why the setting is checked.** `SWEEP_MIN_AGE_MS` must be larger than both `PAUSED_RETRY_AFTER_MS` and `SES_RETRY_AFTER_MS`. If it were not, a held message could look stale between two stamps, and the jobs would multiply. The Worker refuses the setting and throws before it touches the database, so a wrong number cannot cause it.

**What the sweep does.**
- It runs on a schedule (Cron Trigger) in the pipeline Worker. `wrangler.jsonc` has `*/5 * * * *` (every 5 minutes).
- It finds up to `SWEEP_BATCH_SIZE` transactional messages that are `queued`, unclaimed, and stale. The oldest come first.
- It sends them to the queue in groups of 100 (the queue's limit for one call), and stamps each group right after the queue took it. If the queue fails, that group is not stamped, so the next run tries it again, and the run stops with an error. If the stamp fails after the queue took the group, the next run queues a second job for those messages. That is safe: the queue job sends an email once (D-030). A third job is stopped by the stamp.
- The job is the same two IDs as the door sends. The tests check that the queue Worker reads it.
- The log line holds counts only.

**What the first part leaves alone.** A message that was claimed (`sending_started_at` is set): the queue job never sends it again anyway (D-030), and part two (below) handles it. A message that is not `queued`. Marketing messages: they will go through Workflows.

**Part two: the claims nobody finished.** The queue job claims a message (`sending_started_at`) before it calls SES. If the worker dies after that, the claim stays and the message stays `queued` for good. The job never sends it again, because SES may have taken it. Now each run also fails such a message:
- It finds up to `SWEEP_BATCH_SIZE` transactional messages that are still `queued` and were claimed before `STUCK_CLAIM_MIN_AGE_MS` ago. The oldest claim comes first.
- It marks each one `failed` with `outcome_unknown`. This is the same result as when the answer from SES is lost, so a person can see the message. A later delivery event can still move it up to delivered.
- It writes one `message.failed` row in the activity log for each one, with IDs only. This is a message changing state, so it is logged, unlike a re-queue.
- It does this first in the run. It needs only the database, so a queue that is down cannot stop it.
- The update checks the conditions again. A message that a worker marked `sent` a moment ago is not touched, and two sweeps that run together fail each message once. A test makes this race happen on purpose, with two database connections.
- `STUCK_CLAIM_MIN_AGE_MS` has no default. I recommend 900000 (15 minutes).
- Migration `0012`: one partial index, `messages_stuck_claim_idx`. It holds only the claimed messages that are still `queued`, so it stays small. Nothing is removed.

**A slow worker, not a dead one.** If a worker is only slow and SES answers after the sweep failed the message, the status stays `failed` with `outcome_unknown` (the status moves only from `queued`), but the SES ID and the sent time are saved. A test shows this. A delivery event can then still match the message. By reading the code (not tested here), the activity log then also gets a `message.sent` row after the `message.failed` row. I did not change that.

**Not logged per message.** A re-queue is an internal retry, not a customer action, and a long outage could make thousands of rows. The run logs counts. If you want every re-queue in the activity log, say so.

**Code.** `findStaleQueuedMessages`, `markMessagesQueued` and `failStuckClaims` in `packages/core`. The run itself (`runSweep`) and the settings (`readSweepConfig`) in `apps/pipeline`, with no runtime imports, so they are tested with no database. The `scheduled()` handler is in `apps/pipeline/src/index.ts`.

**Packages.** None added.

**Tests.**
- 32 database tests for the three core functions. 16 are for the first two (every filter, both boundaries, the order, the limit, the account check). 16 are for `failStuckClaims`: every filter, the cutoff and its boundary, the order and the limit, one activity row, a second call that finds nothing, two sweeps at once, the race with a worker that marks the message `sent`, and a slow worker that finishes late.
- 14 plain tests for `runSweep` (the order of queue then stamp, the groups of 100, a queue that fails, a stamp that fails, one clock read, and the claims step: its age, its count, that it comes first) and 9 for the settings (including the rule that the age must be larger than both waits).
- 13 tests in the real Cloudflare runtime with a real Postgres. One of them is the one that matters most: an old message on a paused stream is held by the queue Worker, which stamps it. The sweep then leaves it alone. When the stamp gets old, the sweep puts a job back. Two more show that a stuck claim is failed, a recent claim is left alone, and the claims are failed even when the queue is down.
- Deliberate breaks, first part: 27 breaks, all 27 failed a test at once. Two of them first failed for the wrong reason (a Date in raw SQL), so I redid them, and then each failed exactly the test written for them.
- Deliberate breaks, part two: 23 breaks. 22 failed a test at once. One survived: removing the conditions from the update step. I wrote the race test for it, and then it failed. One break was named wrong ("after the queue step" really removed the step), so I ran a real order break too, and it failed tests.
- Old tests that changed, inputs and expected values only. `sweep.test.ts`: the default dependencies gain `failStuck`, the config gains `stuckClaimMinAgeMs`, and three expected results gain `failedStuck: 0`. `pipeline-settings.test.ts`: the good settings and the expected config gain the new setting, and the two "no default" and "bad value" lists gain its name (more cases, none removed). `sweep.workers.test.ts`: the settings gain the new setting, the log check gains `failedStuck`, and one test that left a claimed message alone now gives it a 5-minute claim instead of a 40-minute one, because the new step would fail a 40-minute claim. The test still checks the same thing. No test was removed, skipped or loosened.

**Not done here.**
- An alert when the sweep finds many messages, or fails many stuck claims. A large number means the queue, a worker or the door has a problem.
- Anything for the marketing queue.
- No deploy. The Hyperdrive binding is still missing, so the sweep cannot run in production yet.

Open questions for Mridu:
1. **How old before a message is stale?** I recommend `SWEEP_MIN_AGE_MS` of 900000 (15 minutes). A normal job finishes in seconds, and a held job is stamped every few minutes, so 15 minutes is far from both. A shorter time fixes a lost email sooner but risks a mistake if a wait setting grows.
2. **How often does it run, and how many at a time?** I recommend every 5 minutes and `SWEEP_BATCH_SIZE` of 500. Worst case a lost email waits about 20 minutes. The cron time is in `wrangler.jsonc`. The batch size is a setting.
3. **Should the second part (the stuck claims) be built?** **Answered by Mridu: "Yes, add that".** Built as part two, with `outcome_unknown` after 15 minutes. It uses the rule of D-030 question 2: we do not send again when we cannot tell if SES took the email. That question is still open for Mridu.
4. **Should each re-queue go in the activity log?** I recommend no, counts only.

## D-035: The API door, with one route: `POST /v1/emails`

**Date:** 2026-12-23
**Status:** Proposed. Mridu said "Build the API door", and chose keys first (D-034) and one route, send an email. This is the door. The details below are the agent's choices. Please review once. The contract is in `docs/API.md`.

`apps/api` is now a Cloudflare Worker with a Hono app. It has one route. The Worker does these steps in this order, and stops at the first one that fails:

1. **Who is calling.** The `Authorization: Bearer` key is checked first (D-034). A caller we do not know costs no body read.
2. **The body, with a size limit.** The bytes are counted as they arrive, so a body that lies about its size is stopped too. A body of exactly the limit is allowed.
3. **JSON, then Zod.** The schema refuses fields it does not know. I chose this on purpose: a typo (`subjet`) is told at once and not ignored. Adding an optional field later is not a breaking change.
4. **The `Idempotency-Key` header.**
5. **Save.** `sendTransactionalAs` (D-034) checks the scope and the safeguards, and saves the message and the body.
6. **Queue.** A job of two IDs goes to the transactional queue (D-032). The account in the job is the key's account.
7. **Answer `202`.** The door never calls SES and never waits on it. The test proves the Worker makes no outside call.

**A repeat is queued again on purpose.** If the first try saved the email and then failed to queue it, the repeat is the way to recover. The queue job is safe to run twice, so a second job for a sent email does nothing.

**If the queue is down,** the email is saved, but there is no job. The door answers `503 queue_unavailable` and says to send the same request again with the same `Idempotency-Key`. A caller who did not send a key would then make a second email. This is a gap: see question 2.

**Settings, with no defaults.** `MAX_REQUEST_BYTES` (a whole number above 0) is read on each request. A missing or bad one, or a missing `HYPERDRIVE` binding, gives `500 server_misconfigured`, with no detail for the caller. The log names the setting and never shows its value. The Worker does nothing else until it is fixed, the same as D-029 and D-032.

**Config.** `wrangler.jsonc` has `nodejs_compat`, the R2 bucket `BODIES` and the queue producer `TRANSACTIONAL_QUEUE`. They are the same bucket and queue as the pipeline Worker (D-031, D-032). The `HYPERDRIVE` binding is not there, for the same reason as D-032: it needs an ID that Cloudflare gives.

**Status codes.** One table in `errors.ts` gives the status for every code, and the type forces a choice for any new code. A resource in another account is `404`. See `docs/API.md` for the list.

**Packages added** (all approved by Mridu earlier): `hono` 5.0.5 and `zod` 4.6.7 as dependencies of `apps/api`, and `wrangler` 4.176.2 and `@cloudflare/vitest-plugin` 1.13.2 as dev dependencies of `apps/api`. Same exact versions as `apps/pipeline`. The lockfile has no other new package. `pnpm test:workers` now runs both apps. The bundle is 1,291 KiB (235 KiB compressed): that is mostly Hono, Zod and the database driver.

**Tests.**
- 67 plain tests (no database): who is calling, the size limit, every bad body, the idempotency header, the good path, every core error and its status, a failing queue, an unplanned error, the other routes, the settings.
- 17 tests in the real Cloudflare runtime, with a real Postgres, R2 and the real core code. They check: the rows saved, the body in R2, the job, the log entry (the key is the actor), 401 for a bad or revoked key, a repeat, another account's domain (404), an account ID in the body (refused), a suppressed address, a free mailbox, a missing body, a body over the limit, a failing queue and then a good retry, no outside call, and no key or address in any log.
- 29 deliberate breaks of the code. 28 failed a test at once. One survived: a body of exactly the limit was refused when it declared its size, because my test sent no `Content-Length` header. I added a test, and then it failed too.
- One test case was removed before it ever ran green: a header with a line break. The platform refuses to build one, so a real caller cannot send one.

**Not done here.**
- No other route. Reading an email, contacts, domain status, `/switch` and the MCP tools come later.
- **No way for a customer to make a key** (D-034 question 1), so no customer can use the door yet.
- **No rate limit for each key.** A key can send as fast as the account's SES slots allow. It needs a decision before launch.
- **No CORS.** The door is for servers and agents. The dashboard (later) will need it.
- No sweep for messages that are saved but never queued (D-030 question 4). The 503 case needs it.
- No request ID in the answers, and no OpenAPI file.
- No deploy, no route and no host name. The API's host comes from config when someone adds it in Cloudflare.

Open questions for Mridu:
1. **What is the request size limit?** I recommend 1,048,576 bytes (1 MiB) for now. It is plenty for text and HTML, and there are no attachments. It is a setting, so you can change it with no release.
2. **Should the `Idempotency-Key` be required?** Without it, a retry after a `503` can send a second email. I recommend we keep it optional now, and build the sweep soon: the sweep finds saved emails with no job, and then a `503` would be safe without a retry. The other way is to require the key (a breaking change later, so better to decide now).
3. **Are unknown fields refused?** I recommend yes (as built). The cost is that a caller who adds a field we do not know gets `400`.
4. **Should each key have a rate limit before launch?** I recommend yes, as a setting for each key. It would go in with the key limits (D-034).

## D-034: API keys, and a send that checks who is calling

**Date:** 2026-12-23
**Status:** Proposed. Mridu said "Build the API door" and then chose to build the keys first and the door second, with one route (send an email). This is the keys part. The details below are the agent's choices. Please review once.

**Why keys come first.** D-006 (question 3) says no door may call the send function before there is a way to know who is calling. The API door needs it, so this PR builds it. The door is the next PR.

**What a key is.** One row in a new table `api_keys` (migration `0010`, one new table, nothing removed). A key belongs to one account. It has a name (1 to 100 characters), a list of scopes, and a last-4 so a person can tell keys apart. It never has a role. The ID starts with `key_`.

**The secret.** `sk_` and then 43 random characters (32 random bytes). It is shown once, when the key is made, and it is not saved. Only its SHA-256 hash is saved. The secret holds 256 bits of randomness, so a plain SHA-256 is enough: a slow hash would only add cost to every request. The hash is unique in the table. The tests check that no column holds the secret, not even a part of it, and that the activity log holds neither the secret nor its hash.

**Scopes.** One for now: `emails:send`. The list is in the code (`API_KEY_SCOPES`). A scope is added when a route needs it, and never removed or renamed (CLAUDE.md, rule 8). A key row with a scope the code does not know gets nothing from it.

**The functions, in `packages/core`.**
- `createApiKey`: checks the name and scopes, saves the key and a log entry (`api_key.created`) in one transaction, and returns the secret once.
- `authenticateApiKey`: takes a secret and gives back a caller: the account, the key ID and the scopes. A badly formed, unknown or revoked secret all get the **same** answer (`invalid_key`), so a caller cannot tell them apart. A badly formed secret costs no database call.
- `revokeApiKey`: stops a key for good. Another account's key, or one that does not exist, is `key_not_found`. Revoking twice is fine and writes one log entry (`api_key.revoked`).
- `sendTransactionalAs(db, caller, input, deps)`: **the send that doors call.** It checks that the caller has `emails:send` (else `missing_scope`), takes the account from the caller, and writes the key as the actor. The input has no account and no actor. Even if a door sneaks an `accountId` into the input, the caller's account wins. The tests prove it.
- `sendTransactional` (with the account and actor in its input) stays, because the tests and internal code use it. Doors must call only `sendTransactionalAs`.

**New error codes** (stable, additive): `invalid_key`, `invalid_key_name`, `invalid_scopes`, `key_not_found`, `missing_scope`. A door will answer `invalid_key` with 401 and `missing_scope` with 403.

**Packages.** None added. SHA-256 and random bytes come from Web Crypto, which Node and Workers both have.

**Tests.** 28 tests in two files and 1 for the table's own rules (a repeated hash, empty scopes, a bad last-4, a bad name, an unknown account). 21 deliberate breaks of the code: all 21 failed a test at once.

**Not done here.**
- **No route and no way to make a key in production.** Nothing calls `createApiKey` yet. Who may make or revoke a key needs roles (D-025 item 11), which are not built. Until the dashboard exists, a key can only be made by a test or by a person with database access. The door in the next PR can be tested but cannot be used by a customer yet.
- **Limits, the approval mode (`pending_approval`) and the kill switch.** CLAUDE.md says agent keys have them. They come with the agent and approval work. This PR does not make any key an agent key.
- **A last-used time** for a key. It would write to the database on every request. Add it when the dashboard needs it.
- **The other core functions** (`createSenderIdentity`, `suppressAddress` and so on) still take an account and an actor. D-025 item 11 wants all of them to take the caller. Each moves over when a door needs it.
- **Roles and people** as callers. `KeyCaller` is the only kind of caller so far.

Open questions for Mridu:
1. **How is the first key made for a real customer?** I recommend that a signed-in person makes keys in the dashboard (needs roles and Better Auth), and that until then, no customer can send through the API. The other way is a small command that makes a key for an account, run by a person with database access. It is quick to build, but it gives the production database a second way in.
2. **Is `sk_` right for the start of a secret?** It is a plain format, with no product name in it, so it needs no change if the name changes. A prefix like `sk_live_` and `sk_test_` would help people see which is which. I recommend waiting until there is a test mode.
3. **Is one scope enough for now?** I recommend yes. The next scopes come with the routes: reading an email, contacts and domain status.

## D-033: A refused SES key holds the message and does not fail it

**Date:** 2026-12-22
**Status:** Confirmed. Mridu answered "Hold and retry" to the question in D-032 (question 2). This changes one rule in D-030.

**The old rule (D-030).** When SES answered `ses_auth` (it refused our own key), the message became `failed` with that code and was never sent again.

**The problem.** A refused key is our mistake: the key is wrong, expired or not yet set. It is not a problem with the message. SES did not take the email. With the old rule, every transactional email sent while the key was bad would be lost for good, and nobody would see it until the customers complained.

**The new rule.** When SES answers `ses_auth`, `deliverMessage` gives the claim back and answers `retry` with the reason `ses_auth` and the wait `sesRetryAfterMs`. The message stays `queued`. Nothing is written to the activity log and no failure code is set. The Worker holds the job like any other held job (D-032), so the message goes out once the key works. The claim is given back with the same safe statement as for a slow-down: it changes the row only if the message is still `queued`, so a delivery event that arrived first is never undone.

**What did not change.** `ses_invalid_request` and `ses_rejected` still fail the message for good, because those say something is wrong with that email. A dropped connection, a server error or an answer we cannot read still ends as `failed` with `outcome_unknown`, because SES may have taken the email.

**Code.**
- `RetryReason` gets `ses_auth`. `DeliveryFailureCode` loses `ses_auth`, so no new message can fail with it. Old rows in the database are untouched. No migration is needed, because `failure_code` is plain text.
- The `ses_auth` check comes before the `retryable` check, because SES marks a refused key as not retryable. The email package is unchanged.
- The claim is given back in one small function (`releaseClaim`), used for both holds.

**Tests.** One old test changed: the list of three answers that fail the message lost `ses_auth` (inputs only; the assertions are the same, and the other two answers still run through it). Three tests were added: a refused key holds the message, leaves no failure code, and the message is sent once the key works; three messages in a row are all held and none fail; and a message that a delivery event already moved on keeps its claim. I broke the code 8 ways. 6 failed a test at once. Two survived. One was the release ignoring the message status, so I added the third test, and then that break failed too. The other was the release not checking the account. No test can show it, because every message ID is unique across all accounts. I kept the account check anyway, as the rule in CLAUDE.md asks for every query.

**Not done here.**
- **An alert.** A hold that repeats for a bad key is quiet. Nothing tells a person that mail is waiting. It needs the alert path that is not built yet. Until then, the Worker's log line shows the `held` count, and a count that keeps growing means a problem.
- **A limit on how long a message may be held.** A held message waits as long as the key is bad. The sweep (D-030 question 4) is the place to decide this.
- **Marketing.** The marketing queue is not built, and it may need the same rule.

Open question for Mridu:
1. **How long may a message be held before a person is told?** I recommend an alert when the same stream has held mail for 15 minutes because of `ses_auth`, and no automatic failure.

## D-032: The queue Worker for the transactional queue

**Date:** 2026-12-22
**Status:** Proposed. Mridu said "Build the queue Worker". The design is the agent's. Please review once. Five questions were open at the end. Question 2 was a risk that I found while building this. Mridu answered it ("Hold and retry"), and D-033 records the change. Four are still open.

`apps/pipeline` now has a `queue()` handler. It reads jobs from the queue `altsend-transactional` and runs `deliverMessage` (D-030) for each one, with the real database, R2, the send limiter and SES. Nothing puts a job on the queue yet, because the API door is not built.

**A job is two IDs:** `{ accountId, messageId }`. It never holds an address, a subject or a body. A job with anything else (not two valid IDs) can never work, so it is acknowledged and dropped. Any other field on a job is ignored.

**What happens to each job.** The jobs in a batch run one at a time. The limiter and SES set the pace.
- **Sent, failed or skipped:** the job is done and is acknowledged.
- **Held** (the limiter has no slot, the transactional stream is paused, or SES said to slow down): the Worker sends a **new** job to the same queue with a delay, then acknowledges the old one. I did this on purpose. A queue retry counts against `max_retries`, so a message held for a while would be thrown away after a few holds and would stay `queued` in Postgres with nothing to send it. A new job starts again at zero. The job is safe to repeat, because the claim in `deliverMessage` lets only one worker send. If the new job cannot be saved, the old job is kept and retried after the same wait. The delay is the wait the code gave, rounded up to whole seconds, never 0, and never above 24 hours (the queue limit).
- **An unexpected error** (the database is down, the body store failed): the job is retried by the queue itself, up to `max_retries` (5), 30 seconds apart (`retry_delay`). After the last try it goes to the dead-letter queue `altsend-transactional-dlq`. The message stays `queued` in Postgres, so nothing is lost, but nothing sends it until the sweep (not built) or a person puts it back.

**Settings, with no defaults.** `SES_REGION`, `SES_ACCESS_KEY_ID`, `SES_SECRET_ACCESS_KEY`, `SES_CONFIGURATION_SET`, `SES_SESSION_TOKEN` (optional), `PAUSED_RETRY_AFTER_MS` and `SES_RETRY_AFTER_MS` (whole milliseconds above 0, plain digits). A missing or bad setting makes the Worker throw before it opens the database or claims a message, so the queue retries the whole batch later and nothing is lost. The same reasoning as D-029: a broken setup holds both streams on purpose, because a wrong guess would send mail wrongly. The configuration set is required, because an email sent without it would leave no bounce or complaint on record. The region is checked here, because a bad region would make every email fail for good. An error names the setting and never shows a value. The three AWS values are secrets, so they are not in `wrangler.jsonc`.

**Bindings added to `wrangler.jsonc`** (names are my recommendation): the R2 bucket `altsend-bodies` (`BODIES`), the queue `altsend-transactional` as both producer (`TRANSACTIONAL_QUEUE`, for the held jobs) and consumer, the dead-letter queue, and `nodejs_compat` (the database driver needs it).

**Not added: the Hyperdrive binding.** It needs an ID that Cloudflare gives when the Hyperdrive config is made, and nobody has made it. A made-up ID would be a fake value in the config. The Worker checks for `env.HYPERDRIVE` and throws a clear error if it is missing, so it cannot run in production until the binding is added. For local tests, a binding is made in `vitest.config.ts` from `DATABASE_URL`.

**The log line.** After each batch the Worker logs counts only: sent, failed, skipped, held, invalid and errors. It never logs an error's text, because a database error can hold part of a query.

**Tests.**
- 75 plain tests: the job rules, the waits, what happens to each kind of result, and the settings.
- 9 tests in the real Cloudflare runtime. They run the whole chain: the Worker, a real Postgres through a Hyperdrive binding, R2, and the send limiter object. Only SES is faked, and the test checks what was sent: the signed request, the configuration set, the message ID tag, and an email built from the row and the body read back from R2. They also cover: a repeat job sends nothing, a paused stream holds a job with a 60 second delay, a suppressed address fails the message, the limiter holds the jobs that do not fit (exactly 3 go, which also proves transactional mail ignores the marketing cap), and a database that cannot be reached leaves the job for a retry.
- **The CI job "Cloudflare runtime tests" now has a Postgres service and runs the migrations first,** as the database job does. `pnpm test:workers` needs `DATABASE_URL`, and the test that uses the database fails with a clear message without it. Nothing was skipped.
- 29 deliberate breaks of the code. 27 failed a test the first time. Two survived, and I fixed the tests: an error that showed a bad setting value was not caught, and asking the limiter for the wrong stream was not caught, because the limiter had exactly as many slots left as the marketing cap. Now the test resets the limiter, and exactly 3 sends must go.

**Not done here.**
- Nothing puts a job on the queue. `sendTransactional` saves the message but does not send a job. The API door will do that, after the save.
- The sweep (Cron) for messages that are `queued` but have no job, or that sit in the dead-letter queue, or that stay claimed after a crash.
- The marketing queue and its Workflow.
- The Hyperdrive binding, and the bucket and queue themselves (a deploy creates the queues; the bucket needs to exist).
- Turning an SES account block into a `ses_block` pause.
- No deploy. `wrangler deploy --dry-run` bundles the Worker (490 KiB, 110 KiB compressed).

Open questions for Mridu:
1. **Who makes the Hyperdrive config, and with what settings?** I recommend you make it with query caching **off** (CLAUDE.md, Gotchas) and give me the ID. The ID is not a secret, so it goes in `wrangler.jsonc`. **Answered by Mridu (D-041): build the binding now with a placeholder ID, and replace it later.** The steps for Mridu are in `docs/DEPLOYMENT.md`.
2. **A wrong or expired SES key would fail every email for good.** **Answered by Mridu: "Hold and retry". Built in D-033.** A refused key now keeps the message `queued`, and the job is held and tried again, so the mail goes out once the key is fixed. The alert for a long hold is not built.
3. **Are these numbers right?** `max_retries` 5 and `retry_delay` 30 seconds (in `wrangler.jsonc`). I recommend a pause wait of 5 minutes and an SES wait of 5 seconds (D-030 question 3, still open). A held job costs one queue operation each time it comes back, and a paused stream can hold jobs for days, so a wait of 60 seconds is about 1,440 operations a day for each held message.
4. **Are the names right?** `altsend-transactional`, `altsend-transactional-dlq` and `altsend-bodies`. A deploy makes the queues. The bucket must be made by someone (D-031 question 1).
5. **Should the dead-letter queue be read by the sweep?** I recommend yes: the sweep should look at the dead-letter queue and at `queued` messages older than 15 minutes, and put a job back for each (D-030 question 4).


## D-031: Email bodies are kept in R2, and `sendTransactional` writes them

**Date:** 2026-12-22
**Status:** Proposed. Mridu answered question 1 of D-030 with "Use R2 for bodies" and then said "Yes, build the R2 body write". The details below are the agent's. Please review once.

Postgres holds no email body (D-005). This adds the place where the body lives, and the write.

- **Key:** `accountId/messageId`, with the saved text as JSON (`{ "text": ..., "html": ... }`). One object for each message. The key is built in one function, `bodyKey`, which refuses any ID that is not plain letters, digits and an underscore (1 to 64 characters). A slash or dots could point at another account's folder.
- **`BodyStore`** (`packages/core/src/body-store.ts`) has two functions: `put` and `get`. `createR2BodyStore(bucket)` makes one from an R2 bucket. The file has no imports, and it only needs `put` and `get` with `text()` from the bucket, so a real `R2Bucket` fits and the core package does not need Cloudflare types. `MessageBody` moved here from `deliver-message.ts` (same shape).
- **`sendTransactional(db, input, deps)`** takes the body (`text`, `html` or both) and `deps.bodies`. The third argument is required, so no caller can forget the store. An email with no text and no html (nothing, or `""`) is refused with the new error code `invalid_body`, field `text`. The rule is the same as the email builder's: a body of only a space counts as a body.
- **When the body is written.** Inside the same database transaction, as the last step before the commit, after the message row and the log entry. The message ID is only known after the insert, and a repeat of an idempotency key returns before this point, so a repeat never writes a body and never changes the first one.
  - If the write fails, the error goes to the caller and the transaction rolls back: no message, no contact, no log entry. The same key works later.
  - If the write works and the commit then fails, a body stays in R2 with no message. Nothing points to it and nothing reads it. It costs a few bytes. A cleanup is not built.
  - The transaction stays open during the write to R2, which is one small request. I accepted this because the other order (write first, then the database) cannot know the message ID, and the order after the commit can leave a queued message with no body.
- **A refused send writes no body.** Every refusal happens before the write.
- **The body never reaches an error, a log or the database.** The error for a bad saved body is one fixed sentence. This was a real problem: the JSON parser's own message quotes part of the text (`"secret words" is not valid JSON`). The parse is now wrapped, and a test covers all three ways a saved body can be bad.

**Old call sites.** `sendTransactional` has a new required argument and the input needs a body, so the five old test files that call it changed their inputs only: a body in the input and `deps` as the third argument. No assertion changed. `MessageBody` is now imported from `body-store.js` in the limiter-job test.

**No bucket binding yet.** I did not add an R2 bucket to `wrangler.jsonc`. A bucket name is infrastructure, and a deploy would fail if the bucket does not exist. The Workers test uses an in-memory test bucket (`TEST_BODIES`), set only in `vitest.config.ts`. The test loads `body-store.ts` straight from `packages/core`, so the R2 adapter was checked against the real R2 code in the Cloudflare runtime.

**Not done here.**
- The R2 binding and the bucket name in `wrangler.jsonc`, and the Worker `queue()` handler that will pass `bodies.get` as `loadBody` (D-030).
- A limit on the body size. The API door will set the request size. SES refuses a message that is too big, and the job then marks it failed.
- Checking the whole email (for example a subject with a line break) when the message is accepted. The job still finds it and marks the message `failed` (`mime_invalid_subject`). I recommend checking at accept time, so the caller gets the error at once. It is a separate change.
- Cleaning up bodies of old messages, and a stray body after a failed commit.

Open questions for Mridu:
1. **What should the bucket be called, and who creates it?** I recommend `altsend-bodies`, created by the OpenTofu or the CI setup, not by hand. Until it exists, nothing can run the job on Cloudflare.
2. **How long do we keep a body?** I recommend a setting, not a fixed number. A body is private text, so keeping it forever is a risk. This needs a decision before launch, and a rule in R2 or a cleanup job.

## D-030: The queue job for one transactional email

**Date:** 2026-12-22
**Status:** Proposed. Mridu said "Build the queue job and SES call". The design is the agent's, and I built it before asking, because the job logic can be tested without the parts that are not built yet. Please review once. Four questions are open at the end.

`deliverMessage(db, deps, config, { accountId, messageId })` in `packages/core` is what the queue runs for one message. The queue message carries only the two IDs. Nothing calls it yet, because the Worker that reads the queue is not built.

**The order of the steps.**
1. Read the row. Stop if it is not found (another account's message looks the same), not `queued`, already claimed, or not transactional. Nothing is changed in these cases.
2. The checks that can stop a transactional email: an address suppressed for all mail, a domain that is not verified, a sender on the free-mailbox list (read again, because the list can change after the email was accepted), and this stream's own pause. Nothing else stops it: no marketing pause, no limit, no review rule. The first three mark the message `failed` with a code. A pause does not fail it: the job answers "try again in 60 seconds" (a setting) and the message stays queued.
3. Read the body and build the raw email with `buildRawMime`. A missing body or a bad email marks the message `failed`.
4. Ask the send limiter for a slot (D-029). If it says wait, the job answers "try again after N ms" and writes nothing.
5. **Claim the message.** One statement sets `sending_started_at` only if it is still unset and the message is still `queued`. Exactly one worker wins, so eight workers that get the same message at the same moment send once. I tested that.
6. Call SES (`sendRawEmail`, D-010) and record the answer.

**An email is sent once.** The claim is saved before the call to SES. After that:
- SES took it: the message is `sent`, with `sent_at` and `ses_message_id`. A delivery event that arrived first is not undone: the status only moves from `queued`, but the SES ID is always saved.
- SES said no and sending again will not help (`ses_invalid_request`, `ses_rejected`): the message is `failed` with that code. (`ses_auth`, a refused key, was in this list until D-033. It now holds the message instead.)
- SES said to slow down and did not take the email: the claim is given back and the job answers "try again in 5 seconds" (a setting).
- SES may have taken it (a dropped connection, a server error, an answer we could not read) or the worker crashed: the job does **not** send again. The message is `failed` with `outcome_unknown`, because a second send could reach the person twice. A later delivery event still moves it up to `delivered`. I tested that too.

A crash between the claim and the answer leaves the claim set and the status `queued`. The job never sends that message again. The sweep in D-036 finds such a message after a wait (`STUCK_CLAIM_MIN_AGE_MS`) and marks it `failed` with `outcome_unknown`.

**Table change (migration `0009`, additive).** Four nullable columns on `messages`: `sending_started_at`, `sent_at`, `ses_message_id`, `failure_code`. The failure code is a short word. It holds no address and no text from SES. The log row (`message.sent` or `message.failed`) names the message by ID only.

**The job calls nothing itself.** SES, the limiter, the body store and the clock come in through `deps`, so the tests never call them. Two waits (`pausedRetryAfterMs`, `sesRetryAfterMs`) come in through `config`, with no defaults. A zero, a negative number or a fraction throws before anything is read.

**Marketing.** The job skips a marketing message untouched (`unsupported_stream`). Marketing sends go through a Workflow (CLAUDE.md), which is a different piece.

**Packages.** None added. `@altsend/core` now depends on `@altsend/email`, which is already in the repo.

**Not done here.**
- The Worker `queue()` handler, the queue bindings in `wrangler.jsonc`, and the Hyperdrive and SES settings. They need the answers below.
- The body store. D-005 left the body out of Postgres. `loadBody` is a function that comes in through `deps`.
- Putting a message on the queue after `sendTransactional` saves it, and a sweep (Cron) for messages that were saved but never queued, or that stay claimed after a crash.
- Turning an SES account block into a `ses_block` pause of the stream.
- No deploy, and no call to SES.

Open questions for Mridu:
1. **Where is the body kept?** **Answered by Mridu: use R2 ("Use R2 for bodies").** The key is `accountId/messageId`. `sendTransactional` will write the body when it saves the message, and the queue job reads it by ID. Built in D-031.
2. **Is "failed, outcome unknown" the right choice when we cannot tell if SES took the email?** I recommend yes. The cost is that a rare email may be lost without a retry. The other way (send again) can send one email twice, which is worse for a password reset or a receipt.
3. **How long should a paused stream wait before the job looks again, and how long after SES says slow down?** I used 60 seconds and 5 seconds in the tests only. There are no defaults in the code. I recommend 60 and 5 in `wrangler.jsonc` `vars`.
4. **Should a message that stays claimed after a crash be found by a sweep?** **Answered by Mridu: "Yes, add that" (see D-036).** A Cron job marks it `failed` with `outcome_unknown` after a wait. I recommend 15 minutes.

## D-029: The send limiter Durable Object, the first Cloudflare piece

**Date:** 2026-12-22
**Status:** Proposed. Mridu said "Start Cloudflare side" and approved the test package twice (the second time for its new name, see below). The design is the agent's. Please review once. Two questions are open at the end.

Every call to SES must ask the send limiter first. This builds that gate as a Durable Object in `apps/pipeline`. It is the first Cloudflare code in the repo. No code calls it yet.

- **`SendLimiter`** (`apps/pipeline/src/send-limiter.ts`) has one method, `trySlot(stream)`. It answers `{ allowed: true }`, or `{ allowed: false, reason, retryAfterMs }`. The caller sends the email only on `allowed: true`. The class never calls SES.
- **One limiter for our whole SES account,** named `ses-account` (`SEND_LIMITER_NAME`). That is the answer to D-011 question 2. The per-account cap is not built (see below).
- **The rules stay in `packages/safeguards`** (`trySendSlot`, D-011). The Durable Object only keeps the state and reads the settings. It awaits nothing but its own storage, so two sends can never take the same slot. I showed this: 20 sends at the same moment get exactly 3 slots (the burst). When I put a wait between reading and saving, three tests failed.
- **Three settings, with no defaults:** `SES_RATE_PER_SECOND`, `SES_BURST` and `MARKETING_DAILY_CAP` (a whole number, or the word `none`). They are not in `wrangler.jsonc`. A missing or bad setting makes the limiter throw, so nothing sends. That holds back both streams. I chose this on purpose. The limit is SES's limit for the whole account, so a missing number would mean sending with no limit into SES. It is the same reasoning as D-028: a broken setup is not a business reason, and the promise that transactional mail is never held is about business reasons. The text rules are strict: a plain number only (no `1e3`, no spaces, no sign). `none` is the only way to say no cap.
- **A send that is held saves nothing.** A held answer only refills the slots and changes the day, and the next call works that out again from the saved state. So a caller that keeps retrying does not cause a write each time. A test shows that the saved state does not change.
- **A stream name that is not `transactional` or `marketing` throws.** Without this check it would pass as transactional and skip the marketing cap.
- **A throw across the Durable Object edge is also logged by the runtime as an uncaught exception.** That is normal, and the test tool counts it as a failed run. So the tests that expect a throw catch it inside the object.

**Packages.** Exact versions, only in `apps/pipeline`: `wrangler` 4.176.2, and `@cloudflare/vitest-plugin` 1.13.2. Mridu first approved `@cloudflare/vitest-pool-workers`. That package is retired and does not work with our Vitest 5, so I removed it before I used it and asked again. The plugin is the same Cloudflare project under its new name. `@altsend/safeguards` is linked as a workspace package. Hono and Zod are not added, because nothing uses them yet.

**Types.** `wrangler types` makes `worker-configuration.d.ts` (about 700 KB). It is in `.gitignore`, and the typecheck makes it. `wrangler.jsonc` sets `send_metrics: false`, and I turned Wrangler telemetry off on this machine.

**Tests.** `pnpm test:workers` runs `*.workers.test.ts` files in the real Cloudflare runtime. The plain `pnpm test` skips them, as it skips the database tests. CI has a new job, "Cloudflare runtime tests". The settings text rules have plain tests that run in `pnpm test`.

**Not done here.**
- Nothing calls the limiter yet. The queue job and the SES call come next.
- The cap for each customer account (second half of the D-011 answer). It needs the account in the call.
- The real numbers and the warm-up schedule (D-011 question 3).
- No deploy. I ran only `wrangler deploy --dry-run`, which bundles the Worker and does not publish it.

Open questions for Mridu:
1. **Where should the three numbers live?** I recommend in `wrangler.jsonc` as `vars`, in a PR, once you pick them, so every change is reviewed and CI deploys it. The other way is to set them in the Cloudflare dashboard. Then a deploy from CI would remove them, unless the config says to keep them.
2. **What are the numbers?** The SES send rate and burst for the account come from the SES console. The marketing cap is the first day of warm-up. Until you pick them, nothing can send in production.

## D-028: The send functions read the free-mailbox list themselves

**Date:** 2026-12-22
**Status:** Proposed. Mridu answered "Yes, separate PR" to question 1 of D-027, so the change is wanted. The design below is the agent's. Please review once.

`sendTransactional` and `createSenderIdentity` used to take the free-mailbox list as an argument. A caller could pass a wrong list, or an empty one, and a free mailbox would get through. Now each function reads the table itself, so no caller can pass a list.

- **New calls:** `sendTransactional(db, input)` and `createSenderIdentity(db, input)`. The `config` argument is gone. These are inside our own code. No `/v1`, `/switch` or `/mcp` shape changes, and no route calls them yet.
- **When it reads.** After the checks on the input pass, and before the list is first needed. A bad address, subject or from name still gets its own error with no read from the table. It is one small read from Postgres for each call, outside the send transaction.
- **An empty table makes the call throw** (D-027). It does not give an error answer. It is a mistake in our own setup, and it must not let a free mailbox send. This does not break the promise that transactional mail is never held. The promise lists the business reasons that cannot stop it. A broken setup is the same as the database being down: nothing can send. The table cannot become empty by accident, because the migration fills it and removing rows is destructive SQL.
- **Cost.** One extra read of about 34 short rows for each send. It is fine for now. A short copy could come later with the Cloudflare side, if the number of reads becomes a problem.
- **Tests.** Six existing test files lost the `config` argument in their calls. No assertion changed. One type position changed in the identity test (`[2]` became `[1]`), because the argument moved. `send-transactional.db.test.ts` now puts `freemail.example.net` in the table for its own run and removes it at the end. Six new tests: for each function, a domain that joins the list is refused and is allowed again once it leaves (with no release), and an empty list throws. The send function has both of those for a plain address and for a sender identity.
- **Test helper.** `withEmptyFreeMailboxList` in `packages/core/src/test-support.ts` makes the list look empty and then always rolls back. It also locks the table. I checked that the lock is needed. Without it, a test file that runs at the same time can add a row in the middle of the test, and the test then sees 1 row instead of 0. With the lock, the other insert waits, and the test sees 0. I checked that the rollback is needed too: when I removed it, the list ended at 0 rows and a test failed. The loader test from D-027 now uses this helper, with the same assertions.
- **Small export.** `@altsend/db` now also exports `sql` (from `drizzle-orm`, which it already depends on). The helper needs it. No new package.

**Still open.** Nothing edits the list from a screen or the API yet. (Question 2 of D-027, the starting list, was answered: the list is fine.)

## D-027: The free-mailbox list in a settings table

**Date:** 2026-12-22
**Status:** Confirmed. Mridu asked for this ("Move the free-mailbox list into a settings table"), which is item 14 of D-025. The table design and the starting list were the agent's, as D-025 said they would be. Mridu reviewed the starting list and answered "List is fine" (2026-12-22).

The list of free mailbox sites (such as gmail.com) that may never be a sender used to be passed in by each caller. It now lives in the database, so it can change without a new release.

- **A new table, `free_mailbox_domains`** (`fmd_` IDs, added to the table in `CLAUDE.md`). One row for each site. The site name must be in lower case and cannot appear twice. The migration is additive: one new table and its starting rows.
- **One list for the whole platform.** The table has no account on its row. It is the first table like this. It is a rule of the platform and holds no customer data, so the rule "every query on customer data is scoped by account" does not apply to it.
- **A starting list of 34 sites** is put in the table by the same migration (`0008`), so the table is never empty after a migration. It has the common free mail sites: Gmail, Outlook and Hotmail, Yahoo (including the UK and India sites), iCloud, AOL, Proton, Tuta, GMX, Zoho, Rediffmail, Yandex and a few more from the mail.ru, qq.com and 163.com groups. **It is not complete.** A site that is not on it is allowed. The regional sites of one brand are different names, so each must be listed (`yahoo.co.uk` is not covered by `yahoo.com`). A subdomain of a listed site is refused too, as before (`mail.gmail.com`).
- **`loadSenderDomainConfig(db)`** in `packages/core` reads the table and gives back the list. `sendTransactional` and `createSenderIdentity` call it themselves (D-028). Call it for each request and do not keep the answer, so a change to the list works at once. The source is Postgres. A copy in KV could be a minute old.
- **An empty list throws.** An empty list would let every free mailbox send. A missing list is a mistake in our own setup, so it must stop loudly and not pass quietly.
- **The starting rows get their IDs in SQL,** because SQL cannot call `generateId`. They have the same shape (`fmd_` and 24 characters). Rows added later get their IDs from `generateId`.

**How the list changes today.** No screen or API edits it yet.
- To **add** a site: a new migration with an `INSERT`, in a pull request. This is additive.
- To **remove** a site: that is destructive SQL, so it needs a human-approved pull request and the `destructive-migration` label, which only Mridu adds.
- A later change should add an admin way to edit the list, with the activity log (the activity log needs an account today, so the list change needs a design first).

**What this does not do yet.**
- (Done in D-028: `sendTransactional` and `createSenderIdentity` now read the table themselves, so no caller passes the list.)
- There is no way to change the list from the dashboard or the API.

**One flaw found while testing.** My first test for "an empty list throws" emptied the table inside a transaction. When I broke the loader on purpose, the transaction did not roll back, and the whole list was wiped. I rewrote the test so that it always rolls back, and then proved it: after a break, the table still had its 34 rows.

Open questions for Mridu:
1. **Should `sendTransactional` and `createSenderIdentity` read the table themselves,** so no caller can pass a wrong list? **Answered: yes** (Mridu, 2026-12-22, "Yes, separate PR"). Built in D-028.
2. **Is the starting list right?** **Answered: yes** (Mridu, 2026-12-22, "List is fine"). The 34 sites stay as they are. The list is not complete, and a site that is missing is allowed. To add a site, make a new migration with an `INSERT`. To remove one, use a destructive migration (it needs the `destructive-migration` label).

## D-026: Changing the unsubscribe secret without breaking old links

**Date:** 2026-12-22
**Status:** Proposed. Mridu asked for this ("Let the unsubscribe secret change without breaking old links"), which is item 1 of D-025. The setting name and how a change is done are the agent's design. Please review once.

The unsubscribe link is locked with a secret (D-024). Before this change, a new secret meant that every link in mail already sent stopped working. A person who opens an old email and cannot unsubscribe is the worst result for a mail sender. Now the secret can change safely.

- **A new optional setting, `previousSecrets`,** sits next to `secret` in the config. It is a list of old secrets.
- **New links are always signed with `secret`,** the newest one. An old secret never signs.
- **Reading a link tries `secret` first, then each old secret.** A link made with any of them works. A link made with a secret that is in none of them is refused, as before.
- **Each old secret must be 32 characters or more,** as the current one must. A short old secret throws at start-up, and the message never holds the secret. The builder checks the list too, so a bad list stops at start-up and not at the first click.
- **No existing setting or test changed.** A config with no `previousSecrets` works exactly as before.

**How to change the secret (plain steps):**
1. Make a new secret of 32 characters or more.
2. Put the new secret in `secret`.
3. Move the old secret into `previousSecrets`. Do not delete it.
4. Keep it there for as long as mail it signed can still be opened. Links never expire, so this can be a very long time.

**If a secret leaks:** take it out of `previousSecrets` as well. Then nobody can forge a link with it. The cost is that links it signed stop working, so those people cannot unsubscribe from the old email until they get a new one. Choose by how bad the leak is.

**What this does not do yet.**
- Nothing loads these settings, because no app exists yet. The caller will read `baseUrl`, `secret` and `previousSecrets` from its environment.
- There is no limit on how many old secrets the list holds. Each link click does one check per secret. A long list makes each click a little slower. I think this is fine for a handful of secrets over many years.

Open questions for Mridu:
1. **Should the code limit the list to a small number, for example five old secrets?** I think no. The list comes from our own settings, and nobody else can make it longer.

## D-025: Mridu's third round of answers

**Date:** 2026-12-22
**Status:** Confirmed by Mridu in the session, as listed. Mridu asked for every open question to be asked in plain words, with a recommendation, and all 17 answers took the recommendation.

These answers close the open questions in D-019, D-020, D-021, D-022, D-023 and D-024. They also close the questions in D-002, D-005, D-006, D-008 and D-012 that D-016 and D-018 had not named. The older entries keep their text. This entry is the one place that holds the answers. "Built" means the code already works this way. "Not built" means a later change must do it.

**The unsubscribe link (D-024)**
1. **The link secret can be changed later without breaking old links.** The reader accepts a list of secrets, the newest first. The newest signs new links, and every secret in the list can read. **Built:** see D-026. (D-024 question 1)
2. **The word in the link stays `/unsubscribe/`.** It is permanent once mail goes out. Built. (D-024 question 2)
3. **A link never expires.** People read old mail for months. Built. (D-024 question 3)

**Sender names (D-020, D-022, D-023)**
4. **The plain left and right marks stay allowed** in a sender name (U+200E, U+200F and the Arabic letter mark). Built. (D-023 question 1)
5. **The subject is not checked for text-direction tricks.** A rule is added only if real abuse shows up. Built. (D-023 question 2)
6. **A long name is written in encoded words** so no line passes 78 characters. Names stay 1 to 100 characters. Built. (D-022 question 2)
7. **The name rule stays strict:** no `@`, `<` or `>` in a sender name. A name like "Shop @ Home" must be written another way. Built. (D-020 question 1)
8. **One domain may have many sender identities** (`hello@`, `billing@`, `support@`). Built. (D-020 question 3)

**Sending with a sender (D-021)**
9. **The name is read out of a plain from text** such as `Example Shop <hello@example.com>`. This is needed for `/switch`, where customers keep the shape they already use. **Not built.** It belongs to the `/switch` work. The builder already writes names safely, so the reader must apply the same rules for control and text-direction characters. (D-021 question 1)
10. **A message does not point back to its sender identity yet.** It keeps the address and the name. No `sender_id` column. Built. (D-021 question 2)

**Pauses (D-019)**
11. **After a person lifts a pause, only mail sent after the lift counts.** The same old bounces must not stop the stream again at once. **Not built.** Lifting is not built. When it is, `checkAutoPause` must count from the lift time. (D-019 question 1) **Built:** see D-052.
12. **The last-500-emails window has no age limit.** The job checks only streams that sent mail since the last check, so old mail is rarely a problem. Built. (D-019 question 2)

**Older questions (D-002, D-005, D-006, D-008, D-012)**
13. **A note is enough proof of consent for the first release.** Each opt-in already saves a source and a note. A confirmation click comes later, with sign-up forms. Built. (D-008 question 2)
14. **The free-mailbox list lives in a settings table** that can be edited without a new release. **Built:** see D-027. (D-006 question 1)
15. **Opens and clicks from Apple Mail and link scanners are marked as likely machine activity.** They are shown, but never billed and never acted on. **Not built.** Open and click events are not recorded yet. (D-012 question 3)
16. **The status words are right:** domain (pending, verified, failed), contact (never subscribed, subscribed, unsubscribed), block reason (unsubscribe, bounce, complaint, manual), actor (person, agent, key, system). A new word can be added later. Built. (D-005 question 4)
17. **Biome skips Markdown files,** so it never rewrites the rule files by accident. D-002 is now Confirmed. Built.

**Not asked, because they have no effect on what customers see:**
- A suppression and an opt-in at the same moment could leave a subscribed contact who is also suppressed (D-008 question 3). Sending checks the suppression list anyway, so no mail goes out. A later change can lock the row to close the gap.
- The SES region stays a setting, with US East only at launch (D-010 question 1). This is the default in `CLAUDE.md`.

**Still open.**
- Postgres host, SES tenant fee and margin keep their defaults in `CLAUDE.md`.
- Please ask a lawyer about the compatibility API (D-016 item 15).
- The old entries D-005 to D-015, D-017 and D-019 to D-024 still say "Proposed" for their design details. Their open questions are answered here.

**Next changes these answers make:**
(a) Done: the link secret list (D-026).
(b) Done: the free-mailbox settings table (D-027).
(c) The Cloudflare side, which needs Hono, Zod and Wrangler. Mridu approved them. Started: the send limiter Durable Object is done (D-029), the queue job logic is done (D-030), the body store is done (D-031), and the queue Worker is done (D-032, without the Hyperdrive binding). The unsubscribe route and the `/switch` name reader are still to build.

## D-024: The unsubscribe link and the marketing guard

**Date:** 2026-12-22
**Status:** Proposed. Mridu asked for this ("Build the unsubscribe link and marketing headers"). It builds item 10 of D-018: our send code builds the link from config, the tracking host comes from config, and a customer cannot leave it out. The link format and the signing are the agent's design. Please review once.

The two headers, `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`, were already in the email builder (D-009). What was missing was the link itself, and a rule that stops a marketing email going out without one. Both are in `packages/email` now.

- **The link:** `https://<tracking host>/unsubscribe/<message ID>.<signature>`. `buildUnsubscribeLink(config, messageId)` makes it.
  - **The host comes from config** (`baseUrl`). It must be https. It can have a path, such as `https://links.example.com/t`. No query, no fragment and no login. Nothing in the code names a domain.
  - **The link holds our message ID, never an email address.** So a log line with a link in it holds no personal data. The route that receives it will find the account and the contact from the message.
  - **The signature is HMAC-SHA256** over `unsubscribe:<message ID>`, made with a secret from config (`secret`, at least 32 characters). It uses the Web Crypto API that Node and Workers already have, so there is no new package. Nobody can make a link for a message that is not theirs. The words `unsubscribe:` keep this signature from fitting any other use of the secret.
  - **The same message always gets the same link,** so a retry builds the same email.
  - **A link does not expire.** Mail is read for months.
- **Reading a link:** `readUnsubscribeToken(config, token)` takes what follows `/unsubscribe/` and gives back the message ID, or `null` for anything wrong. It never says why. Only the exact spelling we wrote is accepted, so each message has one link. A test found that the last character of a signature has spare bits, so two spellings used to decode to the same bytes. It was not a forgery, but I fixed it.
- **A bad setting throws,** with a message that never holds the secret. A bad host or a short secret is a mistake in our own settings, so it should stop at start-up and not be hidden in a result.
- **The guard:** `buildRawMime` now needs a `stream`. A `marketing` email with no `unsubscribe` link is refused with `missing_unsubscribe`, field `unsubscribe`. Any value that is not plainly `transactional` counts as marketing, so a wrong value cannot skip the rule. A transactional email needs no link and is not held by this rule.
- **The format is permanent.** Links in mail that is already sent must keep working for good. A test calculates the signature with Node's own crypto library and compares it, so the format cannot change by accident.

**What this does not do yet.**
- **The route.** It needs Hono, which is not added yet. When it is built, a `GET` must only show a page, and a `POST` must unsubscribe, because link scanners open every link in a mail with a `GET` (see the Gotchas in `CLAUDE.md`). The `POST` calls `suppressAddress` with the reason `unsubscribe`.
- **The queue job** that calls `buildUnsubscribeLink` and then `buildRawMime` for marketing mail. Nothing sends marketing mail yet.
- **Where the settings come from.** The caller loads `baseUrl` and `secret` from its environment. No app exists yet.
- **A `mailto:` option.** The builder can write one, but this function does not make it, because no mailbox is set up to receive it.

Open questions for Mridu:
1. **A changed secret breaks every link already sent.** Should the reader accept a list of secrets, the newest first, so the secret can be changed later? I think yes before launch. It is a small, additive change. I did not build it because nothing is live yet.
2. **Is `/unsubscribe/` the right path on the tracking host?** It is permanent once mail goes out. I chose a plain, clear word.
3. **Should a link ever expire?** I think no, because a person who reads old mail should still be able to leave.

## D-023: Refusing text-direction characters in a from name

**Date:** 2026-12-22
**Status:** Proposed. Mridu asked for this ("Refuse right-to-left override characters in names"), which answers question 1 of D-022. Which characters count is the agent's choice. Please review once.

A from name can no longer have a character that changes the text direction. A name such as `Example` + U+202E + ` moc.elpmaxe@pleh` makes an inbox show the end of the name backwards. That can hide the end of a name, or make it read like an address. Both places that check a name now refuse it:

- `createSenderIdentity` in `packages/core`, with the error `invalid_from_name` and field `fromName`.
- `buildRawMime` in `packages/email`, with the same error and field. The builder is a separate boundary and does not trust the caller.

**Which characters:** nine, in two blocks.
- **U+202A to U+202E:** the embeddings and overrides (left-to-right embedding, right-to-left embedding, pop, left-to-right override, right-to-left override).
- **U+2066 to U+2069:** the isolates (left-to-right, right-to-left, first-strong, pop).

You asked for the right-to-left override (U+202E). I refused the whole group, because the other eight can reorder text in the same way and a gap would be an easy way around the rule. If you want only U+202E, it is a one-line change.

**Which characters stay allowed:**
- **Arabic and Hebrew letters.** A shop in Cairo or Tel Aviv can name itself in its own language. Tests save and send both.
- **The plain left and right marks (U+200E and U+200F).** Real Arabic and Hebrew text uses them to place punctuation. They do not reorder a name.

**How it was checked.** One test for each of the nine characters in each place, so a gap in the list is caught. Tests also prove that Arabic, Hebrew and the plain marks are accepted, and that the builder writes them so a mail client reads the same name back. I also built three such emails and read them with Python's standard mail parser.

**What this does not do yet.** Names already saved are not re-checked. There are none yet, because nothing is live. The subject, and any other free text in a header, is not checked for these characters.

Open questions for Mridu:
1. **Should the plain marks (U+200E, U+200F, and U+061C, the Arabic letter mark) also be refused?** I think no: they do not reorder text, and refusing them could break real Arabic and Hebrew names.
2. **Should the subject refuse these characters too?** A subject is free text that people write, and a mail client already shows it in a separate line. I think no for now, and I would add a rule only if a real abuse shows up.

## D-022: Writing the from name in the email builder

**Date:** 2026-12-22
**Status:** Proposed. Mridu asked for this ("Write the display name in the email builder"), and D-018 asked for a quoting rule for names with commas, quotes and accents. The exact rule below is the agent's choice. Please review once.

`buildRawMime` in `packages/email` now takes an optional `fromName` next to `from`. So the name saved with a sender identity (D-020) can now reach an inbox. Nothing calls the builder with it yet, because the queue does not exist.

- **`from` stays a plain address.** A name inside `from` ("Example Shop <hello@example.com>") is still refused. The name goes in `fromName`, so the builder never has to guess where a name ends.
- **Four ways to write the name, by what is in it:**
  1. Plain words and single spaces go in as they are: `Example Shop <hello@example.com>`.
  2. A comma, a dot, `@`, `<`, `>` or a double space goes in quotes. A `"` and a `\` inside get a `\` in front. So `Shop @ Home <Sales>` stays one name, and the real address is always the last one.
  3. Accents, other scripts and emoji go in encoded words (the same method as the subject). The builder never cuts a character in two. The address then goes on its own line, so no line passes 78 characters.
  4. A name that is too long for one line, or that looks like an encoded word (it has `=?`), also goes in encoded words. The second case stops a mail client from reading a plain name as a code and showing different text.
- **The builder checks the name itself.** A control character (a line break, a tab, a null, or one of the Unicode control characters from `U+007F` to `U+009F`) is refused with `invalid_from_name`, field `fromName`. It does not trust `createSenderIdentity`, because the builder is a separate boundary and a name could come from somewhere else later.
- **Spaces at the start and the end are trimmed.** A name with only spaces counts as no name.
- **The Message-ID still uses the address's domain.** The name never touches it.

**How it was checked.** The tests read each header back the way a mail client does. I also built eight real emails (plain, quoted, a quote and a backslash, `@ < >`, accents and emoji, a long name, an encoded-word look-alike, and 30 emoji) and read them with Python's standard mail parser. All eight gave back the exact name, one address and no extra headers.

**What this does not do yet.** Nothing in `sendTransactional` builds the email. The queue job will pass `messages.from_name` as `fromName`. The unsubscribe link and the marketing headers are a separate piece.

Open questions for Mridu:
1. **Should a name be allowed to use right-to-left override characters** (such as `U+202E`)? They can make a name read backwards and hide the end of it. Neither `createSenderIdentity` nor the builder refuses them now. I think both should refuse them, as a small change in the next piece.
2. **Is a limit of about 78 characters per line for the From header the right choice?** It matches the subject. It means a long name always uses encoded words. I think that is safest and costs nothing.

## D-021: Sending with a sender identity

**Date:** 2026-12-22
**Status:** Proposed. Mridu asked for this ("Use the sender identity in the send"), which answers question 2 of D-020. The details below are the agent's choices. Please review once.

`sendTransactional` now takes a sender identity (D-020), so a send has a from name as well as a from address.

- **The input has two ways to say who it is from:** a plain address in `from`, or a sender identity in `senderId`. Give one of them, not both and not neither. Anything else is refused with `invalid_sender`. The plain address still works as before, so nothing that called it breaks.
- **An identity gives the address, the name and the domain.** The send uses the identity's domain, so a customer cannot send as one identity from another domain. An identity of another account, or one that does not exist, is refused with `sender_not_found` and looks the same either way.
- **Every other check is the same for both ways.** The domain must be verified. A free mailbox is refused, and for an identity this is checked again at send time, because the free-mailbox list can change after an identity was saved. A recipient blocked from all mail is refused. An unsubscribe does not block it (D-017). A paused transactional stream refuses it. Tests prove an identity skips none of them.
- **The message keeps the name.** A new nullable column, `messages.from_name`, holds the name as it was when the email was queued. A later change to the identity does not change the message. The migration is additive: one column. A message sent from a plain address has no name.
- **Errors name the field** `senderId` for an identity and `from` for a plain address.
- The activity log still names the message by ID only. It holds no address and no name.

**What this does not do yet.** The email builder cannot write a display name, so the name is saved but not yet shown in an inbox. The queue does not exist. The message does not point back to the identity, only to the domain, the address and the name.

Open questions for Mridu:
1. **Should the display name in a plain `from` be read too?** The compatibility API at `/switch` will get from values like `Example Shop <hello@example.com>`. Parsing that is a separate piece. I think it is needed before `/switch` works.
2. **Should a message also point back to its identity** (a `sender_id` column)? It would help to find all mail from one identity. It is not needed now, and it would make removing an identity harder. I think not yet.

## D-020: Sender identities

**Date:** 2026-12-22
**Status:** Proposed. It builds item 8 of D-018. Mridu said the from domain, from email and from name live "in settings or wherever you think", so the design is the agent's. Please review once.

An account can now save who its email comes from: a from email on one of its own domains, and a from name. Nothing sends with one yet.

- **A new table, `sender_identities`** (`snd_` IDs, added to the table in `CLAUDE.md`). One row has the account, the domain, the from email and the from name. The migration is additive: one new table. A foreign key on the account and the domain together means a domain from another account is refused by the database too.
- **One identity for each from email in an account.** A second try with the same address is refused with `sender_exists`. Nothing is overwritten, and the first name stays. Two accounts may use the same address on their own domains.
- **`createSenderIdentity` in `packages/core`** checks, in this order: the from email is a valid address; the from name is 1 to 100 characters after trimming; the domain belongs to the account (another account's domain looks the same as one that does not exist, `sender_domain_not_found`); the domain is not a free mailbox (`sender_domain_not_allowed`); and the from email is exactly on that domain, with no subdomain (`sender_not_on_domain`). It saves the row and logs `sender.created` by ID, with no address and no name in the log.
- **The domain does not need to be verified yet,** so a customer can set up while DNS waits. Sending still needs a verified domain. That check is in `sendTransactional` and has not changed.
- **A from name cannot have a control character, `@`, `<` or `>`.** A control character is the way to inject a header line. The other three let a name pose as an address in an inbox, such as "Support <help@bank.example>". A comma, a quote, an accent and other scripts are fine, and the email builder will need a quoting rule for them.
- It is safe to call five times at once: one identity, one log entry.

**What this does not do yet.** `sendTransactional` still takes a plain `from` address. It does not use an identity and it does not save the name. The email builder cannot write a display name. There is no way to change or remove an identity. Who may call this is not checked, because roles come with auth.

Open questions for Mridu:
1. **Is the rule for a from name too strict?** I refuse `@`, `<` and `>` to stop a name from posing as an address. A real name like "Shop @ Home" would be refused. I think the safety is worth it.
2. **Should the next change make `sendTransactional` take an identity,** and save the from name on the message? That needs one new column on `messages` (additive). I think yes, because a real send needs the name.
3. **May one domain have many identities?** It can today (`hello@`, `billing@`, `support@`). I think that is right.

## D-019: The auto-pause settings and the transactional bounce check

**Date:** 2026-12-22
**Status:** Proposed. It builds items 12 and 14 of D-018, which Mridu confirmed. The details below are the agent's choices. Please review once.

`checkAutoPause` now judges the hard bounce rate of the transactional stream, as well as complaints. D-015 said it judged complaints only. This replaces that.

- **The numbers,** in `DEFAULT_AUTO_PAUSE_SAMPLES` in `packages/safeguards`, next to the rates from `CLAUDE.md`: a minimum of 1,000 emails for complaints, a minimum of 200 emails for bounces, and a bounce window of the latest 500 emails. Callers can pass other numbers, so a test or a later settings page can change them. No settings page exists yet.
- **A separate bounce minimum.** `AutoPauseConfig` has a new, optional `minBounceSample`. If it is left out, the bounce rate uses `minSample`, as before. The new bounce check requires it.
- **The window.** The check looks at the latest 500 emails of the transactional stream that left the queue (`sent`, `delivered`, `bounced` or `complained`), newest first by their creation time. It counts the messages in that window that have a hard bounce event. One message counts once, even if SES sends the bounce twice. A soft bounce does not count.
- **At 4%, 8 hard bounces in 200 emails pause the stream.** The reason saved is `bounce_rate`. If both rates are over their limit, the saved reason is `bounce_rate`, and the result lists both.
- **A mistake is refused.** If the bounce minimum is bigger than the window, `checkAutoPause` throws, because the bounce check could never fire. This is the problem that appeared when Mridu asked for 1,000 and 500 at once.
- **Marketing bounces are not judged.** Marketing is judged per send, and that needs broadcasts. A marketing stream's result has `bounceWindow: null`.
- No migration, no API change, no new package.

Open questions for Mridu:
1. **What does a lifted pause count from?** Lifting is not built. When it is, the same old bounces and complaints would pause the stream again at once. I think a lifted pause should count only mail sent after the lift. This needs a rule in `checkAutoPause`.
2. **Should the 500 email window also have an age limit?** A stream that was quiet for months would be judged on old mail. The job only checks streams that sent mail since the last check, so it is not a problem today. An age limit would be extra code.

## D-018: Mridu's second round of answers

**Date:** 2026-12-22
**Status:** Confirmed by Mridu in the session, as listed. Item 8 is partly the agent's design, as Mridu allowed ("settings or wherever you think").

These answers close open questions in D-009, D-010, D-011, D-015 and D-017, and two in D-006 and D-008. Nothing here is built unless it says so.

**Suppression and pauses (D-014, D-017)**
1. **A widened suppression changes its reason** to the new one. The first entry stays in the activity log. This is how it works today (D-017 question 1).
2. **An unsubscribed person may opt in again later,** with new proof of consent and a person's approval. It goes through the approval gate. Nothing is built, and nothing re-adds a suppressed address until then (D-017 question 2, D-008 question 1).
3. **When a stream pauses, owners and admins get an email at once, and the dashboard shows a banner** with the reason until a person lifts the pause. (Not built.) (D-015 question 3)

**Sending (D-009, D-010, D-011)**
4. **Transactional goes first** when both streams wait for the send rate. (Not built.) (D-011 question 1)
5. **One limiter for our whole SES account, plus a cap for each account.** The caps are settings. (Not built.) (D-011 question 2)
6. **The warm-up cap comes from a table of daily limits in settings.** The code holds no numbers. The agent proposes a safe starting list in the PR that builds it. (D-011 question 3)
7. **Only errors that say the whole account cannot send pause a stream:** `AccountSuspendedException` and `SendingPausedException`. A throttle or a bad address does not. The list is a setting and can grow. They become the pause reason `ses_block`. (Built for the transactional queue: D-053.) (D-010 question 2)
8. **Sender identity has three parts: the from domain, the from email and the from name.** Mridu said they live "in settings or wherever you think".
   - The agent's design (Proposed): a table of sender identities for each account. Each one belongs to a verified domain. The from email must be on that domain. The from name is the display name.
   - So display names are in the first release. The email builder needs a quoting rule for names with commas, quotes and accents, and it must refuse line breaks. (Not built.) (D-009 question 1)
   - The new table needs an ID prefix. The agent proposes `snd_` and adds it to `CLAUDE.md` in the PR that builds it.
9. **Our message ID travels as an SES tag.** The code already does this. No other column is needed (D-009 question 2).
10. **Our send code builds the unsubscribe link** from config. The tracking host comes from config too. A customer cannot leave it out. (Not built.) (D-009 question 3)

**Access (D-006, D-008)**
11. **Every core function takes the caller (a person or a key) and checks its role or scope itself.** The API, the MCP server and the dashboard cannot skip a check. It comes with the auth work. (D-006 question 3, D-008 question 4)

**Auto-pause numbers (D-013, D-015)**
12. **The bounce check needs its own minimum.** Mridu asked for a minimum of 1,000 emails and a bounce window of the last 500 emails. One minimum of 1,000 would make the bounce check impossible, because 500 is less than 1,000. Mridu chose:
   - The complaint check keeps its minimum of 1,000 emails.
   - **The bounce check has its own minimum of 200 emails.** It looks at the last 500 emails of a stream. At 4%, 8 hard bounces pause the stream.
   - Both minimums are settings. The bounce window is a setting.
   - This covers the transactional stream. Marketing is judged per send, and that waits for broadcasts.
13. **The auto-pause job runs every 5 minutes,** and only for streams that sent mail since the last check. The time is a setting. **Built:** see D-049. (D-015 question 2)
14. **Next piece to build:** the auto-pause settings and the bounce check (item 12). That is the next PR.

**Still open**
- D-005 to D-008: any question not named above, such as whether a note is proof enough of consent.
- D-013 question 3 is answered by D-016 (an owner or admin lifts a pause).
- Postgres host, SES region at launch, SES tenant fee and margin keep their defaults in `CLAUDE.md`.

## D-017: Suppression scope

**Date:** 2026-12-22
**Status:** Proposed. It builds item 7 of D-016, which Mridu confirmed. The details below are the agent's choices. Please review once.

An unsubscribe now blocks marketing only. A bounce or a complaint blocks all mail. Before this, every suppression blocked all mail, so an unsubscribe from a newsletter would also have stopped a password reset. That broke the promise that transactional mail is never held.

- **A new column, `suppressions.scope`,** with the values `all` and `marketing`. The default is `all`, the safe side. The migration is additive: one type and one column. Rows saved before this keep `all`. No production data exists yet, so I did not change old rows.
- **The reason picks the scope.** `unsubscribe` is `marketing`. `bounce`, `complaint` and `manual` are `all`. A caller cannot pick a scope that does not fit the reason.
- **There is still one row per address per account.** A worse reason widens the row. A bounce, a complaint or a manual entry on an unsubscribed address changes the scope to `all` and the reason to the new one. The activity log says `address.suppression_widened`, and it still holds the first entry, so no history is lost. An unsubscribe on an address that is already blocked changes nothing.
- **`sendTransactional` stops only on scope `all`.** An unsubscribed address still gets a password reset. A bounced or complained address does not.
- **`recordOptIn` still refuses any suppressed address,** both scopes. Nothing re-adds a suppressed address, so an unsubscribed person cannot be added back to marketing.
- **The marketing send path does not exist yet.** When it does, it must refuse both scopes.
- Tests prove the scope for each reason, the widening, five calls at once, a repeat unsubscribe, and that a transactional send works after an unsubscribe. I broke the code five ways on purpose and each break failed a test.

Open questions for Mridu:
1. **Should the reason change when a row widens?** I think so, because `bounce` is the reason that now blocks all mail. The first entry stays in the log. The other choice keeps `unsubscribe` as the reason and adds a column for the widening.
2. **Should an unsubscribed person be able to opt in again later, with proof?** The rule says nothing re-adds a suppressed address, so today they cannot. Many senders allow it when the person asks. That needs a decision and an approval step. I built nothing for it.

## D-016: Mridu's answers to the open questions

**Date:** 2026-12-22
**Status:** Confirmed by Mridu in the session, as listed. Item 15 (the name of the compatibility path) was left to the agent twice: first "you do best", then "you suggest and use it". The agent chose `/switch`. The first choice, `/compat`, was replaced the same day.

Mridu answered 16 questions. Fifteen took the agent's recommendation. One was left to the agent. This entry is the one place that holds the answers. Nothing here is built yet unless it says so.

**Auto-pause (D-013, D-014, D-015)**
1. **A transactional stream may pause** on its own numbers. A person is alerted at once. (Built: the pause. Not built: the alert.)
2. **An owner or an admin may lift a pause,** through the approval gate. A developer, a marketer or an agent key never can. (Built in `packages/core`: D-052. No route yet.)
3. **`minSample` is 1,000 emails.** It goes in settings. The caller passes it to `evaluateAutoPause`. (Not built: the setting.)
4. **A soft bounce does not suppress an address** (D-012). This is how the code works today.
5. **A complaint counts when it arrived in the last 30 days,** even if its message is older (D-015). This is how the code works today.
6. **The bounce rate for the transactional stream uses the last 500 emails of that stream.** A marketing broadcast is judged per send, as before. (Not built: `checkAutoPause` judges only complaints today.)

**Suppression and storage (D-005, D-006, D-007)**
7. **An unsubscribe blocks marketing only.** A bounce or a complaint blocks all mail. This needs a small, additive change: a scope on each suppression, and `sendTransactional` must block only the scope "all". Today every suppression blocks all mail, so an unsubscribe would wrongly stop a password reset. (Built: D-017.)
8. **Suppressions are per account.** No list is shared between customers. This is how the code works today.
9. **Email bodies go to R2,** and Postgres keeps only the key. (Not built. It needs Wrangler and an R2 bucket.)

**Roles, approvals and checks**
10. **The roles are owner, admin, developer and marketer.** There is no viewer. This settles Known conflict 1.
11. **A signed approval link lasts 24 hours.** An expired link needs a new one. This settles Known conflict 2.
12. **The pre-send check blocks only on legal must-haves and on marketing sent as transactional.** Any other problem, such as a broken link, is a warning that a person may accept. This settles Known conflict 3.

**Billing and limits**
13. **Over a plan's contact count:** keep sending, warn, and move the plan up at the next bill. A billing limit never holds mail.
14. **The 30 email marketing ceiling is per contact.** No single person gets more than 30 marketing emails. This is **not** the planning default (pooled). Check `docs/BILLING.md` when it is written, because it may assume pooled.

**Product**
15. **The public API.** Mridu said: "you do best but dont include words or paths like resend, we might get into law suits".
   - The host is `api.altsend.dev`. The product API is `/v1`. This follows `CLAUDE.md`. The host comes from config, not from code.
   - **The compatibility path is `/switch`.** Customers set their base URL to `https://api.altsend.dev/switch` and keep their key format. The paths and bodies below it are the shapes they already use.
   - The name of the other sender does not appear in a public path, a public doc, marketing or a code name. It appears only here, so engineers know which shapes to copy. `CLAUDE.md` points to this entry.
   - No `/resend` code exists, so this renames nothing that customers can see. `CLAUDE.md`, `AGENTS.md`, `docs/ROADMAP.md` and the two skills are updated in this change.
   - **Please ask a lawyer** whether copying the request and response shapes is fine, and how the product may say "works with" in public. A new name does not settle that question.
16. **No hosted sign-up forms for the first release.** Opt-ins come in through the API, the dashboard and imports, each with a source and a note. Double opt-in comes later with the forms.

**Still open (not asked yet)**
- Who may call each `packages/core` function (D-008).
- The display name rules, the message-ID tag and who builds the unsubscribe link (D-009).
- The SES region setting, and which SES errors map to `ses_block` (D-010).
- Send limiter: priority, one limiter per account or shared, and how the warm-up cap grows (D-011).
- How often the auto-pause job runs, and who is told on a pause and how (D-015).
- Postgres host, SES region at launch, SES tenant fee and margin keep their defaults in `CLAUDE.md`.

**Next changes these answers make:** (a) the suppression scope, with its migration and tests; (b) the minimum-sample setting; (c) the 500-email bounce check; (d) the per-contact ceiling; (e) roles and the 24 hour link, when auth is built.

## D-015: Counting complaints and pausing a stream

**Date:** 2026-12-22
**Status:** Proposed. Mridu said to go with the agent's defaults. Please review once.

`checkAutoPause` in `packages/core` joins the earlier pieces. It counts one stream's mail and complaints in Postgres, applies the D-013 rules and calls `pauseStream` (D-014) when they say so. It is the body of the job that will run on a schedule. The job itself is not built.

- **Mail counted:** this stream's messages in this account from the last 30 days that left the queue: `sent`, `delivered`, `bounced` or `complained`. A `queued` or `failed` email is not mail that SES took.
- **Complaints counted:** this stream's messages with a complaint event in the last 30 days. One message counts once, even when SES sends the complaint twice. A soft bounce is not a complaint.
- **Only the complaint rate is judged.** A bounce rate needs "one send", and that is not defined yet for transactional mail (D-013 question 2). The function leaves the bounce rate out. It is a gap, and the code says so. **D-019 closes this gap for the transactional stream.**
- **Only that stream pauses,** and only that account. A pause records the reason `complaint_rate`.
- **It is safe to run again and again.** A second run finds the first pause (`alreadyPaused`).
- **`now` is passed in,** so tests choose the time. `minSample` and the two rates come from the caller as settings (D-013). The real rate of 0.08% is tested at the edge: 1 complaint in 1,250 emails pauses, and 1 in 1,251 does not.
- **The 30 day window uses the message time for mail and the event time for complaints.** An old message with a new complaint counts as a complaint but not as mail sent. This can push the rate up a little. I think it is the safer error, but please confirm.
- It does not tell anyone. Telling the account is the next piece.

Open questions for Mridu:
1. The window rule above: should a complaint count only when its message is also inside the window?
2. How often should the job run, and per account or in one sweep? A large account may need counts kept as totals, not counted each time. `CLAUDE.md` says to derive active contacts from send records, so I counted from the records.
3. Who is told when a stream pauses, and how (email, dashboard banner, both)? The send path says only "check your email", so the email must exist.

## D-014: Stream pauses

**Date:** 2026-12-22
**Status:** Proposed. Mridu said to go with the agent's defaults. Please review once.

This is the place where an auto-pause is stored and where `sendTransactional` looks for it. The rules that decide a pause are in D-013. The job that counts the mail and calls this comes later.

- **A new table, `stream_pauses`** (`pau_` IDs, added to the table in `CLAUDE.md`). One row per pause: the account, the stream, the reason (`bounce_rate`, `complaint_rate` or `ses_block`), the time, and `lifted_at`. The migration is additive: one type, one table, one index.
- **One active pause per stream per account.** A partial unique index (`lifted_at` is empty) enforces it. A lifted pause stays as history, and a new pause can follow it. I added `lifted_at` now so lifting later needs no change to the index. Nothing sets it yet.
- **`pauseStream` in `packages/core`** saves a pause and logs `stream.paused.<stream>` by ID. It is safe to repeat: the first pause and its reason stay, and five calls at once make one pause.
- **`sendTransactional` now refuses with `stream_paused` when the transactional stream is paused.** It reads only the transactional stream's own pause. A marketing pause never stops transactional mail, and tests prove it. A refused send saves nothing, not even a contact. A repeat of a send that was accepted before the pause still returns the first answer.
- Another account's pause has no effect.

**What this does not do yet.** The email already in the queue is not stopped by this. The queue job must check the pause before it calls SES. There is no job that decides to pause. **There is no way to lift a pause.** Lifting must go through the approval gate, which is not built. Until it is, a pause can only be lifted by hand in the database.

Open questions for Mridu:
1. This is the only way left to stop transactional mail, as `CLAUDE.md` allows ("that stream's own auto-pause"). Is a plain refusal right, or should the sender get a softer message? Right now the message says to check email or contact support, and no email is sent. Please confirm the wording and who is told.
2. Who may lift a pause: an owner only, or an admin too? It needs the approval gate.
3. `ses_block` as a reason: which SES errors map to it (D-010 question 2)?

## D-013: Auto-pause rules in `packages/safeguards`

**Date:** 2026-12-22
**Status:** Proposed. Mridu said to go with the agent's defaults. Please review once.

`evaluateAutoPause` in `packages/safeguards` says if a stream must pause. It is pure code: it gets counts and returns an answer. It reads no database and changes no state. A later change counts the mail, saves the pause and tells the account.

- **The two rates are the ones in `CLAUDE.md` hard rule 4,** exported as `DEFAULT_AUTO_PAUSE_RATES`: a bounce rate of 4% per send, and a complaint rate of 0.08% over 30 days. The function takes them as settings, so a test can use others, but the real values are these. Loosening them needs a decision approved by Mridu.
- **Bounce rate is per send:** hard bounces as a share of that send's recipients. **Complaint rate is per stream over 30 days:** complaints as a share of the mail sent. Soft bounces do not count (D-012).
- **"At or above" pauses.** A rate of exactly 4% pauses. This is the safer reading of "4%". Tests cover the exact edge.
- **A small sample never pauses.** `minSample` is the fewest emails a rate needs. One bounce out of one email is 100%, and it must not pause an account. **I set no default for `minSample`.** The caller must pass it from settings. It is a new number and it can only delay a pause, so please set it.
- **Each stream is judged on its own numbers.** The function does not know about streams. The caller passes one stream's counts, and only that stream pauses. A marketing pause never stops transactional mail.
- No mail means no rate (`null`) and no pause.
- Bad settings or bad counts throw, because they are bugs in our code or config.

Open questions for Mridu:
1. What should `minSample` be? Today there is no default.
2. Per send for bounces: what is "one send" for transactional mail, which has no batches? The caller could use the last N transactional emails or the last hour. This needs a rule before the transactional stream can be judged on bounces.
3. Should a pause by itself stop the stream, or also need a person to lift it? Lifting a pause should go through the approval gate. `docs/DELIVERABILITY.md` does not exist yet.
4. A pause on the transactional stream blocks transactional mail, which the product promises never to hold. `CLAUDE.md` allows "that stream's own auto-pause". Please confirm that is what you want for transactional.

## D-012: Recording delivery, bounce and complaint events

**Date:** 2026-12-22
**Status:** Proposed. Mridu said to go with the agent's defaults. Please review once.

`recordEmailEvent` in `packages/core` saves what happened to one email after we sent it. It is the base for the SES events path. The edge Worker will verify an SES event and call this. Verifying is not done here. (Built in D-037.)

- **A new table, `email_events`** (`evt_` IDs). One row per event: the message, the type, a key from the source, the time the source gave, and the time we saved it. The same key twice in one account is one event, enforced by the database. The message must be in the same account, also enforced by the database. The migration is additive. It adds one type, one table and one unique key on `messages (account_id, id)`, which cannot fail because `id` is already unique. Drizzle wrote the new foreign key before the unique key it needs, so I moved that one line by hand. The migration test caught it.
- **Types:** `delivered`, `hard_bounce`, `soft_bounce`, `complaint`. (`reject` and `delivery_delay` were added in D-055.)
- **Hard bounces and complaints suppress the address at once**, with the reason `bounce` or `complaint`. The address comes from our own contact row, never from the event. The first suppression reason stays.
- **A soft bounce does not suppress.** It is saved and the status stays. A full mailbox is not a reason to block an address forever. This is my answer to D-007 question 2. Please confirm.
- **The status only moves up:** queued, sent, delivered, bounced, complained. SES events can arrive late or out of order, so a late "delivered" cannot undo a bounce. A complaint is the last word. The rule is in one SQL statement, so two events at once cannot undo each other.
- **Safe to repeat.** The suppression runs first, and runs again on a repeat. If a first try died half way, a second try finishes the job. Five copies at once make one event and one suppression.
- The activity log gets `email.<type>`, naming the message by ID. It holds no address.
- Another account's message is `message_not_found`, never "forbidden".

Open questions for Mridu:
1. Should a hard bounce on a transactional message also suppress marketing to that address? Today a suppression covers all mail to that address in that account (D-007).
2. Should a "transient" SES bounce that keeps repeating become a suppression after some number of tries? That belongs to auto-pause and `docs/DELIVERABILITY.md`.
3. Opens and clicks are not here. Apple Mail Privacy Protection fakes opens, so they need their own rule (`CLAUDE.md` gotchas).
4. The bounce and complaint rates for auto-pause can be counted from this table. That is the next step for the safeguards.

## D-011: The send limiter rules, in `packages/safeguards`

**Date:** 2026-12-22
**Status:** Proposed. Mridu said to go with the agent's defaults. Please review once.

`trySendSlot` in `packages/safeguards` decides if one SES send may go now. It is pure code: no clock, no storage, no network. The caller passes the time and the saved state, and saves the state it gets back. The rate-limiter Durable Object will be that caller. It handles one request at a time, so two sends cannot take the same slot. The Durable Object itself comes later, with Wrangler.

- **Account send rate:** a token bucket. Settings: `ratePerSecond` and `burst`. Both streams use it, because SES sets this limit for the whole account. A send over the limit gets `retryAfterMs` and waits. It is not dropped.
- **Marketing daily cap:** setting `marketingDailyCap` (a whole number, or `null` for no cap). It counts per UTC day. Only marketing uses it. A capped marketing send takes no rate slot and is told to wait until the next UTC midnight.
- **Transactional is never held by the marketing cap.** Tests prove it, including with a cap of 0. This follows hard rule 3 in `CLAUDE.md`.
- **All numbers come from settings.** This PR sets none. The warm-up schedule (how the cap grows by day) and the real SES rate are not decided here.
- A clock that goes back counts as no time passing, and never resets the day.
- Bad settings throw, because a wrong setting is a bug in our config, not a user error.

Open questions for Mridu:
1. Should transactional mail go first when both streams wait on the rate? Today it is first come, first served. Marketing sends go through their own queue, so a big broadcast should not starve transactional. A later change can add priority.
2. Does one account share one limiter, or does each customer get its own cap? `CLAUDE.md` says SES per-customer cost is unknown. The caller picks the state, so either works.
3. How does the warm-up schedule grow the cap by day? It belongs to `docs/DELIVERABILITY.md`, which does not exist yet.

## D-010: SES client in `packages/email`

**Date:** 2026-12-22
**Status:** Proposed. Mridu said to go with the agent's defaults. Please review once.

`sendRawEmail` in `packages/email` sends one raw email through SES v2 (`SendEmail`). It is the first use of `aws4fetch`, which is now a dependency of `packages/email` at an exact version (`1.0.20`).

- **One request, no retry.** SES `SendEmail` is not safe to repeat blindly. `aws4fetch` retries by itself when you use its `fetch`, so this code uses only its `sign` and sends the request itself. The queue job decides whether to try again.
- **Every error says whether a retry could work (`retryable`) and whether SES may have taken the email anyway (`maybeSent`).** A network failure and a server error both set `maybeSent`. The caller must record the attempt before it retries, so one email is sent once.
- **Error codes:** `ses_invalid_request`, `ses_auth`, `ses_throttled`, `ses_rejected`, `ses_unavailable`, `ses_network`, `ses_bad_response`. The result may also carry SES's error name (for example `MessageRejected`), but only when it is a plain name.
- **No personal data in errors.** SES's own message text can name an address, so it is never passed on. An error holds no address and no key. The code never logs.
- **Our message ID goes to SES as a tag** named `message_id`. That answers D-009 question 2: an SES event can be matched to our `msg_` row even if SES changes the `Message-ID` header. The configuration set name is a setting. Production must set it, because events reach us through it.
- **Not here:** the rate-limiter Durable Object (every SES call must come through it), warm-up caps, suppression checks, and the queue job. This file only speaks to SES. It takes `fetch` as an argument, so tests never call SES.
- **Credentials are passed in as settings.** Nothing is stored in the repo. How they are encrypted and loaded belongs to the secrets work (`docs/SECURITY.md`, not written yet).

Open questions for Mridu:
1. Should the SES region be a setting only, or one per account later? CLAUDE.md says US East only at launch. The code takes the region as a setting.
2. Which SES errors mean "SES blocked us" and must pause the stream (for example `SendingPausedException`, `AccountSuspendedException`)? Today they are all `ses_rejected`. The auto-pause work should decide.

## D-009: Four packages approved, and the raw email builder

**Date:** 2026-12-22
**Status:** Confirmed for the packages (Mridu said "Yes, add those four packages"). Proposed for the builder.

**Packages.** Mridu approved Hono, Zod, Wrangler and aws4fetch. Each is added in the PR that first uses it, not before. This PR adds none of them.

**Raw email builder.** `buildRawMime` in `packages/email` builds one raw email for SES. It has no I/O and no dependency. The same input gives the same email.

- Headers: `Date`, `From`, `To`, `Subject`, `Message-ID` (made from our message ID and the sender domain) and `MIME-Version`. Lines end in CRLF.
- Bodies are base64 with lines of at most 76 characters. Text only, HTML only, or both as `multipart/alternative` with the text first.
- A subject with non-English text or over 70 characters is encoded (RFC 2047) and folded so no line passes 78 characters. A character is never cut in two.
- Marketing mail passes an `unsubscribe` link. The builder then adds `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`. The link must be `https://`. Transactional mail passes none.
- A line break in the subject, an address or the message ID is refused, so text cannot add its own headers. Errors use the same shape as core: `code`, `message`, `field`.

Open questions for Mridu:
1. Only plain addresses work for now (`reader@example.org`). Display names ("Example Shop <hello@example.com>") need a quoting rule. Is a display name needed for the first release?
2. SES may replace the `Message-ID` header with its own. Our message ID must also travel another way, for example as an SES message tag. That belongs to the SES call.
3. Who builds the unsubscribe link, and what is the tracking host? `CLAUDE.md` lists the tracking host as a known conflict. The builder takes the link as input, so it does not depend on the answer.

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
**Status:** Confirmed by Mridu in the session (D-025 item 17).

Biome 2 also formats Markdown. It wanted to rewrite tables in `CLAUDE.md`, `AGENTS.md` and the skill files. Those files are the rules, so we do not reformat them as a side effect of a lint run. `biome.json` skips `*.md`. The guard hook folder `.claude/hooks` is skipped too.

## D-001: Phase 0 scope and first dev dependencies

**Date:** 2026-12-19
**Status:** Confirmed by Mridu in the session.

`docs/ROADMAP.md` did not exist, so Phase 0 had no written scope. Mridu chose: scaffold plus starter docs, with no `packages/ids` code yet.

Mridu approved five root dev dependencies, pinned to exact versions: `typescript`, `turbo`, `@biomejs/biome`, `vitest`, `@types/node`. No runtime packages were added.

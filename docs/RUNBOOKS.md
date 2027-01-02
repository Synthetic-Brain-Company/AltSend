# Runbooks

**Status: Proposed.** Mridu has not confirmed this page. Each runbook says what to do when something goes wrong. It uses only the routes, jobs and settings that exist today. Steps marked **by hand** are not in the code: a person does them in Cloudflare, AWS or GitHub. The rules are in `CLAUDE.md`, and they win if this page differs.

## Rules for every incident

- **Production is CI-only.** Do not run a deploy, a rollback, a delete or a secret command from a terminal (CLAUDE.md, rule 1). To change a setting, use the Cloudflare dashboard. To change code, make a PR and let CI deploy it after Mridu merges.
- **Do not put an email address, a message body, a token or a key in a ticket, a chat or a log.** Use the IDs (`msg_...`, `acc_...`, `key_...`).
- **Write down** what you saw, what you did and the time. The activity log already holds every action of a person, an agent or a key (`GET /v1/activity`). A read is not written.
- **The log lines** of the Workers are JSON with an `event` name and counts. They hold no address, no body and no key. Search for the name in Cloudflare Workers logs. The names: `auto_pause`, `auto_pause_failed`, `sweep`, `marketing_sweep`, `queue_batch`, `marketing_queue_batch`, `marketing_queue_failed`, `ses_event`, `ses_events_batch`, `domain_check`, `body_cleanup`, `words_cleanup`, `scheduled_send`, `approval_expiry`, `pause_alert`, `api_error`, `api_not_set_up`, `auth_not_set_up`, `auth_error`, `edge_not_set_up`, `tracking_error`, `unsubscribe_error`.

---

## 1. A stream is paused

**What you see.** A customer says mail is not going out. `GET /v1/streams` shows the stream as paused. The owners and admins may have had a pause email (only if `PAUSE_ALERT_FROM` is set).

**Find the reason.** `GET /v1/streams/pauses` lists the pauses, and `GET /v1/streams/pauses/{id}` shows one. The reason is one of:

| Reason | Meaning |
|---|---|
| `complaint_rate` | 0.08% or more of the mail of the last 30 days got a complaint |
| `bounce_rate` | Transactional: 4% or more of the latest 500 emails hard bounced. Marketing: 4% or more of the emails of one broadcast hard bounced |
| `ses_block` | SES said that the whole account cannot send |

These are the only three reasons. There is no route to pause a stream by hand.

**Do this.**
1. **Do not lift the pause at once.** A pause protects the SES account of every customer. Lifting it without a fix can get the whole account blocked.
2. If the reason is `ses_block`: this is an AWS problem for all customers. Go to runbook 2.
3. Otherwise find the cause. Look at the recent bounces and complaints of that account (`GET /v1/events`). A bad list, an old list or a forgotten opt-in are common causes.
4. Talk to the customer. Tell them what happened in plain words and what they must fix.
5. When the cause is fixed, an **owner or an admin who is signed in** lifts the pause with `POST /v1/streams/pauses/{id}/lift`. A key cannot lift a pause (CLAUDE.md, rule 2).
6. After the lift, only mail that SES took after the lift counts in the next check. Watch the next auto-pause run (log event `auto_pause`, every 5 minutes).

**A pause on one stream never stops the other.** If transactional mail stopped because of a marketing pause, that is a bug. Write it down and stop. It breaks CLAUDE.md, rule 3.

---

## 2. SES blocked or limited the whole account

**What you see.** Many accounts have a stream paused with the reason `ses_block`. Or the log shows the SES error names from `SES_BLOCK_ERROR_TYPES`.

**Do this.**
1. **By hand:** open the SES console in AWS. Read the account status, the reputation dashboard and any message from AWS.
2. Do not lift the pauses yet. Each job that hits the block gives its claim back and waits, so no email is lost and none is failed. Queued mail stays `queued` in Postgres.
3. **By hand:** answer AWS with the cause and the fix. Ask for the sending to be restored.
4. When AWS says sending is allowed again, an owner or an admin lifts the pause on each account. There is no "lift all" route. Tell the customers.
5. If `SES_BLOCK_ERROR_TYPES` is not set, the block is not seen. Each email then fails for good with an SES error. Set it (runbook 9).

---

## 3. Bounces or complaints are rising

**What you see.** The auto-pause log shows a rate near the limit, or a customer asks why sending got slow.

**Do this.**
1. Ask which account, which stream and which send. Use `GET /v1/stats` and `GET /v1/usage`.
2. Hard bounces and complaints suppress the address at once. Check that the suppression list grows (`GET /v1/suppressions`). If it does not, SES news is not being saved. Go to runbook 4.
3. Look for an import or a broadcast of old addresses. A broadcast that is still sending can be stopped with `POST /v1/broadcasts/{id}/cancel`. Emails that are already saved and not sent are not sent.
4. Talk to the customer before the stream pauses on its own.

---

## 4. SES news is not arriving

**What you see.** Messages stay `sent` and never become `delivered`. Bounces do not suppress addresses. The dead-letter queue of the SES news (`altsend-ses-events-dlq`) is growing.

**Do this.**
1. Check the log of the `edge` Worker. `edge_not_set_up` means a setting is missing. A `401` means the key of the EventBridge connection does not match.
2. **By hand:** in AWS, open EventBridge. Check that the rule is on and the API destination points to the `edge` Worker path `/ses-events`. Check the failed-events queue in AWS. Events that EventBridge could not deliver are kept there for 14 days.
3. If the `edge` Worker works, check the `pipeline` Worker log for `ses_events_batch` errors.
4. The dead-letter queue of the SES news has a reader. It tries again every 10 minutes, up to 100 times (about 16 hours). Saving an event is safe to repeat, so a retry never doubles anything.
5. After 16 hours the news is deleted. Events that EventBridge still holds can be sent again **by hand** from AWS.

---

## 5. Emails stay `queued`

**What you see.** A customer says an email was accepted (`202`) but never sent.

**Check, in this order.**
1. **Is the stream paused?** A held job puts itself back every few seconds. The email goes out after the lift (runbook 1).
2. **Is the sender domain still verified?** `GET /v1/domains`.
3. **Is the address suppressed?** `GET /v1/suppressions`.
4. **Is the limiter set up?** Without `SES_RATE_PER_SECOND`, `SES_BURST` and `MARKETING_DAILY_CAP` in the `pipeline` Worker, the limiter throws and nothing sends.
5. **Is a marketing cap holding it?** The warm-up cap, `MARKETING_ACCOUNT_DAILY_CAP` or the monthly ceiling hold **marketing** only. They never hold transactional mail. If transactional mail is held by one of them, that is a bug (CLAUDE.md, rule 3).
6. **Did the queue lose the job?** The sweep (every 5 minutes) finds a saved email that no job has reached and puts a new job. Check the log event `sweep`. The queue dead-letter queues have no reader on purpose: the email stays `queued` in Postgres, and the sweep handles it.
7. **Is a claim stuck?** If a worker died after it claimed a message, the sweep fails the claim after `STUCK_CLAIM_MIN_AGE_MS`. The message is then `failed` with the code `outcome_unknown`. **Do not send it again by hand** before you check with SES: SES may have taken it. A later delivery event can still move it up to `delivered`.

---

## 6. A key leaked, or an agent acts wrong

**What you see.** A customer says a key is lost, or an agent does something it should not. Or the activity log shows calls that the customer did not make.

**Do this, fast to slow.**
1. **Pause the key** with `POST /v1/keys/{id}/pause` (the kill switch). A paused key is refused on every route at once. This is the first step, because it can be undone.
2. **Look** at what the key did: `GET /v1/activity` with the `actorId` filter set to the ID of the key. Every action of a key is in the log.
3. **Check the approvals.** An agent key can only ask. It cannot send a broadcast, release a hold, import over 1,000 contacts, delete or merge data, or remove a domain. Look at `GET /v1/approvals` for a pending request that should be rejected. A person rejects it with `POST /v1/approvals/{id}/reject`.
4. **Revoke** the key with `DELETE /v1/keys/{id}` when the customer is sure. A revoked key cannot come back. A new key is shown once and is stored only as a hash.
5. If a broadcast is sending that should not, cancel it (`POST /v1/broadcasts/{id}/cancel`).
6. If the sign-in of a **person** is in doubt: remove them with `DELETE /v1/team/members/{id}` (an owner or an admin, as a signed-in person). They cannot open the account on the next call. Their keys stay, because keys belong to the account: revoke those by hand (D-149).

**If an agent key sent a broadcast or released a hold without a person, that breaks CLAUDE.md, rule 2.** Pause every key of the account, write it down, and stop. Do not fix it alone.

---

## 7. A customer asks to be deleted, or an address complains

1. **An address that wants no more mail:** an unsubscribe link blocks marketing at once. A complaint blocks all mail. Nothing re-adds a suppressed address.
2. **A person who asks us to remove their data:** this is a delete, so it goes through the approval gate and needs an owner or an admin of the account (`docs/SAFEGUARDS.md`). Do not delete rows by hand.
3. **Manual removal of a block** from the suppression list is an open question (see `docs/DECISIONS.md`). It conflicts with "Nothing re-adds a suppressed address". Do not do it by hand until Mridu decides.

---

## 8. A job on the timer fails

The timer runs eight jobs every 5 minutes, and a failure in one does not stop the others (`docs/ARCHITECTURE.md`). A failed job ends its run with an error after all jobs ran.

1. Find the log event of the job (`auto_pause_failed`, `sweep`, `body_cleanup`, and so on).
2. `The HYPERDRIVE binding is not set` means the Hyperdrive setting is missing in the Worker. Add it in Cloudflare.
3. A job that is **off** does nothing and does not open the database. Body cleanup, words cleanup and the scheduled send need their settings (`BODY_RETENTION_DAYS`, `MARKETING_WORDS_RETENTION_DAYS`, `SCHEDULED_SEND_MAX_LATE_HOURS`). The pause alert needs `PAUSE_ALERT_FROM`.
4. `AUTO_PAUSE_LOOKBACK_MS` must be longer than the timer interval. Without it, no stream is judged.
5. If **auto-pause** is failing, no stream is protected. Treat this as urgent. Read the error in the log, fix the setting or the code, and check that `auto_pause` runs again.

---

## 9. A setting is missing after a deploy

A deploy keeps the plain settings that are not in `wrangler.jsonc` (`keep_vars`), and never removes a secret. If a Worker says it is not set up (`api_not_set_up`, `auth_not_set_up`, `edge_not_set_up`), the log line names the setting, never its value.

1. Find the setting name in `docs/DEPLOYMENT.md` (the table of settings for that Worker).
2. **By hand:** set it in the Cloudflare dashboard for that Worker. Never set `ENV` in Cloudflare: the test outbox must not work in production.
3. Check the log again for the line that named it.

---

## 10. The deploy or a migration failed

1. **A deploy that failed is left as it is.** The last good version keeps running. Read the GitHub Actions log. Do not run a deploy from a terminal.
2. **A migration that failed:** the job stops. Read the log. A migration must be additive. Do not edit a migration that is already in `main`: write a new one (CLAUDE.md, "Migrations are additive"). A change that removes or renames needs the `destructive-migration` label, which only Mridu adds.
3. **Rolling back code** means a new PR that reverts the change. Mridu merges it. Do not use a rollback command.
4. **The Hyperdrive ID is still all zeros:** the deploy job stops before it sends anything. Put the real ID in (it is not a secret).

---

## When to stop and ask Mridu

Stop and ask when:
- transactional mail was held by anything other than the four allowed causes;
- an agent or a key did something that needs a person's approval;
- a change would loosen an auto-pause number, a test or a safeguard;
- you are not sure that an action can be undone.

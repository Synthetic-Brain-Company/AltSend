# Deliverability

**Status: Proposed.** Mridu has not confirmed this page. It says how we keep mail out of the spam folder and keep our SES account safe: what is built, what is not, and what a person must set up. The rules are in `CLAUDE.md` (rules 3 and 4), and they win if this page differs. The reasons are in `docs/DECISIONS.md`. The numbers are not written here: each one lives in `packages/safeguards`, in a setting, or in the table of settings in `docs/DEPLOYMENT.md`.

`docs/SAFEGUARDS.md` lists every safeguard and links to its decision. This page follows one email from the domain to the inbox and back.

## Why it matters

All customers send through one SES account of ours. If one customer sends bad mail, SES can block the whole account, and every customer stops. So we protect the account with checks before a send, a limit on how fast we send, and an automatic pause when mail goes bad.

## Step 1: a domain that the customer proves

- A customer adds a sending domain. It starts as `pending`. Three DNS records (DKIM) prove that the customer owns it (D-099).
- SES is the one place that knows if the records are in place. A timed job asks SES about each `pending` domain every 5 minutes, so the domain becomes `verified` without a call (D-122). The customer can also call `POST /v1/domains/{id}/verify`.
- **Only a verified domain can send.** A free-mailbox domain (gmail.com and similar) is refused. The list is a table of settings. Another account's domain cannot be added.
- Adding a domain needs no approval, because it sends nothing. **Removing** a domain needs an owner or an admin to approve it (the approval gate, D-099).

Not built: a check of the records SPF and DMARC. The three DKIM records are the only proof we ask for today.

## Step 2: the checks before every send

Every email passes these checks in `packages/core`, before it is queued and again before it goes to SES:

- The sender domain is verified and is not a free mailbox.
- The address is not suppressed. A bounce or a complaint blocks **all** mail to that address. An unsubscribe blocks **marketing** only (D-016).
- The stream is not paused.
- For marketing only: the contact has a stored opt-in, the monthly ceiling per contact is not reached, and the soft-bounce rule does not block the address.

Transactional mail is never held by a plan, a contact limit, the marketing ceiling or a marketing rule. Only a suppressed address, an unverified domain, that stream's own pause or an SES block can stop it (CLAUDE.md, rule 3).

## Step 3: how fast we send

Every SES call goes through one Durable Object, the send limiter (D-011, D-029).

- It holds the SES rate and burst of our account, taken from settings.
- It holds a daily cap for marketing, and a **warm-up schedule** that raises that cap day by day for a new sender (D-132).
- Transactional mail goes first. `MARKETING_RESERVED_SLOTS` keeps the last slots of the burst for transactional mail (D-147).
- `MARKETING_ACCOUNT_DAILY_CAP` holds one account's marketing at a daily number, so one customer cannot use the whole day's cap (D-147).

**A new SES account starts in the sandbox.** SES then sends only to verified addresses, and at a low rate. A person must ask AWS to move the account out of the sandbox before any customer can send. That request is by hand in AWS. It is not in the code.

## Step 4: what SES tells us

SES sends three kinds of news: delivery, bounce and complaint. The path is in `docs/ARCHITECTURE.md`. The news can arrive twice and late, so saving it is safe to repeat.

- A **hard bounce** or a **complaint** suppresses the address at once, for all mail. A **soft bounce** does not.
- A run of soft bounces on different emails to one address, with no delivery in between, blocks that address for marketing. The number and the window are settings (D-135). It is off until both are set.
- A **reject** marks an email that is still `queued` or `sent` as `failed`. It does not suppress the address (D-055).
- An open or a click from a program (for example Apple Mail Privacy Protection or a link scanner) is saved with a mark and is never counted as real engagement, never billed and never acted on (D-136). Tracking is **off** until `TRACKING_ENABLED` is `true`.

## Step 5: the automatic pause

Auto-pause is on for every account. Each stream is judged on its own numbers, and only that stream pauses. The timer runs the job every 5 minutes (D-049).

| Rule | Transactional | Marketing |
|---|---|---|
| Complaint rate over 30 days | Judged. 0.08% or more, with at least 1,000 emails behind it | Judged. The same |
| Bounce rate | Judged over the latest 500 emails that SES took: 4% hard bounces or more, with at least 200 emails behind it | Judged for each broadcast alone, over the emails that SES took for it: 4% hard bounces or more, with at least 200 emails behind it. The worst broadcast decides (D-151) |

The two rates are in `packages/safeguards` and in `CLAUDE.md`, rule 4. The sample sizes are there too (D-016, D-018). Loosening a rate needs a decision that Mridu approves.

**How a broadcast is judged (D-151).** A broadcast is one send. Its recipients are the emails that SES took for it. A hard bounce counts once for each email. A soft bounce does not count. Each broadcast is judged on its own, so a big clean broadcast never hides a bad one, and the worst one decides. A broadcast with fewer than 200 emails behind it is never judged on bounces, whatever its rate. After a pause is lifted, only mail that SES took after the lift counts. A marketing email that belongs to no broadcast is not part of a send, and it is not judged on bounces. The pause record does not name the broadcast. To find it, look at the recent bounce events (`GET /v1/events`) and at the broadcasts that were sending (`GET /v1/broadcasts`).

- **After a pause:** a pause stops the stream. A queued email waits and goes out after a person lifts the pause. Only an owner or an admin, as a signed-in person, can lift a pause (D-052, D-140).
- **After a lift:** only mail that SES took after the lift counts in the next check. Without this, the same old bounces would pause the stream again at once.
- **An SES account block.** Some SES errors say the whole account cannot send (for example `AccountSuspendedException`). The error names are a setting (`SES_BLOCK_ERROR_TYPES`). When SES answers with one of them, the email was not taken: the claim is given back, the stream pauses with the reason `ses_block`, and the job waits for a lift (D-053).
- **Who is told.** Each owner and admin gets one email for each pause (D-148). It is off until `PAUSE_ALERT_FROM` is set, and the address must be on a domain that is verified in SES. The dashboard banner is not built. `GET /v1/streams` says which streams are paused and why.

## What a person must set up before the first real send

These are by hand, and none is in the code:

1. Move the SES account out of the sandbox (AWS).
2. Make the SES configuration set and the EventBridge path (`infra/`, OpenTofu; `docs/DEPLOYMENT.md`).
3. Set the SES keys and the settings the limiter needs (`SES_RATE_PER_SECOND`, `SES_BURST`, `MARKETING_DAILY_CAP`). Without them the limiter throws and nothing sends.
4. Set `SES_BLOCK_ERROR_TYPES` and `AUTO_PAUSE_LOOKBACK_MS`. Without the second one, no stream is judged.
5. For marketing: `UNSUBSCRIBE_SECRET` and `UNSUBSCRIBE_BASE_URL`, and a warm-up schedule.
6. Set `PAUSE_ALERT_FROM` on a verified domain, so an owner is told when a stream pauses.

## Not built

- **Domain reputation and inbox placement:** we do not read SES reputation numbers and we do not test placement. The only signals are our own bounce and complaint counts.
- **A dashboard banner** for a paused stream.
- **A check of SPF and DMARC** for the customer domain.
- **Dedicated IPs.** All customers share the SES pool of our account.
- **Review by us of the first broadcast and of a large import** (`docs/SAFEGUARDS.md`).
- **Feedback loops** from mailbox providers beyond what SES gives us.

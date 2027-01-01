# Safeguards

**Status: Proposed.** This file says what protects the people who get our mail and the reputation of our SES account. It lists what is built and what is not. It does not repeat the reasons: each line links to the decision that holds them (`docs/DECISIONS.md`). The rules themselves are in `CLAUDE.md`, rules 2 to 4, and they win if this file differs.

The numbers (rates, caps, limits) are not in this file. They live in `packages/safeguards`, in settings, or in the table of settings, as each line says (CLAUDE.md, rule 9).

## The two promises

- **Agents prepare, people approve.** A broadcast send, a release of a held send, a contact import over 1,000 addresses, a delete or merge of data and a change of a sending domain all go through the one approval gate in `packages/core` (D-098). No route, tool or key calls SES or the send queue around it. Tests: `pnpm test:approval`.
- **Transactional mail is never held** by contact limits, the marketing ceiling, warm-up caps for marketing or review rules. Only a suppressed address, an unverified domain, that stream's own auto-pause or an SES block can stop it (D-016, D-017).

## What is built

| Safeguard | What it does | Where to read |
|---|---|---|
| Consent | A transactional send makes a contact "never subscribed". Marketing goes only to a contact with a stored opt-in, saved with a source and a note. | D-008, D-016 item 16, D-068 |
| Suppression | An unsubscribe blocks marketing only. A bounce or a complaint blocks all mail. A suppression is per account. Nothing re-adds a suppressed address. | D-007, D-017, D-018 item 2 |
| Unsubscribe | Every marketing email has one-click unsubscribe headers and a visible link. The link is signed, and the secret can change without breaking old links. | D-024, D-026, D-051, D-120 |
| Sender checks | The sender domain must be verified. A free-mailbox domain (such as gmail.com) is refused. The list is in a table of settings. The from name is checked. | D-020 to D-023, D-027, D-028 |
| Auto-pause | Each stream pauses on its own numbers: a complaint rate over 30 days for both streams, and a bounce check on the last 500 emails for transactional mail only. The job runs on a timer. The bounce rule per send for marketing is not built (see below). | D-013, D-015, D-019, D-049 |
| SES account block | An SES error that says the whole account cannot send pauses the stream. The list of error names is a setting. | D-053 |
| Lifting a pause | Only an owner or an admin, as a signed-in person. | D-052, D-140 |
| Send limiter | One Durable Object holds the SES rate, the burst and the marketing daily cap. Every SES call goes through it. | D-011, D-029 |
| Warm-up | A schedule of daily caps for marketing, from settings. | D-132 |
| Marketing ceiling | At most a set number of marketing emails per contact per calendar month, from a setting. Transactional mail is never counted. | D-131 |
| Soft-bounce rule | An address that soft bounces often is blocked for marketing, from settings. | D-135 |
| Machine activity | An open or a click that looks like a program is saved, marked, and never billed or acted on. | D-136, D-142 |
| Big imports and deletes | An import over 1,000 addresses, a contact delete and a contact merge need a person's approval. | D-102, D-133 |
| Key controls | A key has scopes, an approval mode, a daily write limit, an end time and a kill switch (pause). A key is shown once and stored as a hash. | D-100, D-117, D-118 |
| Activity log | Every action by a person, an agent or a key is written. A read is not. | D-054 |

## What is not built

Each line is a rule in `CLAUDE.md` or a decision that nothing in the code does yet. Do not describe any of them as working.

- **The bounce rule per send for marketing.** `CLAUDE.md` says 4% hard bounces per send pauses the stream. The rule exists in `packages/safeguards`, but no code feeds it the recipients of a broadcast. Only complaints pause the marketing stream today. See `docs/DELIVERABILITY.md`.
- **First-broadcast review.** `CLAUDE.md` says the first broadcast goes to review. Today every broadcast needs a person's approval, but there is no second review by us. Who reviews, and how, is not decided.
- **Review of a large import** beyond the 1,000 address approval, and the **flagged transactional-misuse check** (marketing sent as transactional). D-016 item 12 says the pre-send check blocks only on legal must-haves and on marketing sent as transactional. No pre-send check exists.
- **The free plan needs a card before the first marketing send.** There is no plan and no card in the code. See `docs/BILLING.md`.
- **An alert when a stream pauses.** D-016 item 1 and D-018 item 3 say owners and admins get an email at once and the dashboard shows a banner. **The email is built (D-148, proposed):** a timed job tells each owner and admin once for each pause, through the same limiter as every SES call. It is off until `PAUSE_ALERT_FROM` is set. **The banner is not built:** there is no dashboard yet. The API already says which streams are paused and why (`GET /v1/streams`).
- **Transactional goes first** when both streams wait for the send rate (D-018 item 4), and a **cap for each account** next to the one for our whole SES account (D-018 item 5). **Built (D-147, proposed):** `MARKETING_RESERVED_SLOTS` leaves the last slots of the burst to transactional, and `MARKETING_ACCOUNT_DAILY_CAP` holds one account's marketing at a daily number. Both are optional settings and both are for marketing only. Not built: a cap for each account on transactional mail. It would hold transactional mail, which rule 3 forbids, so it needs Mridu's decision (D-147 question 1).
- **Opting in again after an unsubscribe** (D-017 question 2) and **double opt-in** with hosted forms (D-016 item 16).

## Rules for changing a safeguard

- Loosening an auto-pause number needs a decision in `docs/DECISIONS.md` that Mridu approves (CLAUDE.md, rule 4).
- Never loosen or remove a safeguard test (CLAUDE.md, rule 7). A test of a safeguard lives in `tests/approval`, `tests/safeguards`, `tests/access` or next to the code. See `docs/TESTING.md`.
- A new way to send, to hold or to release mail goes through `packages/core` and the approval gate, with the activity log written in the same transaction.

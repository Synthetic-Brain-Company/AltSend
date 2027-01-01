# Billing

**Status: Proposed.** Nothing is billed yet. `packages/billing` is empty, there is no Polar code, no plan and no card in the code. This file says which rules are settled, what exists today for counting, and what Mridu must decide before billing can be built. The rules are in `CLAUDE.md` and in D-016, and they win if this file differs.

## The rules that are settled

- **Transactional mail is never held by billing.** A limit on contacts, a plan or a card never delays or blocks a transactional send (CLAUDE.md, rule 3).
- **Over a plan's contact count:** keep sending, warn, and move the plan up at the next bill. A billing limit never holds mail (D-016 item 13).
- **A plan changes only on a signed Polar webhook.** The webhook is verified, queued and answered at once (CLAUDE.md, "Architecture invariants").
- **The free plan needs a card before the first marketing send** (CLAUDE.md, rule 4). Not built.
- **The marketing ceiling is per contact,** not pooled across the account: no single person gets more than the set number of marketing emails in a calendar month (D-016 item 14, D-131).
- **No number is in the code.** Prices, plan limits and the ceiling come from config or settings (CLAUDE.md, rule 9).
- **Stored contacts are free.** Only active contacts count.

## Active contacts

An active contact is an address that was emailed in the calendar month (UTC). "Emailed" means that SES took the email (`sentAt`). A queued email, and one that failed before it left, do not make a contact active. The count comes from the saved emails each time, never from a counter that could drift (D-104). A fake open or click from a program never counts as activity (D-136).

What exists today:

- `GET /v1/usage` counts the active contacts of a month (scope `usage:read`). A signed-in person may also read it (D-141).
- The setting `ACTIVE_CONTACTS_LIMIT` is a number to show. It never holds or blocks an email. Without it the route shows no limit (D-104).
- The setting `MARKETING_CEILING_PER_MONTH` holds the marketing ceiling per contact (D-131). Without it there is no ceiling.

## Costs that we know

- **Margin:** CLAUDE.md assumes $0.18 per 1,000 emails. Daily senders lose money from the Growth plan up. Mridu accepted this, and it is tracked from the beta.
- **Unknown:** the SES tenant fee and the cost of an SES account for each customer.

## What Mridu must decide

None of these has an answer in the planning documents that exist in the repo. Until they do, billing cannot be built without guessing.

1. **The plans.** Their names, their prices, and what each includes: active contacts, marketing emails, transactional emails, members, domains, agent keys.
2. **What the free plan allows** before a card is needed, and what "the first marketing send" means for an account that was approved before.
3. **What happens at the end of the month** for an account over its count: the warning (who gets it, how), and how the plan moves up (D-016 item 13).
4. **Where a customer sees billing:** the Polar customer portal, or a page of ours.
5. **Which person may change the plan:** the owner only, or an admin too.
6. **Trials, refunds, taxes and invoices.** Polar handles part of this. Which part do we take on?
7. **The package.** Mridu approved `@polar-sh/sdk` (version 1.9.0). It is not added yet. The signed webhook can be checked with that package or by hand.

## How it will be built (a plan, not a decision)

1. A table for the plan of each account, and a table for the webhook events that were seen, so a repeat event changes nothing.
2. A route in the `api` Worker for the Polar webhook, with its own settings and its own "not set up" answer, as the unsubscribe and sign-in doors have. It verifies the signature before it reads the body, saves the event, queues it and answers.
3. A job that applies the event: a plan changes, an account is warned, and the activity log gets an entry.
4. The card rule for the free plan, as a check in `packages/core` in the broadcast send, and never in the transactional path.
5. Tests: that no billing code can hold a transactional send, that an unsigned webhook changes nothing, and that a repeat webhook changes nothing.

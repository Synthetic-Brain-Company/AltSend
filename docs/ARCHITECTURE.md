# Architecture

**Status: Proposed.** Mridu has not confirmed this page. It says how the parts of the app fit together today, and what is not built. It describes code that exists. The rules are in `CLAUDE.md` ("Architecture invariants"), and they win if this page differs. The reasons are in `docs/DECISIONS.md`. Numbers and settings are not repeated here: each part says where they live.

## The platform

The app runs on Cloudflare: Workers, Queues, R2, Hyperdrive and a Durable Object. AWS holds only SES (the sending service) and EventBridge (which carries SES news to us). The data is in Postgres, which the Workers reach through Hyperdrive. Postgres is the source of truth. Nothing important lives only in a queue or a cache.

## The three Workers

| Worker | What it does | Who calls it |
|---|---|---|
| `api` | The public routes (`/v1`), sign-in (`/auth`), the unsubscribe link, and open and click tracking. It checks a request, saves it in Postgres, puts a job on a queue, and answers. It never waits for SES. | Customers, their agents, the dashboard (not built), a person's browser |
| `pipeline` | Reads the queues and sends the email through SES. Also runs a timer every 5 minutes for the background jobs. It has no public address. | Cloudflare Queues and the timer |
| `edge` | One path, `/ses-events`. It checks the key, puts the SES news on a queue, and answers at once. | EventBridge |

The settings of each Worker are in its `wrangler.jsonc`. Real numbers and secrets are typed in by hand in Cloudflare, not written in the file (`docs/DEPLOYMENT.md`).

## One service layer, three doors

`packages/core` is the service layer. Permissions, approvals, safeguards and the activity log live there and nowhere else. The doors only turn a request into a call to core and turn the answer back.

- **Door 1, the public API** (`apps/api`). Built. A key or a signed-in person calls it. The contract is `docs/API.md`.
- **Door 2, the dashboard.** Not built. `apps/dashboard` is an empty stub. It will talk only to the public API, so every button is also an API call that an agent can make.
- **Door 3, the MCP server.** Not built. `packages/mcp` is an empty stub. See `docs/AI_AGENTS.md`.

Other packages that have code: `db` (the tables and migrations), `ids` (every ID comes from `generateId`), `auth` (Better Auth and the person check), `email` (builds the raw email, the unsubscribe link, tracking), `safeguards` (the pure rules for sender checks, auto-pause, the send limiter and machine activity). Empty stubs: `billing`, `agents`, `mcp`, `ui`. The site (`apps/site`) is an empty stub too.

## How a transactional email goes out

1. The API checks the key and its scope, and checks the request with Zod.
2. `packages/core` checks the sender (a verified domain, not a free mailbox), the address (not suppressed) and the stream (not paused). Nothing else can stop transactional mail: not a plan, not a contact limit, not a marketing rule.
3. In one transaction it saves the message as `queued`, saves the body in R2, and writes the activity log. A repeat of the same `Idempotency-Key` gives the first message back.
4. The API puts the message ID on the transactional queue and answers `202`. The job holds the ID only, never the body.
5. The `pipeline` Worker takes the job. It reads the row and stops if nobody should send it. It reads the body and builds the email. It asks the send limiter for a slot. It **claims** the message (only one worker can win). Then it sends the raw email to SES and records what happened.
6. The claim is saved before the call to SES. If the answer from SES is lost, the job does not send again. The message is marked failed with the code `outcome_unknown`, and a later delivery event can still move it up.
7. If the queue job was lost, the **sweep** (a timed job) finds the message that is still `queued` and puts a new job on the queue.

An email is sent once, even after a retry. Queues deliver at least once, so every job checks Postgres before it acts.

## How a broadcast goes out

1. A person or an agent makes a **draft** (`create_broadcast_draft` is the only broadcast tool that an agent may have).
2. The send needs a person's approval. The approval gate in core holds one approved request for exactly this draft and this revision. An agent key can ask for it but can never give it. The cookie of a signed-in person can.
3. In one transaction, core uses the approval and saves one queued email for each contact with a stored opt-in. If anything fails, the whole transaction is rolled back and the approval is free again.
4. The API puts the IDs on the **marketing queue**, which is separate from the transactional queue. A large broadcast never delays a password reset.
5. The `pipeline` Worker delivers each one. The steps are the same as for a transactional email, with these differences: the words come from the broadcast row; a person who unsubscribed, bounced or complained after the send saved the email is skipped; every email has the one-click unsubscribe headers; a cancelled broadcast sends nothing more; only a pause of the **marketing** stream holds it.

Not built as a separate step: a Cloudflare Workflow for a broadcast. `CLAUDE.md` says broadcasts run as Workflows. Today the save is one transaction and the queue does the rest. Whether a Workflow is needed for very large sends is not decided.

## Streams and queues

Transactional and marketing are two **streams**. Each has its own queue, its own dead-letter queue, its own pause and its own auto-pause numbers. A pause on marketing never touches transactional mail, and the other way round.

The queues, by name: `altsend-transactional`, `altsend-marketing`, `altsend-ses-events`, and a dead-letter queue for each. The dead-letter queue of the SES news has a reader (a lost bounce would mean a bad address is never blocked). The two send dead-letter queues have none on purpose: the message stays `queued` in Postgres and the sweep puts a new job back.

## The send limiter

Every SES call goes through one Durable Object (`SEND_LIMITER`). It holds the SES rate, the burst, the marketing daily cap and the warm-up caps. Transactional mail goes first when both streams wait: `MARKETING_RESERVED_SLOTS` keeps the last slots of the burst for transactional mail (D-147). `MARKETING_ACCOUNT_DAILY_CAP` holds one account's marketing at a daily number. Both settings are for marketing only. The numbers are settings, not code.

## What comes back from SES

SES sends its news (delivery, bounce, complaint) to EventBridge. A rule calls the `edge` Worker with a key. The `edge` Worker checks the key and puts the news on the `altsend-ses-events` queue. The `pipeline` Worker saves each event. Saving is safe to repeat, because news can arrive twice and late. A hard bounce or a complaint suppresses the address at once. The status of a message only moves up: a late "delivered" cannot undo a bounce.

## The timer

The `pipeline` Worker runs every 5 minutes. The jobs run one after the other, and a failure in one does not stop the others:

| Job | What it does |
|---|---|
| Auto-pause | Judges each stream and pauses one that is going bad (`docs/DELIVERABILITY.md`) |
| Sweep | Puts a new queue job for a saved email that no job has reached, for both streams |
| Body cleanup | Deletes the saved body of an email that ended and is old enough (D-109). **Off** until `BODY_RETENTION_DAYS` is set |
| Approval expiry | Expires a request that nobody decided, or that was approved and not used |
| Domain check | Asks SES about each domain that is still `pending` |
| Scheduled send | Starts a broadcast that a person approved for a time that has now come (D-127). **Off** until `SCHEDULED_SEND_MAX_LATE_HOURS` is set |
| Words cleanup | Wipes the words of a marketing send that ended and is old enough (D-128). **Off** until `MARKETING_WORDS_RETENTION_DAYS` is set |
| Pause alert | Emails the owners and admins once for each pause (D-148). **Off** until `PAUSE_ALERT_FROM` is set |

## Data and safety rules

- **Every query on customer data is scoped by account.** Another account's resource gives `404`, never `403`.
- **Migrations are additive.** A removal or a rename comes only in a later release, with a label.
- **KV is never used** for sign-in, suppression or "was this sent?". The app uses no KV today.
- **Hyperdrive query caching is off.** A cached answer must never reach another account.
- **Active contacts** are the addresses emailed in the calendar month. The count comes from the send records.
- **Secrets** are encrypted at rest, and agent keys are stored only as a hash (`docs/SECURITY.md`).
- **Tests never call SES or an outside model.** The test outbox works only when `ENV` is `test` (D-143).

## Not built

- The dashboard, the site, the MCP server, the built-in agents and the billing code (all empty stubs).
- The `/switch` API. The shape of the request and answer that customers of the other sender use is not known to us yet.
- A Workflow for broadcasts (see above).
- Model calls through AI Gateway, with a spend cap and a kill switch for each built-in agent. There is no model call in the code.
- The items in the "not built" lists of `docs/SAFEGUARDS.md`, `docs/BILLING.md` and `docs/SECURITY.md`.

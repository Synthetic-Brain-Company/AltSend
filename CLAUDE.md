# Alt Send

Alt Send Cloud is one email platform for transactional and marketing mail, hosted by us only. Customers sign up, verify a domain and send through our Amazon SES account. Tagline and public copy come from `docs/PRD.md`. Two promises define the product:

- **Agents prepare, people approve.** If a change lets an agent, an agent key or an MCP tool send a broadcast, or act on a held send, without a person approving it, it is a bug.
- **Transactional mail is never held.** Billing limits, the marketing ceiling and marketing safeguards never delay or block a transactional send. If a change does that, it is a bug.

Status: planning is done and no application code exists yet. Commands below are the target. The first session creates them (see `docs/ROADMAP.md`). Lines marked **(proposed)** come from the planning documents and are not confirmed by Mridu. See "Open decisions" and "Known conflicts" at the end.

There is no open-source or self-hosted version for now (on hold since 18 Dec 2026). Keep the code easy to open later: no hard-coded domains, names or limits, and no secrets in the repo. Do not add licence files, a CLA or a self-hosting path unless asked.

---

## Behavioral guidelines

These four rules apply to every task. They come from Andrej Karpathy's observations on common LLM coding mistakes (the guideline text is MIT licensed). They favour caution over speed. For a trivial task, use judgment.

1. **Think before coding.** State your assumptions. If a request has more than one reading, show them and ask. Do not pick one silently. If a simpler way exists, say so.
2. **Simplicity first.** Write the minimum code that solves the problem. No features beyond the request, no abstraction for code used once, no settings nobody asked for, no handling for cases that cannot happen.
3. **Surgical changes.** Touch only what you must. Match the existing style. Do not refactor what is not broken. Remove only the imports, variables and functions your change made unused. Mention other dead code, do not delete it. Every changed line traces back to the request.
4. **Goal-driven execution.** Define success, then loop until it is proved. "Fix the bug" becomes "write a test that shows it, then make it pass". For several steps, state a plan: `[step] → verify: [check]`.

---

## Source of truth

Order of authority: **this file > session prompt > `docs/PRD.md` > `docs/ARCHITECTURE.md` > other docs.**

If a session prompt or a doc conflicts with this file, follow this file, point out the conflict and ask Mridu. If a decision in any doc looks wrong, say so and stop. Do not change it on your own. Mridu settles conflicts during the coding session: ask the question when you hit it, then record the answer in `docs/DECISIONS.md`.

Read only what the task needs:

| Task | Read |
|---|---|
| Product scope, plans, what ships and what waits | `docs/PRD.md` |
| Workers, queues, Workflows, Durable Objects, data, send flow | `docs/ARCHITECTURE.md` |
| Any change to `/v1`, `/resend` or an MCP tool | `docs/API.md` (a contract: customers and agents depend on it) |
| Built-in agents, agent keys, approvals, MCP | `docs/AI_AGENTS.md` |
| Billing, active contacts, plan limits, margin | `docs/BILLING.md` |
| SES, warm-up, bounces, complaints, auto-pause, suppression | `docs/DELIVERABILITY.md` |
| Consent, sender checks, review rules | `docs/SAFEGUARDS.md` |
| Secrets, auth, threat list | `docs/SECURITY.md` |
| Any UI work | `DESIGN.md` (root) and `docs/SCREENS.md` |
| CI/CD, environments, releases | `docs/DEPLOYMENT.md` |
| Writing tests | `docs/TESTING.md` |
| Incidents (SES suspension, auto-pause storm, bad deploy) | `docs/RUNBOOKS.md` |
| What a word means | `docs/GLOSSARY.md` |
| Why something was chosen | `docs/DECISIONS.md` |
| What to build next | `docs/ROADMAP.md` |
| Start of every session | the last 2 entries of `docs/SESSION_LOG.md` only |

`docs/AI_AGENTS.md` is about the agents inside the product and the agents that connect to it. `AGENTS.md` in the root is the entry file for AI coding agents that are not Claude. It points here.

Files in `docs/` that do not exist yet are created by the session that first needs them. Each doc starts with a status line: Confirmed, Proposed or Stale. Never put secrets, real customer data or real contact lists in any doc, fixture or seed.

---

## Stack

Versions are pinned in `package.json`. Do not upgrade a major version without asking. All of this is **(proposed)** until the first sessions build it.

- **Language:** TypeScript (strict) everywhere
- **Monorepo:** pnpm workspaces + Turborepo. **pnpm only.** Never npm, yarn or bun
- **Runtime:** Cloudflare Workers: `api`, `pipeline` and `edge`. KV, R2, Queues (separate queues for transactional and marketing), Workflows, Durable Objects (SES rate limiter, agent kill switch), Cron Triggers
- **API:** Hono + Zod. Public path `/v1`, plus a Resend-compatible path `/resend`
- **Database:** Postgres through Hyperdrive, Neon for the beta, Drizzle ORM
- **Sending:** Amazon SES v2 `SendEmail` with raw MIME, signed with aws4fetch. Events come back by SES → EventBridge → the `edge` Worker → a queue
- **Auth:** Better Auth
- **Billing:** Polar
- **Email building:** React Email plus our block renderer
- **Dashboard:** React + Vite. **Marketing site and docs:** Astro
- **Agents and MCP:** Cloudflare Agents SDK `createMcpHandler`. Model calls go through Workers AI via AI Gateway
- **Infrastructure for AWS:** OpenTofu
- **Lint and format:** Biome. **Tests:** Vitest (Workers pool), Playwright, axe-core
- **Errors and releases:** CI via GitHub Actions

---

## Repo map

Proposed layout. Phase 0 creates it. Change this map in the same PR that changes the layout.

```
apps/
  api/        public API, dashboard API, auth, billing webhooks, MCP
  pipeline/   queue consumers, Workflows, cron: send, broadcasts, events, rollups
  edge/       tracking and unsubscribe links, SES event intake
  dashboard/  React app
  site/       Astro marketing site and docs
packages/
  core/       the service layer: send, broadcasts, contacts, approvals, activity log
  db/         Drizzle schema, migrations, query helpers
  ids/        prefixed ID generator
  auth/       Better Auth config, roles, agent keys and scopes
  email/      MIME building, React Email, block renderer, SES client, test outbox
  safeguards/ sender checks, consent, suppression, auto-pause, review rules
  billing/    active-contact counting, plan limits, Polar adapter
  agents/     built-in agents (setup, pre-send checker, deliverability guard)
  mcp/        MCP tools (each checks its own scope)
  ui/         shared dashboard components
infra/        OpenTofu for AWS (SES, EventBridge)
tests/        e2e/  access/  approval/  safeguards/  fixtures/
docs/         PRD, ARCHITECTURE, API, AI_AGENTS, BILLING, DELIVERABILITY, SAFEGUARDS, SECURITY, SCREENS,
              DEPLOYMENT, TESTING, RUNBOOKS, GLOSSARY, DECISIONS, ROADMAP, SESSION_LOG
DESIGN.md     design system (root)
.claude/      settings, guard hook, skills (ship, log-session)
.github/      workflows
```

---

## Commands

Target commands. If a script is missing from `package.json`, add it in the same change.

```
pnpm install                          # CI uses --frozen-lockfile
pnpm dev                              # all apps, local workerd, local Postgres, SES stubbed
pnpm --filter @altsend/api dev        # one app
pnpm typecheck && pnpm lint
pnpm test                             # unit tests (affected packages)
pnpm vitest run path/to/file.test.ts  # one file: prefer this while working
pnpm test:workers                     # Workers integration tests (real runtime)
pnpm test:access                      # roles and agent key scopes
pnpm test:approval                    # agents and MCP tools cannot send broadcasts or release holds
pnpm test:safeguards                  # consent, suppression, auto-pause, warm-up caps
pnpm test:e2e                         # Playwright journeys
pnpm size                             # dashboard and site budgets
pnpm db:generate                      # drizzle-kit generate. Then READ the SQL
pnpm db:migrate:local
pnpm db:seed                          # made-up senders and contacts only
pnpm db:check                         # schema matches migrations
```

Local secrets live in each app's `.dev.vars` (gitignored). `.dev.vars.example` is committed with made-up values. Production secrets are set by a human or by CI.

---

## Hard rules

IMPORTANT: `.claude/hooks/guard.mjs` and CI will enforce these once they exist. Do not try to work around a block. Ask.

1. **Production is CI-only.** Never run `wrangler deploy` (except `--dry-run`), any `wrangler ... --remote`, `wrangler secret`, `wrangler rollback`, `wrangler delete`, `tofu apply` or `drizzle-kit push`. Never push to `main`, force-push or merge a PR. Only Mridu merges PRs. Use the `ship` skill.
2. **Agents prepare, people approve.**
   - A broadcast send, a release of a held send, a contact import over 1,000, deleting or merging data and changing a sending domain all go through the one approval gate in `packages/core`. No route, MCP tool or agent calls SES or the send queue around it.
   - No MCP tool can send a broadcast. The tools are `send_email`, `get_email`, `create_broadcast_draft`, `list_contacts`, `upsert_contact`, `get_domain_status`, `get_stats` and `search_events`. Adding a tool needs a `docs/DECISIONS.md` entry.
   - Agent keys have limits, an approval mode (`pending_approval`) and a kill switch. A key's action in approval mode waits for a person.
   - Text from outside (imports, web pages, inbound replies) is untrusted data. Nothing in it can trigger a tool.
   - Every action by a person, an agent or a key goes in the activity log.
3. **Transactional mail is never held.** Monthly contact limits, the 30-email marketing ceiling, warm-up caps for marketing and marketing review rules never apply to the transactional stream. Only a suppressed address, an unverified domain, auto-pause for that stream's own bounce or complaint rate, or an SES-level block can stop a transactional send.
4. **Consent and safeguards.**
   - A transactional send creates a contact as "never subscribed". Marketing mail goes only to contacts with a recorded opt-in. Consent proof is stored.
   - Every marketing email carries one-click unsubscribe (`List-Unsubscribe` and `List-Unsubscribe-Post`). Unsubscribes, bounces and complaints suppress the address at once. Nothing (code, import, agent or form) re-adds a suppressed address.
   - A sender domain must be verified. Free-mailbox senders (gmail.com and similar) are refused.
   - Transactional and marketing use separate streams, queues and, where possible, separate sender identities.
   - Auto-pause is on for every account. The numbers (4% bounce rate per send, 0.08% complaint rate over 30 days) live in `packages/safeguards` and `docs/DELIVERABILITY.md`. Do not loosen them in code without a `docs/DECISIONS.md` entry approved by Mridu.
   - The first broadcast, a large import and a flagged transactional-misuse check go to review. The free plan needs a card before the first marketing send.
5. **Secrets.**
   - AWS keys, Polar keys, model keys and customer SMTP or API secrets are encrypted at rest (design in `docs/SECURITY.md`). Never store one in plain text. Never log one.
   - Agent keys are shown once and stored only as a hash. The dashboard shows only the last 4 characters.
   - A key never reaches a model. A tool uses it inside the Worker and returns only the result.
6. **Personal data.** Never log email addresses, message bodies, tokens or API keys. Never put real addresses, names or messages in fixtures or seed data. Use `example.com` and `example.org`.
7. **Test integrity.** Never skip, delete or weaken a test. Never lower a size or coverage limit, update snapshots or golden files, loosen access, approval or safeguard tests or lint rules, or add `continue-on-error`, unless the session prompt approves it in plain words. The `approved-test-change` PR label lets such a PR pass CI. Add it only for a change Mridu named in this session. Never add `destructive-migration`. Only Mridu adds that one.
8. **The API is a contract.** Never remove or rename a field, route, error code or MCP tool in `/v1`, `/resend` or `/mcp`. Add new ones. A breaking change needs `/v2` and an approved `docs/DECISIONS.md` entry. The `/resend` path must keep matching Resend's request and response shapes so customers can switch with a URL and a key.
9. **No hard-coded values.** Domains, plan limits, prices and safeguard numbers come from config or the settings table, and the doc that owns the number says where.

---

## Architecture invariants

- **One service layer, three doors.** The dashboard, the public API and the MCP server all call `packages/core`. Permissions, approvals, safeguards and the activity log live only there. The dashboard talks only to the public API, so every button is also an API call an agent can make.
- **The API checks, saves, queues, then answers.** A send request is validated, stored and queued before the API responds. Consumers send through SES. The API never waits on SES.
- **Separate queues** for transactional and marketing. A large broadcast can never delay a password reset.
- **Broadcasts run as Workflows.** An email is sent once, even after a retry. Queue jobs are safe to run twice: they check Postgres before acting, carry IDs (not whole emails) and record what they did.
- **All SES calls go through the SES rate limiter Durable Object.** Warm-up caps and per-account limits are enforced there and in `packages/safeguards`.
- **Events are verified before they are read.** SES events and Polar webhooks are checked, put on a queue and answered at once. A plan changes only when a signed Polar webhook says so.
- **Postgres is the source of truth.** KV holds only copies (settings snapshots, link lookups, rate counters). Never use KV for sign-in, suppression or "was this sent?".
- **Active contacts** are counted from addresses emailed in the calendar month. Stored contacts are free. The count is derived from send records, never from a mutable counter alone (`docs/BILLING.md`).
- **Tenant isolation.** Every query on customer data is scoped by account. Another account's resource returns `404`, never `403`. (Mechanism: row-level security or a query wrapper, see `docs/ARCHITECTURE.md`.)
- **Migrations are additive.** Remove or rename only in a later release. Destructive SQL needs the `destructive-migration` label, which only a human adds.
- **Model calls go through AI Gateway.** Each built-in agent has a spend cap and a kill switch.

---

## Conventions

- **IDs:** `{prefix}_{24 chars}`, made by `generateId(prefix)` in `packages/ids`. The alphabet is `0-9A-Za-z`. Never call `nanoid()` or `crypto.randomUUID()` for an entity ID. IDs are opaque text: never parse them or sort by them. Prefixes are **(proposed)**. Add a prefix here whenever you create a table, including Better Auth plugin tables.

  | Prefix | Entity | Prefix | Entity |
  |---|---|---|---|
  | `usr_` | user | `ctc_` | contact |
  | `acc_` | account (workspace) | `lst_` | audience or list |
  | `mem_` | member | `bct_` | broadcast |
  | `dom_` | sending domain | `msg_` | email (one message to one address) |
  | `key_` | agent or API key record | `evt_` | email event |
  | `apr_` | approval request | `sup_` | suppression entry |
  | `act_` | activity log entry | `cns_` | consent record |
  | `tpl_` | template | `run_` | agent run |

  API key secrets and agent key secrets use their own visible prefixes (to be set in `docs/API.md`), are shown once and stored hashed.
- **Tables:** Better Auth tables keep its singular names. Our own tables are plural `snake_case`.
- **Naming:** files `kebab-case`, types and components `PascalCase`, variables and functions `camelCase`, constants `SCREAMING_SNAKE_CASE`, JSON fields `camelCase`.
- **Roles:** owner, admin, developer, marketer **(conflict: see Known conflicts)**. Agent keys get scopes, never a role. Check role or scope on every route and tool.
- **Validation:** Zod on every request body, query, MCP tool input and webhook.
- **Errors:** one shape, `{ "error": { "code", "message", "field" } }`, with stable `snake_case` codes. Handle failures at every I/O boundary (Postgres, KV, R2, Queues, SES, Polar, AI Gateway, fetch). The `/resend` path returns Resend's error shape.
- **Safe retries:** every create route accepts an `Idempotency-Key` header. Every SES send carries our message ID so a retry never sends twice.
- **Pagination:** cursor based, never offset.
- **TypeScript:** strict. No `any`. Use `unknown` and narrow it.
- **UI:** follow `DESIGN.md`.
  - Brand is Airmail cobalt `#2564e0`. Violet means an agent did it (square dotted stamp avatar, the word "Agent"). People get blue circle avatars. They never swap.
  - Fonts: Instrument Sans, Instrument Serif, JetBrains Mono.
  - Every status shows a word and an icon, never colour alone. Status families: success, warning, danger, complaint, engage, neutral.
  - Approval cards use the hold-slip component. Approve, edit and reject always appear in the same order.
  - Sentence case everywhere. US spelling. WCAG 2.2 AA in light and dark. Every list has loading, empty and error states.
- **Copy:** plain, short US English in UI, errors, docs and comments. No machine-sounding words. An error says what went wrong and what to do next.
- **Dependencies:** ask before adding any package.
- **Docs:** one term per thing (see `docs/GLOSSARY.md`). Update the doc in the same change that makes it wrong. Never leave two docs stating the same number: the doc named as owner holds it, the others link to it.

---

## Branch strategy

1. **Every deployment happens from `main`.** Nothing is deployed from any other branch. CI deploys after a merge.
2. **Every new feature or session gets its own branch,** created from an up-to-date `main`, named `<type>/<short-name>` in lowercase kebab case. Types: `feat`, `fix`, `docs`, `chore`, `test`, `ci`, `refactor`. Example: `feat/send-email-route`. Never work on `main`. Never reuse an old branch.
3. **When the work is done, open a pull request into `main`.** The `ship` skill pushes the branch, opens the PR and gets CI green. The PR title is a conventional commit line, for example `feat: add send email route`.
4. **Mridu merges the pull request** (squash). No agent merges a PR or turns on auto-merge. When CI is green, tell Mridu the PR is ready to merge, with its link, and stop.
5. **After the deploy succeeds, delete the branch** on GitHub and locally. Keep it if the deploy failed, until the fix is deployed. Never delete `main`.

If a session starts and a branch's PR is merged and its deploy is green, delete that branch before new work. Use conventional commits (`feat:`, `fix:`, `test:`, `docs:`, `chore:`). Never use `--no-verify`.

---

## Gotchas

- `import { env } from "cloudflare:workers"` works at module scope for config and secrets. Do no I/O (Postgres, KV, DO calls, fetch) outside a request.
- Hyperdrive pools in transaction mode and resets session settings when a connection returns to the pool. Set per-request settings inside the transaction. Keep transactions short, with no outside calls while one is open. Keep Hyperdrive query caching **off**, or a cached result could reach another account.
- Neon's free plan scales to zero (cold start). Keep that off the send path or accept the delay in beta.
- KV can take up to about a minute to update everywhere. Never use it for auth, suppression or permission decisions.
- Queues deliver at least once and not always in order. Messages max 128 KB. Send IDs, not bodies.
- Workflows: step results max 1 MiB. Break a broadcast into batches of contacts per step.
- Durable Objects can be replaced when code updates. Keep state in storage, not memory.
- SES: raw MIME gives full header control but you must build it correctly (encoding, `Message-ID`, `List-Unsubscribe`). A new SES account starts in the sandbox with low limits: warm-up caps exist for that reason. The SES tenant fee is unknown, see Open decisions.
- SES events arrive through EventBridge and can repeat or arrive late. Handlers must be idempotent.
- Apple Mail Privacy Protection and link scanners make opens and clicks look real. Mark them as likely machine activity, never bill or act on them as real engagement.
- Tests never call SES, Polar or an outside model. The test outbox works only when `ENV=test`, and a test proves production cannot use it.
- Windows paths and shells: scripts and hooks must work in PowerShell and POSIX shells.

---

## How a session runs

1. Read the last 2 entries of `docs/SESSION_LOG.md` and run `git status`. Delete any branch whose PR is merged and deployed. Create the new branch from an up-to-date `main`.
2. State a short plan, with a check for each step (`[step] → verify: [check]`). If the prompt has two readings, ask.
3. Implement. Read every file before you edit it. Make the smallest change that solves the task. Write tests with the code. Update any doc your change makes wrong.
4. Run locally: typecheck, lint, the affected unit tests. Add `test:workers`, `test:access` and `test:approval` when you touched core, api, mcp, auth or agents. Add `test:safeguards` when you touched sending, contacts, consent, billing limits or events. Add `pnpm size` when you touched the dashboard or site.
5. Run the **`ship`** skill: push, open the PR, watch CI, fix (3 attempts at most), then tell Mridu the PR is ready to merge.
6. Run the **`log-session`** skill.

If you hit a conflict between docs, an open decision that blocks you, or a rule that looks wrong, stop and ask Mridu. Record the answer in `docs/DECISIONS.md`. If you break something, say so plainly and fix it in the same session.

---

## Definition of done

- Typecheck, lint and all affected tests pass locally. New behavior has tests.
- Migrations are generated, the SQL was read, and it is additive (or approved).
- API and MCP changes are additive and `docs/API.md` matches.
- No new dependency without approval. Size budgets pass.
- CI is green and Mridu has the PR link to merge, or the session stopped after 3 attempts with a written report.
- After the merge, the deploy from `main` is green and the branch is deleted.
- Session log entry added.

---

## Open decisions

Remove a line when Mridu settles it and log it in `docs/DECISIONS.md`. Proposed default is in brackets. Build on a default only after saying so in the PR.

- Is the 30 marketing emails per contact ceiling pooled across the account or counted per contact? [pooled]
- What happens when an account goes over its plan's contact count? [keep sending, warn, and move the plan up at the next bill]
- Postgres host. [Neon for the beta]
- SES region at launch. [US East only]
- SES tenant fee and per-customer account cost. Unknown. Track from the beta.
- Final public API base URL: `api.altsend.dev/v1` and `/resend` (tech stack) or `api.altsend.com/emails` (compare page).
- Hosted sign-up forms: double opt-in and consent proof assume them, but no screen or MVP feature builds a form builder.
- Margin: $0.18 per 1,000 emails assumed ($0.16 SES, about $0.02 Cloudflare). Daily senders lose money from Growth up. Accepted, tracked from the beta.

## Known conflicts between the planning documents

Do not pick a side silently. Ask Mridu when your task touches one, then record the answer.

1. **Roles:** tech stack says owner, admin, developer, viewer. Screens say owner, admin, developer, marketer.
2. **Signed approval link lifetime:** 72 hours in the tech stack, 24 hours in the screens.
3. **Pre-send check blocking:** the MVP says only legal must-haves and marketing sent as transactional block. The screens say any "Fix" result, such as a broken link, blocks.
4. **Tracking host name** appears as `links.ledgerly.app`, `links.mail.ledgerly.app` and `t.mail.acme.dev` in design samples. They are made-up examples. The real tracking host is set by config.
5. **Stale design files:** `06-screens.md`, `03-layout.md` and the design README still list self-hosted and open-source screens that the MVP dropped. Treat the MVP document and `docs/SCREENS.md` as the master.

---

## When compacting

Keep: current branch, PR number, whether Mridu has merged it, CI run ID and its failing jobs, fix attempt count, the list of modified files, and open questions for Mridu.

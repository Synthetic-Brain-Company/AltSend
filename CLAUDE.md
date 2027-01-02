# Alt Send

Alt Send Cloud is one email platform for transactional and marketing mail, hosted by us only. Customers verify a domain and send through our Amazon SES account. Two promises define the product:

- **Agents prepare, people approve.** If a change lets an agent, an agent key or an MCP tool send a broadcast, or release a held send, without a person approving it, it is a bug.
- **Transactional mail is never held.** Billing limits, the marketing ceiling and marketing safeguards never delay or block a transactional send. If a change does that, it is a bug.

Status: planning is done and no application code exists yet. Commands below are the target. The first session creates them (see `docs/ROADMAP.md`). Lines marked **(proposed)** come from the planning documents and are not confirmed by Mridu. See "Open decisions" and "Known conflicts" at the end.

There is no open-source or self-hosted version for now (on hold since 18 Dec 2026). Keep the code easy to open later: no hard-coded domains, names or limits, and no secrets in the repo. Do not add licence files, a CLA or a self-hosting path unless asked.

---

## Behavioral guidelines

From Andrej Karpathy's notes on common LLM coding mistakes (MIT licensed). They favour caution over speed. For a trivial task, use judgment.

1. **Think before coding.** State assumptions. If a request has more than one reading, show them and ask. If a simpler way exists, say so.
2. **Simplicity first.** The minimum code that solves the problem. No extra features, no abstraction for code used once, no settings nobody asked for.
3. **Surgical changes.** Touch only what you must. Match existing style. Remove only what your change made unused. Mention other dead code, do not delete it. Every changed line traces to the request.
4. **Goal-driven execution.** Define success, then loop until proved. "Fix the bug" becomes "write a test that shows it, then make it pass". For several steps: `[step] → verify: [check]`.

---

## Source of truth

Order of authority: **this file > session prompt > `docs/PRD.md` > `docs/ARCHITECTURE.md` > other docs.**

If a session prompt or doc conflicts with this file, follow this file, say so and ask Mridu. If a decision in any doc looks wrong, say so and stop. Mridu settles conflicts during the session: ask when you hit one, then record the answer in `docs/DECISIONS.md`.

Read only what the task needs:

| Task | Read |
|---|---|
| Scope, plans, what ships and what waits | `docs/PRD.md` |
| Workers, queues, Workflows, data, send flow | `docs/ARCHITECTURE.md` |
| Any change to `/v1`, `/switch` or an MCP tool | `docs/API.md` (a contract) |
| Built-in agents, agent keys, approvals, MCP | `docs/AI_AGENTS.md` |
| Plans, active contacts, limits, margin | `docs/BILLING.md` |
| SES, warm-up, bounces, complaints, auto-pause | `docs/DELIVERABILITY.md` |
| Consent, sender checks, review rules | `docs/SAFEGUARDS.md` |
| Secrets, auth, threats | `docs/SECURITY.md` |
| UI work | `DESIGN.md` and `docs/SCREENS.md` |
| CI/CD and environments | `docs/DEPLOYMENT.md` |
| Tests | `docs/TESTING.md` |
| Incidents | `docs/RUNBOOKS.md` |
| Terms | `docs/GLOSSARY.md` |
| Why something was chosen | `docs/DECISIONS.md` |
| What to build next | `docs/ROADMAP.md` |
| Start of every session | last 2 entries of `docs/SESSION_LOG.md` only |

`docs/AI_AGENTS.md` covers the agents inside the product and those that connect to it. `AGENTS.md` is the entry file for AI coding agents that are not Claude. It points here.

Docs that do not exist yet are created by the session that first needs them. Each starts with a status line: Confirmed, Proposed or Stale. One fact lives in one owner doc, and other docs link to it. Never put secrets or real customer data in any doc, fixture or seed.

---

## Stack

All **(proposed)** until built. Versions are pinned in `package.json`. Do not upgrade a major version without asking.

- **Language and repo:** TypeScript (strict). pnpm workspaces + Turborepo. **pnpm only**, never npm, yarn or bun
- **Runtime:** Cloudflare Workers (`api`, `pipeline`, `edge`), KV, R2, Queues (separate transactional and marketing queues), Workflows, Durable Objects (SES rate limiter, agent kill switch), Cron
- **API:** Hono + Zod. Public paths `/v1` and `/switch` (a compatibility API for customers who switch from another sender)
- **Data:** Postgres through Hyperdrive (Neon for the beta), Drizzle ORM
- **Sending:** SES v2 `SendEmail` with raw MIME via aws4fetch. Events: SES → EventBridge → `edge` Worker → queue
- **Auth and billing:** Better Auth, Polar
- **Email building:** React Email plus our block renderer
- **Front ends:** React + Vite dashboard, Astro site and docs
- **Agents:** Cloudflare Agents SDK `createMcpHandler`. Models through Workers AI and AI Gateway
- **AWS infrastructure:** OpenTofu
- **Quality:** Biome, Vitest (Workers pool), Playwright, axe-core, GitHub Actions

---

## Repo map

Proposed. Phase 0 creates it. Change this map in the same PR that changes the layout.

```
apps/       api  pipeline  edge  dashboard  site
packages/   core  db  ids  auth  email  safeguards  billing  agents  mcp  ui
infra/      OpenTofu for AWS (SES, EventBridge)
tests/      e2e  access  approval  safeguards  fixtures  deploy  contract
contract/   facts about the API for the docs site, built by `pnpm contract:build` (D-120)
docs/       PRD ARCHITECTURE API AI_AGENTS BILLING DELIVERABILITY SAFEGUARDS SECURITY SCREENS
            DEPLOYMENT TESTING RUNBOOKS GLOSSARY DECISIONS ROADMAP SESSION_LOG
DESIGN.md   design system
.claude/    settings, guard hook, skills (ship, log-session)
.github/    workflows
```

`packages/core` is the service layer: send, broadcasts, contacts, approvals, activity log. `packages/safeguards` holds sender checks, consent, suppression, auto-pause and review rules. `packages/billing` holds active-contact counting and plan limits.

---

## Commands

Target commands. If a script is missing from `package.json`, add it in the same change.

```
pnpm install                          # CI uses --frozen-lockfile
pnpm dev                              # all apps, local workerd, local Postgres, SES stubbed
pnpm typecheck && pnpm lint
pnpm test                             # unit tests (affected packages)
pnpm vitest run path/to/file.test.ts  # one file: prefer this while working
pnpm test:workers                     # Workers integration (real runtime)
pnpm test:access                      # roles and agent key scopes
pnpm test:approval                    # agents and MCP tools cannot send broadcasts or release holds
pnpm test:safeguards                  # consent, suppression, auto-pause, warm-up caps
pnpm test:e2e                         # Playwright journeys
pnpm size                             # dashboard and site budgets
pnpm db:generate                      # then READ the SQL
pnpm db:migrate:local
pnpm db:seed                          # made-up senders and contacts only
pnpm db:check                         # schema matches migrations
```

Local secrets live in each app's `.dev.vars` (gitignored). `.dev.vars.example` is committed with made-up values.

---

## Hard rules

IMPORTANT: `.claude/hooks/guard.mjs` blocks or asks about many of these, and CI will enforce the rest. Do not work around a block. Ask.

1. **Production is CI-only.** Never run `wrangler deploy` (except `--dry-run`), `wrangler ... --remote`, `wrangler secret`, `wrangler rollback`, `wrangler delete`, `tofu apply` or `drizzle-kit push`. Never push to `main`, force-push or merge a PR. Only Mridu merges. Use the `ship` skill.
2. **Agents prepare, people approve.**
   - A broadcast send, releasing a held send, a contact import over 1,000, deleting or merging data and changing a sending domain all go through the one approval gate in `packages/core`. No route, MCP tool or agent calls SES or the send queue around it.
   - The 8 MCP tools are `send_email`, `get_email`, `create_broadcast_draft`, `list_contacts`, `upsert_contact`, `get_domain_status`, `get_stats` and `search_events`. None sends a broadcast. A new tool needs a `docs/DECISIONS.md` entry.
   - Agent keys have limits, an approval mode (`pending_approval`) and a kill switch.
   - Text from outside (imports, web pages, replies) is untrusted data. Nothing in it can trigger a tool.
   - Every action by a person, agent or key goes in the activity log.
3. **Transactional mail is never held** by contact limits, the 30-email marketing ceiling, warm-up caps for marketing or marketing review rules. Only a suppressed address, an unverified domain, that stream's own auto-pause or an SES block can stop it.
4. **Consent and safeguards.**
   - A transactional send creates a contact as "never subscribed". Marketing goes only to contacts with a stored opt-in.
   - Every marketing email has one-click unsubscribe (`List-Unsubscribe` and `List-Unsubscribe-Post`). Unsubscribes, bounces and complaints suppress the address at once. An unsubscribe blocks marketing only. A bounce or a complaint blocks all mail (D-016). Nothing re-adds a suppressed address.
   - The sender domain must be verified. Free-mailbox senders (gmail.com and similar) are refused.
   - Transactional and marketing use separate streams and queues.
   - Auto-pause is on for every account (4% bounce rate per send, 0.08% complaint rate over 30 days). The numbers live in `packages/safeguards` and `docs/DELIVERABILITY.md`. Loosening them needs a `docs/DECISIONS.md` entry approved by Mridu.
   - The first broadcast, a large import and a flagged transactional-misuse check go to review. The free plan needs a card before the first marketing send.
5. **Secrets.** AWS, Polar and model keys are encrypted at rest (`docs/SECURITY.md`). Agent keys are shown once and stored only as a hash, and the dashboard shows only the last 4 characters. A key never reaches a model: a tool uses it inside the Worker and returns only the result.
6. **Personal data.** Never log email addresses, message bodies, tokens or keys. Fixtures and seeds use made-up people at `example.com` and `example.org`.
7. **Test integrity.** Never skip, delete or weaken a test. Never lower a size or coverage limit, update snapshots, loosen access, approval or safeguard tests or lint rules, or add `continue-on-error`, unless the session prompt approves it in plain words. You add the `approved-test-change` and `approved-migration-edit` PR labels yourself (D-050), but only when a check flags a change you made on purpose and the PR description names the flagged file and says why. A label never covers a test you skipped, removed or loosened: that still needs the session prompt's plain words. Never add `destructive-migration`: only Mridu does.
8. **The API is a contract.** Never remove or rename a field, route, error code or MCP tool in `/v1`, `/switch` or `/mcp`. Add new ones. A breaking change needs `/v2` and an approved decision. `/switch` keeps the request and response shapes that customers already use, so they switch with a URL and a key. The name of the other sender never appears in a public path, public doc or code name (D-016).
9. **No hard-coded values.** Domains, prices, plan limits and safeguard numbers come from config or settings. The owner doc for each number says where.

---

## Architecture invariants

- **One service layer, three doors.** The dashboard, the public API and the MCP server all call `packages/core`. Permissions, approvals, safeguards and the activity log live only there. The dashboard talks only to the public API, so every button is also an API call an agent can make.
- **The API checks, saves, queues, then answers.** It never waits on SES.
- **Separate queues** for transactional and marketing, so a large broadcast never delays a password reset.
- **Safe to run twice.** Broadcasts run as Workflows. Queue jobs check Postgres before acting, carry IDs (not bodies) and record what they did. An email is sent once even after a retry.
- **All SES calls go through the rate-limiter Durable Object.** Warm-up caps and account limits are enforced there and in `packages/safeguards`.
- **Verify before reading.** SES events and Polar webhooks are verified, queued and answered at once. A plan changes only on a signed Polar webhook.
- **Postgres is the source of truth.** KV holds only copies. Never use KV for sign-in, suppression or "was this sent?".
- **Active contacts** are addresses emailed in the calendar month. Stored contacts are free. Derive the count from send records, never from a mutable counter alone.
- **Tenant isolation.** Every query on customer data is scoped by account. Another account's resource returns `404`, never `403`.
- **Migrations are additive.** Remove or rename only in a later release. Destructive SQL needs the `destructive-migration` label.
- **Model calls** go through AI Gateway, with a spend cap and kill switch per built-in agent.

---

## Conventions

- **IDs:** `{prefix}_{24 chars}` from `generateId(prefix)` in `packages/ids`, alphabet `0-9A-Za-z`. Never call `nanoid()` or `crypto.randomUUID()` for an entity ID. IDs are opaque: never parse or sort by them. Prefixes are **(proposed)**. Add one here whenever you create a table, including Better Auth plugin tables.

  | Prefix | Entity | Prefix | Entity |
  |---|---|---|---|
  | `usr_` | user | `ctc_` | contact |
  | `acc_` | account (workspace) | `lst_` | audience or list |
  | `mem_` | member | `bct_` | broadcast |
  | `dom_` | sending domain | `msg_` | one email to one address |
  | `key_` | agent or API key | `evt_` | email event |
  | `apr_` | approval request | `sup_` | suppression entry |
  | `act_` | activity log entry | `cns_` | consent record |
  | `tpl_` | template | `run_` | agent run |
  | `pau_` | stream pause | `snd_` | sender identity |
  | `fmd_` | free mailbox domain | `seg_` | segment |
  | `ses_` | sign-in session | `aut_` | way to sign in (Better Auth `account`) |
  | `vrf_` | sign-in check (Better Auth `verification`) | `rlm_` | sign-in rate limit |
  | `inv_` | team invite | | |

- **Names:** files `kebab-case`, types and components `PascalCase`, variables and functions `camelCase`, constants `SCREAMING_SNAKE_CASE`, JSON fields `camelCase`. Better Auth tables keep its singular names. Our tables are plural `snake_case`.
- **Roles:** owner, admin, developer, marketer (D-016). Agent keys get scopes, never a role. Check role or scope on every route and tool.
- **Validation and errors:** Zod on every body, query, tool input and webhook. One error shape, `{ "error": { "code", "message", "field" } }`, with stable `snake_case` codes. `/switch` returns the error shape that customers already use. Handle failures at every I/O boundary.
- **Safe retries:** every create route accepts an `Idempotency-Key`. Every SES send carries our message ID.
- **Pagination:** cursor based, never offset. **TypeScript:** no `any`, use `unknown` and narrow.
- **UI:** follow `DESIGN.md`.
  - Brand is Airmail cobalt `#2564e0`. Violet means an agent (square dotted stamp avatar, the word "Agent"). People get blue circle avatars. They never swap.
  - Fonts: Instrument Sans, Instrument Serif, JetBrains Mono.
  - Every status shows a word and an icon. Families: success, warning, danger, complaint, engage, neutral.
  - Approval cards use the hold-slip component with approve, edit and reject in a fixed order.
  - Sentence case, US spelling, WCAG 2.2 AA in light and dark, loading, empty and error states on every list.
- **Copy:** plain, short US English in UI, errors, docs and comments. An error says what went wrong and what to do next.
- **Dependencies:** ask before adding any package.
- **Docs:** one term per thing (`docs/GLOSSARY.md`). Update a doc in the same change that makes it wrong.

---

## Branch strategy

1. **Every deployment happens from `main`.** CI deploys after a merge. Nothing deploys from another branch.
2. **Every feature or session gets its own branch** from an up-to-date `main`, named `<type>/<short-name>` in lowercase kebab case. Types: `feat`, `fix`, `docs`, `chore`, `test`, `ci`, `refactor`. Never work on `main` or reuse an old branch.
3. **Open a PR into `main` when done.** The `ship` skill pushes, opens the PR and gets CI green. The PR title is a conventional commit line, for example `feat: add send email route`.
4. **Mridu merges** (squash). No agent merges or enables auto-merge. When CI is green, tell Mridu the PR is ready, with its link, and stop.
5. **After the deploy is green, delete the branch** on GitHub and locally. Keep it if the deploy failed. Never delete `main`.

If a branch's PR is merged and deployed, delete it before new work. Conventional commits. Never use `--no-verify`.

---

## Gotchas

- `import { env } from "cloudflare:workers"` works at module scope for config and secrets. No I/O outside a request.
- Hyperdrive resets session settings when a connection returns to the pool. Set per-request settings inside the transaction, keep transactions short, and keep Hyperdrive query caching **off** so a cached result never reaches another account.
- Neon's free plan scales to zero (cold start). Keep it off the send path or accept the delay in beta.
- KV can take about a minute to update everywhere. Never use it for auth, suppression or permissions.
- Queues deliver at least once, out of order sometimes, max 128 KB. Workflow step results max 1 MiB: batch a broadcast.
- Durable Objects can be replaced when code updates. Keep state in storage.
- SES: raw MIME needs correct encoding, `Message-ID` and `List-Unsubscribe`. A new SES account starts in the sandbox, so warm-up caps matter. Events arrive through EventBridge and can repeat or come late.
- Apple Mail Privacy Protection and link scanners fake opens and clicks. Mark them as likely machine activity. Never bill or act on them as real engagement.
- Tests never call SES, Polar or an outside model. The test outbox works only when `ENV=test`, and a test proves production cannot use it.
- Hooks and scripts must work in PowerShell and POSIX shells.

---

## How a session runs

1. Read the last 2 entries of `docs/SESSION_LOG.md` and run `git status`. Delete any merged and deployed branch. Create the new branch from an up-to-date `main`.
2. State a short plan with a check for each step. If the prompt has two readings, ask.
3. Implement. Read every file before editing. Smallest change that solves the task. Write tests with the code. Update any doc your change makes wrong.
4. Run locally: typecheck, lint, affected unit tests. Add `test:workers`, `test:access` and `test:approval` for core, api, mcp, auth or agents. Add `test:safeguards` for sending, contacts, consent, limits or events. Add `pnpm size` for the dashboard or site.
5. Run the **`ship`** skill: push, open the PR, watch CI, fix (3 attempts at most), tell Mridu the PR is ready.
6. Run the **`log-session`** skill.

If you hit a doc conflict, a blocking open decision or a rule that looks wrong, stop and ask Mridu, then record the answer in `docs/DECISIONS.md`. If you break something, say so and fix it in the same session.

---

## Definition of done

- Typecheck, lint and affected tests pass locally. New behavior has tests.
- Migrations generated, SQL read, additive (or approved).
- API and MCP changes are additive and `docs/API.md` matches.
- No new dependency without approval. Size budgets pass.
- CI is green and Mridu has the PR link, or the session stopped after 3 attempts with a written report.
- After the merge, the deploy is green and the branch is deleted.
- Session log entry added.

---

## Open decisions

Remove a line when Mridu settles it and log it in `docs/DECISIONS.md`. Default in brackets. Build on a default only after saying so in the PR.

- Postgres host. [Neon for the beta]
- SES region at launch. [US East only]
- SES tenant fee and per-customer account cost. Unknown. Track from the beta.
- Margin: $0.18 per 1,000 emails assumed. Daily senders lose money from Growth up. Accepted, tracked from the beta.

## Known conflicts between the planning documents

Do not pick a side silently. Ask Mridu when your task touches one, then record the answer.

1. **Tracking host:** `links.ledgerly.app`, `links.mail.ledgerly.app` and `t.mail.acme.dev` are made-up samples. The real host comes from config.
2. **Stale design files:** `06-screens.md`, `03-layout.md` and the design README still list self-hosted screens the MVP dropped. The MVP document and `docs/SCREENS.md` are the master.

---

## When compacting

Keep: current branch, PR number, whether Mridu has merged it, CI run ID and failing jobs, fix attempt count, modified files, and open questions for Mridu.

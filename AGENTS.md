# AGENTS.md

This file is for AI coding agents that are not Claude Code (Codex, Cursor, Gemini and others). Claude Code reads `CLAUDE.md` directly.

**`CLAUDE.md` is the master instruction file for every agent.** Read it fully before you do anything. If this file and `CLAUDE.md` disagree, `CLAUDE.md` wins.

Do not confuse this file with `docs/AI_AGENTS.md`. That one is about the agents inside the Alt Send product and the outside agents that connect to it.

## What this project is

Alt Send Cloud is one hosted email platform for transactional and marketing mail, sent through our Amazon SES account. It runs on Cloudflare Workers (api, pipeline, edge) with Postgres through Hyperdrive, queues, Workflows and Durable Objects. Customers pay by monthly active contacts. Agents can connect through API keys and an MCP server, but they only prepare work. A person approves broadcasts and held sends. There is no self-hosted or open-source version for now.

## The rules in short

1. Think before coding. State assumptions. Ask when unclear.
2. Simplicity first. Write the minimum code. Nothing speculative.
3. Surgical changes. Touch only what the task needs. Clean up only your own mess.
4. Goal-driven execution. Define a check for each step. Loop until it passes.
5. Production is CI-only. Never deploy, apply infrastructure, roll back, set secrets or publish by hand.
6. Branches: every feature or session gets its own `<type>/<short-name>` branch from `main` and ends in a PR into `main`. Only Mridu merges. Deploys happen only from `main`. Delete the branch after its deploy is green.
7. Never skip or weaken a test.
8. Agents prepare, people approve. No agent, key or MCP tool sends a broadcast or releases a held send.
9. Transactional mail is never held by billing limits, the marketing ceiling or marketing safeguards.
10. Marketing needs a recorded opt-in and one-click unsubscribe. Suppressed addresses are never re-added.
11. Secrets are encrypted at rest and never logged or shown to a model. No real addresses in fixtures.
12. Never remove or rename anything in `/v1`, `/compat` or `/mcp`. Add only.
13. Use `pnpm`. Use `generateId(prefix)` for IDs. Ask before adding a dependency.
14. When documents conflict or a decision is open, stop and ask Mridu. Do not pick silently.
15. Plain, short US English in docs, comments and UI text.

## Where things are

| Need | File |
|---|---|
| Full rules, stack, commands, ID table, open decisions | `CLAUDE.md` |
| Product scope and plans | `docs/PRD.md` |
| Design of the system | `docs/ARCHITECTURE.md` |
| HTTP API and MCP contract | `docs/API.md` |
| Agents, keys and approvals | `docs/AI_AGENTS.md` |
| Billing and plan limits | `docs/BILLING.md` |
| Deliverability and auto-pause | `docs/DELIVERABILITY.md` |
| Consent and safeguards | `docs/SAFEGUARDS.md` |
| Secrets, encryption, auth | `docs/SECURITY.md` |
| Design system and screens | `DESIGN.md`, `docs/SCREENS.md` |
| CI/CD and releases | `docs/DEPLOYMENT.md` |
| Tests | `docs/TESTING.md` |
| Incidents | `docs/RUNBOOKS.md` |
| Terms | `docs/GLOSSARY.md` |
| Past decisions | `docs/DECISIONS.md` |
| Plan and phases | `docs/ROADMAP.md` |
| Past sessions | `docs/SESSION_LOG.md` |

Some of these files do not exist yet. The session that first needs one creates it.

## Your session

Follow "How a session runs" and "Definition of done" in `CLAUDE.md`. End by adding an entry to `docs/SESSION_LOG.md`.

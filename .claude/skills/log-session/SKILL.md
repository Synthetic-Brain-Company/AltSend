---
name: log-session
description: Add an entry to docs/SESSION_LOG.md at the end of a session, and update docs/ROADMAP.md if a phase changed. Use after the ship skill, or when a session ends blocked.
---

# Log session

Future humans and agents read the last 2 entries of `docs/SESSION_LOG.md` at the start of a session. Write for them: plain, short US English, exact facts.

## 1. Find the next number

Open `docs/SESSION_LOG.md`. The newest entry is at the top. The new entry is that number plus one. If the file does not exist, create it with this header and start at Session 1:

```
# Session log

One entry per working session, newest at the top. At the start of a session, read the last 2 entries only. The `log-session` skill adds entries.

---
```

## 2. Write the entry

Add it directly under the header and the first `---` line, above the previous newest entry. Use this format:

```
## Session NN: <title> (branch `<name>`)

**Date:** YYYY-MM-DD
**Scope:** what was asked
**Done:** what changed: features, packages, migrations (and whether they are additive), API and MCP changes
**Decisions:** choices made and why. Link new entries in docs/DECISIONS.md
**Checked:** the exact commands run and their results. Include failures and flaky tests
**Not done:** what is left, open questions, anything Mridu must do (labels, secrets, a conflict to settle)
**Status:** Complete | Blocked

---
```

Rules:
- Be exact about checks. Write "typecheck: 0 errors, 142 of 142 unit tests pass, access tests 38 of 38", not "all good". If you did not run something, say so.
- If you broke something, say so and say how you fixed it.
- If the session was blocked, write what failed, what was tried, and your best hypothesis.
- Do not put secrets, keys, real email addresses or customer data in the log.

## 3. Update the other docs

- If a phase changed state, update its row in `docs/ROADMAP.md`.
- If you changed `/v1`, `/compat` or an MCP tool, check that `docs/API.md` says the same thing.
- If you added a table, check that its ID prefix is in `CLAUDE.md` > Conventions.
- If you changed how secrets, sign-in, keys or approvals work, check `docs/SECURITY.md` and `docs/AI_AGENTS.md`.
- If you changed a price, plan limit or safeguard number, change it only in the doc that owns it (`docs/BILLING.md`, `docs/DELIVERABILITY.md` or `docs/SAFEGUARDS.md`).
- If you changed the layout, update the repo map in `CLAUDE.md`.
- If Mridu settled an open decision or a known conflict, add it to `docs/DECISIONS.md` and remove the line from `CLAUDE.md`.

## 4. Commit

Commit the doc changes with `docs: log session NN`. Push the branch. Do not open a new PR for a log-only change if the session's PR is still open: push to the same branch.

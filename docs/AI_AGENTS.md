# AI agents

**Status: Proposed.** Mridu has not confirmed this page. It covers two things: the agents that **connect** to Alt Send (a customer's own agent, using an API key), and the agents that would run **inside** Alt Send (built-in agents). It says what is built and what is not. The rules are in `CLAUDE.md` (rules 2 and 5), and they win if this page differs. The reasons are in `docs/DECISIONS.md`.

## The promise

**Agents prepare, people approve.** If a change lets an agent, an agent key or an MCP tool send a broadcast, or release a held send, without a person approving it, it is a bug (CLAUDE.md, rule 2).

An agent may draft, look, ask and suggest. A person decides. The person is someone who is signed in with a cookie, and who is an owner or an admin of the account.

## What is built: agents that connect with a key

There is no separate "agent" account. An agent uses an **API key**. A key has scopes, and never a role.

### The key

- **Scopes.** A key has only the scopes that a person gave it when it was made. There are 23, such as `emails:send`, `contacts:write`, `broadcasts:write`, `broadcasts:send` and `approvals:read`. The list is in `packages/core` and in `docs/API.md`. A key without a scope is refused on that route with `403 missing_scope`, and the refused call leaves no trace.
- **Shown once.** The key is shown one time, when it is made. We store only a hash. Nobody can read it later, not even us. If it is lost, make a new key (D-100).
- **Approval mode.** A key has one of two modes. `pending_approval` (the default): when an action needs a person's approval, the key may save a **request** that a person decides. `blocked`: the key never asks, and the action is refused. A key cannot change its own mode to a looser one (D-100).
- **A daily write limit** and **an end time.** A key stops at its end time. A write beyond its daily limit is refused.
- **The kill switch.** `POST /v1/keys/{id}/pause` pauses a key at once. A paused key is refused on every route. A key can be revoked (`DELETE /v1/keys/{id}`), and it can be rotated (`POST /v1/keys/{id}/rotate`) into a new key with no more freedom than itself.
- **A key can never make a key with more scopes** than it has itself.
- **Another account's resource** gives `404`, never `403`.

### The approval gate

One gate in `packages/core` holds every action that a person must approve. No route, no tool and no key calls SES or the send queue around it (D-098). The six kinds:

| Kind | What it is |
|---|---|
| `broadcast_send` | Sending a broadcast |
| `release_hold` | Releasing a held send |
| `contact_import` | Importing more than 1,000 contacts |
| `delete_data` | Deleting a contact, or other data |
| `merge_data` | Merging two contacts |
| `domain_change` | Removing a sending domain |

How it works:

1. The action is asked for. If the caller is a key, the key saves a **request** and nothing runs. A request names exactly one subject: one draft and one revision, or one domain, or one contact.
2. A person, signed in as an owner or an admin, reads the request and approves or rejects it (`POST /v1/approvals/{id}/approve` or `/reject`). **A key can never call these two routes**, not even a key with every scope. It has no cookie, so it gets `401 not_signed_in`.
3. After it is approved, the same action is called again. The gate finds the approved request, marks it as used, and the action runs **once**. If anything after that fails, the whole transaction is rolled back and the approval is free again.
4. An approval in one account cannot run an action in another account. An approval for one draft cannot send another draft, or the same draft after an edit (a new revision).
5. A request that nobody decides, or that is approved and not used, expires by itself (D-114). The key that asked can take its own request back (`POST /v1/approvals/{id}/withdraw`). That only makes things safer.

A request, a decision and the action each write a line in the activity log, in the same transaction.

### The activity log

Every action by a person, an agent or a key is written, with who did it (`actorType`: `person`, `agent`, `key` or `system`, and `actorId`), what it did and the ID of the target. It holds no address, no body and no key. A read is not written (D-054). Read it with `GET /v1/activity`, with the `actorId` filter to see one key.

### Text from outside is data

Text that comes from outside is untrusted: an import, a web page, a reply, the words of a contact. Nothing in it can trigger an action. The code treats it as data and puts no such text in an instruction. This rule matters most for the built-in agents and the MCP tools below, which are not built. The API routes do not read a command from any text.

### What a key can never do

- Approve, reject or withdraw for a person. Lift a stream pause. Change a team member. These routes are for a signed-in person only.
- Send a broadcast without an approved request for exactly that draft and revision.
- Act on a paused, revoked or expired key.
- Read a secret: a key is never sent to a model. A tool uses it inside the Worker and gives back only the result.

## What is not built

### The MCP server

`packages/mcp` is an empty stub. It is **not built**, because the package it needs is not added yet. `CLAUDE.md` says to ask before adding a package, and the answer is still open. The packages are `agents` 0.39.0 (the Cloudflare Agents SDK, for `createMcpHandler`) and `@modelcontextprotocol/sdk` 1.32.3.

The plan is a server at `/mcp` with exactly eight tools. **None of them sends a broadcast.** A new tool needs a decision in `docs/DECISIONS.md`.

| Tool | What it does | Routes it wraps |
|---|---|---|
| `send_email` | Sends one transactional email | `POST /v1/emails` |
| `get_email` | Reads one email and its status | `GET /v1/emails/{id}` |
| `create_broadcast_draft` | Makes a draft. It does not send | `POST /v1/broadcasts` |
| `list_contacts` | Reads contacts | `GET /v1/contacts` |
| `upsert_contact` | Makes or updates a contact | `POST /v1/contacts` |
| `get_domain_status` | Reads the state of a domain | `GET /v1/domains/{id}` |
| `get_stats` | Reads the counts | `GET /v1/stats` |
| `search_events` | Searches delivery events | `GET /v1/events` |

Each tool will call `packages/core` with the caller from the key, so the scopes, the approval mode, the limits and the activity log apply the same way as for the API. A tool that the key has no scope for is not offered to it.

### Built-in agents

`packages/agents` is an empty stub. There is no built-in agent, no model call and no agent run in the code. The plan in `CLAUDE.md` is:

- Model calls go through AI Gateway, with a **spend cap** and a **kill switch** for each built-in agent.
- A built-in agent is a caller like any other: it has a key with scopes, an approval mode, limits and a kill switch. It prepares (for example a draft), and a person approves.
- The names and the jobs of the built-in agents are not decided.
- The ID prefix `run_` (an agent run) is reserved in `CLAUDE.md`. No table uses it yet.

### Other gaps

- **A person cannot withdraw an approval request by cookie.** Only the key that asked can withdraw it. A person can reject it.
- **The dashboard** does not exist, so there is no hold-slip screen with the approve, edit and reject buttons, and no violet "Agent" stamp. `DESIGN.md` says how they will look.
- **The last 4 characters of a key** will be shown in the dashboard. The API has the data. There is no screen yet.
- **`/switch`**, the compatibility API for customers of another sender, is not built. Its request and answer shapes are not known to us.
- **A route to create a key (`POST /v1/keys`)** is the only create route that does not accept an `Idempotency-Key`.

## Rules for changing this area

- Do not add a way to send a broadcast, release a hold, import over 1,000 contacts, delete, merge or remove a domain that skips the gate.
- A new MCP tool, a new approval kind or a new actor type needs a decision in `docs/DECISIONS.md`.
- Do not loosen a test in `tests/approval` or `tests/access` (CLAUDE.md, rule 7). Run `pnpm test:approval` and `pnpm test:access` for any change here.
- Never log or return a key, a token or an address.

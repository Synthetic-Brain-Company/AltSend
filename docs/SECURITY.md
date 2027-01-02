# Security

**Status: Proposed.** This file says how secrets, sign-in, keys and customer data are protected, and where each protection lives in the code. It lists what is not built. The rules are in `CLAUDE.md` (rules 2, 5, 6 and 8, and "Architecture invariants"), and they win if this file differs. The reasons are in `docs/DECISIONS.md`.

## Secrets

- **Where they live.** In the settings of each Cloudflare Worker, as the type **Secret**. Never in the repo, a doc, a fixture, a seed, a log or a test. Local values are in each app's `.dev.vars`, which Git ignores. `.dev.vars.example` is committed, with made-up values. `docs/DEPLOYMENT.md` lists every setting.
- **Which are secrets.** The three AWS values for SES (`SES_ACCESS_KEY_ID`, `SES_SECRET_ACCESS_KEY`, and `SES_SESSION_TOKEN` when used), `BETTER_AUTH_SECRET`, `UNSUBSCRIBE_SECRET` and the old ones in `UNSUBSCRIBE_PREVIOUS_SECRETS`, and `SES_EVENTS_SECRET`. A Polar key and a model key will join them when those are built.
- **Errors never show a value.** A bad setting names the setting and never the value. Tests check it for the SES keys and the unsubscribe secret.
- **Rotating.** The unsubscribe secret can change without breaking old links (D-026). A change of `BETTER_AUTH_SECRET` signs everyone out (D-139).

## API keys

- A key is shown once, when it is made. Only its SHA-256 hash is saved, and the dashboard shows only the last 4 characters (D-034, D-067). The secret has 256 bits of randomness, so a plain hash is enough.
- A key has scopes and never a role. Every route and tool checks the scope, and core checks it again, so a door cannot skip it (D-018 item 11).
- A key can have a daily write limit, an end time, an approval mode and a kill switch (pause). A key can be swapped for a new one with the same scopes (D-100, D-117, D-118).
- A key never reaches a model. A tool uses it inside the Worker and returns only the result (CLAUDE.md, rule 5). No model call exists yet.
- A key cannot approve, reject or lift a pause. Those routes answer `401 not_signed_in` to a key, whatever its scopes (D-140).

## People and sign-in

- Sign-in uses Better Auth with an email and a password of 12 to 128 characters. A session lasts 7 days. Sign-in and sign-up are rate limited in the database (D-139).
- A call that changes something, with the cookie, must come from a trusted web address (the `Origin` header). A read does not need it, because a browser does not let another site read the answer, and the API sends no open CORS header (D-139, D-141).
- The role is read from the `members` table on every call, so a change of role works at once.
- A signed-in person may read and change what their role's scopes allow, on the same routes as a key (D-141, D-146). A change needs a trusted `Origin`. The approval gate is the same as for a key: a scope never skips it.
- **Reset of a password and check of an address (D-152).** Both are built and both are off until system mail is set up. The answer to a reset request is the same for an address that is ours and one that is not, and it takes the same time, because the email is saved after the answer. A link works once and for one hour. A reset ends every other sign-in of that person. A person can ask 5 times an hour from one network address.
- **Team invites (D-153).** An owner or an admin invites a person by email. The token is 32 random bytes, shown once in the email, and saved only as a SHA-256 hash. It works for 7 days and once. The person must be signed in with the address that was invited. Every token that does not work (wrong, old, used, ended, or for another address) gets the same `404 invite_not_found`, so a guess or a stolen token learns nothing. An invite never makes an owner, and a key, an agent or an MCP tool cannot invite or join. The email has fixed words, because an account name or a person's name is text that anyone can choose and it would come from our own address. An account can make 20 invites a day, so our address cannot be used to mail strangers. The invite is saved in one transaction with the account locked, so two calls at the same moment cannot make two open invites for one address.
- **Picking an account (D-153).** A person who belongs to more than one account sends `X-Account-Id`. The account must be one of theirs, and the role is read from the `members` table for that account on every call. Any other ID gets the same `404 not_found`, so a person cannot find out which accounts exist.
- **Who may sign up (D-154).** The setting `AUTH_SIGN_UP` is `open` (the default) or `invite_only`. With `invite_only`, a person can sign up only with an address that has an open invite. The check is in the one place that makes a person, so no route goes around it. A bad value is a setup error and never falls back to open. The refusal is the same for every address with no open invite. It does show that an address has an invite when sign-up works, so it is rate limited like every sign-up (10 an hour from one network address).
- **Old sign-in rows (D-154).** Sessions, rate limit counts, links and invites hold network addresses and email addresses. A timed job deletes the ones that ended more than `SIGN_IN_RETENTION_DAYS` ago. It is off until the setting is set. It never deletes a row that still works, touches no person or account, and logs counts only. Ask a lawyer how many days are right.
- **Not built:** sign-out of all sessions, two-factor sign-in. See the open questions of D-139.

## Customer data

- **Tenant isolation.** Every query on customer data is scoped by the account of the caller. The account comes from the key or the person and from nowhere else. Another account's thing answers `404`, never `403`. Tests: `tests/access` (D-138).
- **Personal data.** Never log an address, a message body, a token or a key. Logs hold counts and codes. Fixtures and seeds use made-up people at `example.com` and `example.org` only.
- **Outside text is data.** Text from imports, web pages and replies can never trigger a tool or a send (CLAUDE.md, rule 2).
- **Bodies.** Email bodies are in R2 and Postgres holds the key. A timed job can delete old bodies (D-109, D-128).
- **Postgres is the truth.** KV is never used for sign-in, suppression, permissions or "was this sent?".

## Outside news

- **SES events** reach the `edge` Worker through EventBridge with a secret in the `x-api-key` header. The Worker checks it, queues the news and answers at once (D-037). The pipeline saves it later.
- **Polar webhooks** (not built) must be verified before they are read, queued and answered at once. A plan changes only on a signed Polar webhook (CLAUDE.md, "Architecture invariants").
- **Tracking links** (open and click) are signed. A wrong link still answers the same, so nobody can tell which emails exist (D-136). `TRACKING_ENABLED` is off until a lawyer has said yes.

## Production and test environments

- Production is CI-only. A person never deploys by hand, and no agent runs a command against production (CLAUDE.md, rule 1). `.claude/hooks/guard.mjs` blocks or asks about the risky commands.
- The test outbox saves emails and does not send them. It works only when `ENV` is exactly `test`. Never set `ENV` in Cloudflare. Scan tests fail if a committed config or workflow sets it (D-143).
- A test environment must not use the production R2 bucket, because the outbox keeps whole emails.

## Threats and where they are met

| Threat | Protection |
|---|---|
| An agent sends a broadcast without a person | The approval gate in core, and a key cannot decide an approval (D-098, D-140). `tests/approval` |
| A key or a cookie reads another account | Account from the caller only, `404` for another account. `tests/access` |
| A stolen cookie changes data from another site | The `Origin` check on every change by a person (D-139) |
| A leaked key | Shown once, hash only, scopes, limits, kill switch, rotation |
| A forged SES event | A secret header on the edge Worker (D-037) |
| A forged unsubscribe or tracking link | Signed links (D-026, D-136) |
| Fake opens and clicks from scanners | Marked as likely programs, never billed or acted on (D-136) |
| A prompt in imported text | Outside text is data and triggers nothing |
| Secrets in logs, docs or fixtures | Rule 6, and the settings errors that name no value |
| The test outbox on in production | One check, scan tests, and no committed `ENV` (D-143) |

## Not done

Threat model review by a person, a penetration test, audit of the dependencies, and a plan for a secret that leaks. Ask a lawyer about storing network addresses in sessions and rate limits (D-139). The clean-up job of D-154 limits how long they stay, once the setting is on.

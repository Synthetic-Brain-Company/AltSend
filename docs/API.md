# API

**Status: Proposed.** This is the contract for the public API. A route, field, error code or MCP tool in `/v1`, `/switch` or `/mcp` is never removed or renamed (CLAUDE.md, rule 8). New ones are added. A breaking change needs `/v2` and an approved decision. Only one route exists so far. It is built in D-035. Mridu has not confirmed the details.

## Rules for every route

- **Sign in.** Send the API key in the header `Authorization: Bearer <key>`. A key belongs to one account and has scopes (D-034). The account always comes from the key. A request can never name an account.
- **One error shape.** Every error answer is JSON: `{ "error": { "code": "...", "message": "...", "field": "..." } }`. The `field` is left out when no single field is to blame. The `code` is stable and in `snake_case`. The `message` says what went wrong and what to do next.
- **Another account's resource is `404`,** never `403`.
- **No caching.** Every answer has `Cache-Control: no-store`.
- **Safe retries.** Every create route accepts an `Idempotency-Key` header: 1 to 255 visible ASCII characters, no spaces. The same key in the same account is the same request.
- **The API never waits on SES.** It checks, saves, queues, then answers.
- **Request size.** A body over the limit gets `413`. The limit is a setting (`MAX_REQUEST_BYTES`).
- **JSON field names** are `camelCase`.

## `POST /v1/emails`

Sends one transactional email. Scope: `emails:send`.

**Body** (JSON object). A field that is not in this list is refused, so a typo is not ignored in silence.

| Field | Type | Notes |
|---|---|---|
| `from` | string | The sender address. Give `from` or `senderId`, not both. |
| `senderId` | string | A sender identity ID (`snd_...`). |
| `to` | string | One recipient address. Required. |
| `subject` | string | Required. |
| `text` | string | The plain text body. |
| `html` | string | The HTML body. Give `text`, `html` or both. |

**Answer: `202 Accepted`.** The email is saved and queued. It is not sent yet.

```json
{ "id": "msg_...", "status": "queued", "duplicate": false }
```

`duplicate` is `true` when the same `Idempotency-Key` was used before. The answer is then the first email's ID, and nothing new is saved.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. All give the same answer. |
| 403 | `missing_scope` | The key has no `emails:send` scope. |
| 400 | `invalid_request` | The body is not a JSON object, a field has the wrong type, a field is not known, or the `Idempotency-Key` is bad. The `field` names it. |
| 413 | `request_too_large` | The body is over the limit. |
| 400 | `invalid_email`, `invalid_subject`, `invalid_body`, `invalid_sender` | Core refused the input. The `field` names it. |
| 403 | `sender_domain_not_allowed`, `sender_domain_not_verified` | A free-mailbox sender, or a domain that is not verified. |
| 404 | `sender_domain_not_found`, `sender_not_found` | The domain or the sender identity is not in this account. |
| 422 | `sender_not_on_domain`, `recipient_suppressed` | The sender is not on its domain, or the address is suppressed. |
| 409 | `stream_paused` | The transactional stream is paused. |
| 503 | `queue_unavailable` | The email was saved, but could not be queued. Send the same request again, with the same `Idempotency-Key`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. The answer says nothing about the cause. |
| 404 | `not_found` | No such route. |
| 405 | `method_not_allowed` | Another method on a known route. The `Allow` header names the right one. |

Plans, contact limits and marketing rules never stop this route.

# API

**Status: Proposed.** This is the contract for the public API. A route, field, error code or MCP tool in `/v1`, `/switch` or `/mcp` is never removed or renamed (CLAUDE.md, rule 8). New ones are added. A breaking change needs `/v2` and an approved decision. Twenty-three `/v1` routes exist so far: `POST /v1/emails` (D-035), `POST /v1/emails/batch` (D-119), `GET /v1/emails` (D-058), `GET /v1/emails/{id}` (D-054), `GET /v1/events` (D-060), `GET /v1/stats` (D-062), `GET /v1/suppressions` (D-063), `GET /v1/streams` (D-064), `GET /v1/senders` (D-065), `GET /v1/activity` (D-066), `GET /v1/keys` (D-067), `GET /v1/contacts/{id}/consents` (D-068), `GET /v1/streams/pauses` (D-069), `GET /v1/senders/{id}` (D-070), `GET /v1/suppressions/{id}` (D-071), `GET /v1/keys/{id}` (D-072), `GET /v1/activity/{id}` (D-073), `GET /v1/events/{id}` (D-074), `GET /v1/streams/pauses/{id}` (D-075), `GET /v1/domains` (D-061), `GET /v1/domains/{id}` (D-061), `GET /v1/contacts` (D-059), `GET /v1/contacts/{id}` (D-059) and `POST /v1/contacts` (D-056). The unsubscribe page is below them (D-051), and so are the open and click links (D-136). Mridu has not confirmed the details.

## Rules for every route

The same facts in a form that programs read are in `contract/` (D-120). A new route goes into `apps/api/src/contract/routes.ts` too, then `pnpm contract:build`.

- **Sign in.** Send the API key in the header `Authorization: Bearer <key>`. A key belongs to one account and has scopes (D-034). The account always comes from the key. A request can never name an account.
- **One error shape.** Every error answer is JSON: `{ "error": { "code": "...", "message": "...", "field": "..." } }`. The `field` is left out when no single field is to blame. The `code` is stable and in `snake_case`. The `message` says what went wrong and what to do next.
- **A person is not a key.** The dashboard calls the same routes with the cookie of a sign-in (D-139). A route for a person lists roles, not scopes, and a key never opens it.
- **Another account's resource is `404`,** never `403`.
- **An expired key is refused everywhere.** A key that was swapped with a time for the old key to stop (D-117) gets `401 key_expired` on every route after that time. The key is not revoked: it simply is not valid any more. Use the new key.
- **A paused key is refused everywhere.** A key that was paused (the kill switch, D-100) gets `403 key_paused` on every route, reads too, until a person resumes it. A key with a daily limit gets `429 key_limit_reached` on a change after it used its limit. Sending email and reading are never stopped by the limit. A key whose `approvalMode` is `blocked` gets `409 approval_required` when it asks for something that needs a person (no request is saved).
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
| `subject` | string | Required, unless you send a `templateId`. |
| `text` | string | The plain text body. |
| `html` | string | The HTML body. Give `text`, `html` or both. Not needed with a `templateId`. |
| `templateId` | string | Optional. A template of your account (`tpl_...`, D-125). The subject, the text and the HTML then come from the template, so **leave out `subject`, `text` and `html`**: a call with both is refused with `invalid_template_values`. |
| `replyTo` | string | Optional (D-134). Where a reply goes. One plain address, such as `help@example.com`, with no name in it. We save it in lower case. It is sent as the `Reply-To` header. Without it, a reply goes to the from address. It can be on any site, a free mailbox too, because we never send to it. A bad address is refused with `invalid_reply_to`. |
| `tags` | array of strings | Optional (D-134). Words that group your emails, such as `["receipt", "order"]`. At most 5. A tag is 1 to 40 characters: letters, digits, `_`, `-` and `.`, starting with a letter or a digit. A tag that comes twice is kept once. Case matters. A tag is not a place for personal data, and it is never logged. A bad tag, or more than 5, is refused with `invalid_tags`. Find emails by tag with `GET /v1/emails?tag=`. |
| `values` | object | Optional, and only with a `templateId`. The words for the placeholders of the template, such as `{ "firstName": "Ann" }`. At most 20 entries. A name is 1 to 40 characters (letters, digits and `_`, starting with a letter). A value is 1 to 500 characters of plain text, with no line breaks or control characters. `{{email}}` is the address in `to`, and needs no value. |

**A template on a send (D-125).** The placeholders are filled with `values`, once, and the email is then sent like any other. A placeholder with no value uses its fallback. A placeholder with no value and no fallback is an error that names it (`invalid_template_values`), and nothing is saved. A value is escaped in the HTML. A value is not filled again, so a value that looks like `{{email}}` stays as text. Using a template needs no scope beyond `emails:send`. It never holds, delays or limits a transactional email.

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
| 400 | `invalid_reply_to`, `invalid_tags` | The `replyTo` is not one plain address, or a tag breaks the rules above (D-134). The `field` is `replyTo` or `tags`. |
| 400 | `invalid_template_values` | `values` without a `templateId`, a `templateId` together with `subject`, `text` or `html`, a bad name or value in `values`, or a placeholder with no value and no fallback. The `field` names it. |
| 404 | `template_not_found` | No template with this ID in your account. A template of another account gets the same answer. The `field` is `templateId`. |
| 403 | `sender_domain_not_allowed`, `sender_domain_not_verified` | A free-mailbox sender, or a domain that is not verified. |
| 404 | `sender_domain_not_found`, `sender_not_found` | The domain or the sender identity is not in this account. |
| 422 | `sender_not_on_domain`, `recipient_suppressed` | The sender is not on its domain, or the address is suppressed. |
| 409 | `stream_paused` | The transactional stream is paused. |
| 503 | `queue_unavailable` | The email was saved, but could not be queued. Send the same request again, with the same `Idempotency-Key`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. The answer says nothing about the cause. |
| 404 | `not_found` | No such route. |
| 405 | `method_not_allowed` | Another method on a known route. The `Allow` header names the right one. |

Plans, contact limits and marketing rules never stop this route.

## `POST /v1/emails/batch`

Sends up to 100 transactional emails in one call (D-119). Scope: `emails:send`. Each email is the same as one `POST /v1/emails`, and each one has its own answer. Plans, contact limits and marketing rules never stop this route.

**Body** (JSON object). A field that is not in this list is refused.

| Field | Type | Notes |
|---|---|---|
| `emails` | array | 1 to 100 emails. Each one has the fields of `POST /v1/emails`: `from` or `senderId`, `to`, `subject`, and `text`, `html` or both. |

Every email is checked for its fields before the first one is saved. If one email has a field that is wrong, the call answers `400` and **nothing is saved**. The `field` names the email by its position, such as `emails.2.subject`.

**Answer: `202 Accepted`.** The emails are saved and queued. They are not sent yet.

```json
{
  "results": [
    { "index": 0, "id": "msg_...", "status": "queued", "duplicate": false },
    { "index": 1, "error": { "code": "recipient_suppressed", "message": "...", "field": "to" } },
    { "index": 2, "id": "msg_...", "error": { "code": "queue_unavailable", "message": "..." } }
  ],
  "queued": 1,
  "failed": 2
}
```

- `results` has one entry for each email, in the order sent. `index` is the position, starting at 0.
- An entry with `status: "queued"` is saved and queued. `duplicate` is `true` when the same email was saved before with the same `Idempotency-Key`.
- An entry with `error` was not sent. The error is one of the errors of `POST /v1/emails` (a suppressed address, a sender that is not allowed, a stream that is paused, and so on). One email with an error never holds up the others: transactional mail is never held.
- An entry with both `id` and `error` (`queue_unavailable`) was saved but could not be queued. Send the batch again with the same `Idempotency-Key`.
- An entry with `error.code` `internal_error` says nothing about the cause. Send the batch again with the same `Idempotency-Key`.
- The call answers `202` when the body was good, even if some emails have errors. Look at `failed`, or at each entry.
- The emails are saved one after the other, in order.

**Idempotency-Key.** Send one key for the whole batch. The email at position N is saved with the key `<key>:N`, so sending the same batch again with the same key gives the same emails and saves nothing twice. A batch key is 1 to 250 visible characters, with no spaces (one email takes up to 255).

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `emails:send` scope. This is checked before the body is read. |
| 400 | `invalid_request` | The body is not a JSON object, `emails` is missing, empty or has more than 100 emails, a field of an email has the wrong type or is not known, or the `Idempotency-Key` is bad. The `field` names it. |
| 413 | `request_too_large` | The body is over the limit. Send fewer emails in one batch. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `POST`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/emails`

Lists the emails of your account, newest first, one page at a time. Scope: `emails:read` (D-058). A key with only `emails:send` gets `403 missing_scope`.

**Query.** All fields are optional. A name we do not know is refused, and so is a name that comes twice.

| Field | Meaning |
|---|---|
| `limit` | How many emails in a page: a whole number from 1 to 100. The default is 20. |
| `cursor` | The `nextCursor` of the page before. Send it as it is. Leave it out for the first page. |
| `status` | Only emails with this status: `queued`, `sent`, `delivered`, `bounced`, `complained` or `failed`. |
| `stream` | Only emails of this stream: `transactional` or `marketing`. |
| `failureCode` | Only emails that failed with this code, matched exactly, for example `ses_rejected` (D-096). A code is lower case letters, digits and underscores, starts with a letter, and is 1 to 64 characters long. Any other shape is refused. A code that no email has gives an empty page. |
| `contactId` | Only emails to this contact. It must be a contact ID, such as `ctc_` and 24 letters or digits. An address is not accepted (D-071). |
| `domainId` | Only emails sent from this domain. It must be a domain ID, such as `dom_` and 24 letters or digits. A domain name is not accepted. |
| `broadcastId` | Only the emails of this broadcast (D-110). It must be a broadcast ID, such as `bct_` and 24 letters or digits. Use it with `status=failed` and `failureCode` to see who did not get a broadcast, and why. A broadcast of another account, or one that does not exist, gives an empty page and no error. The two cases look the same. |
| `tag` | Only the emails with this tag (D-134). It must be a tag as `POST /v1/emails` describes: 1 to 40 characters, letters, digits, `_`, `-` and `.`, starting with a letter or a digit. It matches the whole tag and the exact case. A tag that no email has gives an empty page. |
| `since` | Only emails made at or after this time. |
| `until` | Only emails made before this time. |

A time is in UTC, to the second, with up to three digits after it: `2026-12-22T09:00:00Z` or `2026-12-22T09:00:00.123Z`. No other zone and no other shape. A day that does not exist, such as 30 February, is refused. The time is when the email was made (`createdAt`). `since` is in the window and `until` is not. If `since` is after `until`, the page is empty. The time filters work with every other filter and with `cursor` (D-077).

A contact or a domain of another account, or one that does not exist, gives an empty page and no error. The two cases look the same, so a key cannot find out if an ID exists in another account (D-078, D-085). `contactId` and `domainId` can be used together. To get the ID of a contact, read the contact list or one contact. The `to` address of each email is the address of that contact.

**Answer: `200 OK`.** Each email has the same fields as one email read alone (`GET /v1/emails/{id}`), without `events`. To see the events of an email, read that email. No body text is given back, and no SES ID.

```json
{
  "data": [
    {
      "id": "msg_...",
      "stream": "transactional",
      "status": "delivered",
      "from": "hello@example.com",
      "fromName": "Example Team",
      "replyTo": null,
      "tags": [],
      "to": "person@example.org",
      "subject": "Your receipt",
      "createdAt": "2026-12-22T09:00:00.000Z",
      "sentAt": "2026-12-22T09:00:05.000Z",
      "failureCode": null,
      "broadcastId": null
    }
  ],
  "nextCursor": "MjAyNi0xMi0yMlQwOTowMDowMC4xMjM0NTZafG1zZ18uLi4"
}
```

- `nextCursor` is `null` on the last page. Otherwise send it as `cursor` to get the next page. A cursor holds no address and no text. It is only a place in the list, so treat it as a closed box.
- An email that is made while you read the list is not shown to a page that you already passed. It shows when you start again from the first page.
- The list never gives an email of another account.
- Reading is not written to the activity log.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `emails:read` scope. |
| 400 | `invalid_request` | A query name that we do not know, a name that comes twice, a `limit` that is not digits, a `status` or `stream` that we do not know, a time in a wrong shape, or a `cursor` that is too long. The `field` names it. |
| 400 | `invalid_limit` | The `limit` is below 1 or above 100. The `field` is `limit`. |
| 400 | `invalid_cursor` | The `cursor` is not one that we gave you. The `field` is `cursor`. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `GET, POST`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/emails/{id}`

Reads one email of your account. Scope: `emails:read` (D-054). A key with only `emails:send` gets `403 missing_scope`.

**Answer: `200 OK`.** No body text is given back, and no SES ID.

```json
{
  "id": "msg_...",
  "stream": "transactional",
  "status": "delivered",
  "from": "hello@example.com",
  "fromName": "Example Team",
  "replyTo": null,
  "tags": [],
  "to": "person@example.org",
  "subject": "Your receipt",
  "createdAt": "2026-12-22T09:00:00.000Z",
  "sentAt": "2026-12-22T09:00:05.000Z",
  "failureCode": null,
  "broadcastId": null,
  "events": [{ "type": "delivered", "occurredAt": "2026-12-22T09:00:09.000Z" }]
}
```

- `status` is `queued`, `sent`, `delivered`, `bounced`, `complained` or `failed`. It only moves up: a late "delivered" never undoes a bounce. The one exception is a reject, which moves `queued` or `sent` to `failed`.
- `replyTo` is the address that a reply goes to, or `null` when it goes to the from address. `tags` is the list of tags that the sender gave, or an empty list (D-134).
- `fromName` is `null` when the email was sent from a plain address. `sentAt` is `null` until SES takes the email. `failureCode` is a short code such as `recipient_suppressed`, or `null`.
- `broadcastId` is the ID of the broadcast that the email belongs to (D-119), or `null` for a transactional email. Use it with `GET /v1/broadcasts/{id}` or the `broadcastId` filter of `GET /v1/emails`, `GET /v1/events` and `GET /v1/stats`.
- `events` is what SES told us, oldest first, at most 100. `type` is `delivered`, `hard_bounce`, `soft_bounce`, `complaint`, `reject` or `delivery_delay`. A `reject` means SES took the email and then refused to send it, and the status is then `failed` with the failure code `ses_reject_event`. A `delivery_delay` means SES will try again, and changes nothing else (D-055).
- Reading is not written to the activity log.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `emails:read` scope. |
| 404 | `message_not_found` | No such email in your account. An email of another account, an ID that is not one of ours and an ID that does not exist all give this same answer. The `field` is `id`. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `GET`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/events`

Searches what SES told us about your emails (deliveries, bounces, complaints, rejects and delays), and the opens and clicks that we saw on your marketing emails (D-136). Newest first, one page at a time. Scope: `emails:read` (D-060). A key with only `emails:send` gets `403 missing_scope`.

**Query.** All fields are optional. A name we do not know is refused, and so is a name that comes twice.

| Field | Meaning |
|---|---|
| `limit` | How many events in a page: a whole number from 1 to 100. The default is 20. |
| `cursor` | The `nextCursor` of the page before. Send it as it is. Leave it out for the first page. |
| `type` | Only events of this type: `delivered`, `hard_bounce`, `soft_bounce`, `complaint`, `reject`, `delivery_delay`, `opened` or `clicked`. |
| `likelyMachine` | `true` or `false` (D-136). `true`: only opens and clicks that look like a program (see below). `false`: only the others. Leave it out for all events. Any other value gives `400 invalid_request` with the field `likelyMachine`. |
| `messageId` | Only events of this email (an ID that starts with `msg_`). |
| `contactId` | Only events of the emails to this contact. It must be a contact ID, such as `ctc_` and 24 letters or digits. An address is not accepted (D-071). |
| `domainId` | Only events of the emails sent from this domain. It must be a domain ID, such as `dom_` and 24 letters or digits. A domain name is not accepted. |
| `broadcastId` | Only events of the emails of this broadcast (D-110). It must be a broadcast ID, such as `bct_` and 24 letters or digits. A broadcast of another account, or one that does not exist, gives an empty page and no error. |
| `stream` | Only events of the emails in this stream: `transactional` or `marketing`. |
| `since` | Only events that happened at or after this time. |
| `until` | Only events that happened before this time. |

A time is in UTC, to the second, with up to three digits after it: `2026-12-22T09:00:00Z` or `2026-12-22T09:00:00.123Z`. No other zone and no other shape. A day that does not exist, such as 30 February, is refused.

A contact or a domain of another account, or one that does not exist, gives an empty page and no error. The two cases look the same (D-079, D-086). `contactId`, `domainId` and `messageId` can be used together: the event must be of that email, and that email must be to that contact and sent from that domain.

With `stream`, the events are those of emails in that stream (D-092). Any other value gives `400 invalid_request` with the field `stream`. `stream` works with every other filter: an event must match all of them.

**Answer: `200 OK`.**

```json
{
  "data": [
    {
      "id": "evt_...",
      "messageId": "msg_...",
      "type": "hard_bounce",
      "occurredAt": "2026-12-22T09:00:09.000Z",
      "likelyMachine": false
    }
  ],
  "nextCursor": "MjAyNi0xMi0yMlQwOTowMDowOS4wMDAwMDBafGV2dF8uLi4"
}
```

- `occurredAt` is when it happened, as SES says. It is not when we saved it. The list is in that order.
- An event holds no address and no text from SES. To see the address of the email, read the email (`GET /v1/emails/{id}`).
- `likelyMachine` is `true` for an open or a click that looks like a program and not a person (D-136). It is always `false` for an event from SES. See "Opens and clicks" below.
- An email ID of another account, or one that does not exist, gives an empty page. It is the same answer for both.
- `nextCursor` is `null` on the last page.
- Reading is not written to the activity log.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `emails:read` scope. |
| 400 | `invalid_request` | A query name that we do not know, a name that comes twice, a `limit` that is not digits, a `type` that we do not know, a `messageId` that is not an email ID, a time in a wrong shape, or a `cursor` that is too long. The `field` names it. |
| 400 | `invalid_limit` | The `limit` is below 1 or above 100. The `field` is `limit`. |
| 400 | `invalid_cursor` | The `cursor` is not one that we gave you. The `field` is `cursor`. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `GET`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/events/{id}`

Reads one email event of your account by its ID. Scope: `emails:read` (D-074), the same as the search.

**Answer: `200 OK`.** The same fields as one entry of `GET /v1/events`, not wrapped in `data`.

```json
{
  "id": "evt_...",
  "messageId": "msg_...",
  "type": "hard_bounce",
  "occurredAt": "2026-12-22T09:00:09.000Z",
  "likelyMachine": false
}
```

- `occurredAt` is when it happened, as SES says. It is not when we saved it.
- An event holds no address and no text from SES. To see the address of the email, read the email (`GET /v1/emails/{id}`).
- `likelyMachine` is `true` for an open or a click that looks like a program and not a person (D-136). It is always `false` for an event from SES. See "Opens and clicks" below.
- Reading is not written to the activity log.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `emails:read` scope. This is checked before the ID. |
| 404 | `event_not_found` | No event with this ID in your account. An event of another account, and an ID that cannot be one of ours, get the same answer. The `field` is `id`. |
| 404 | `not_found` | Another method. Nothing else is on this path. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/contacts`

Lists the contacts of your account, newest first, one page at a time. Scope: `contacts:read` (D-059). A key without it gets `403 missing_scope`.

**Query.** All fields are optional. A name we do not know is refused, and so is a name that comes twice.

| Field | Meaning |
|---|---|
| `limit` | How many contacts in a page: a whole number from 1 to 100. The default is 20. |
| `cursor` | The `nextCursor` of the page before. Send it as it is. Leave it out for the first page. |
| `subscriptionStatus` | Only contacts with this status: `never_subscribed`, `subscribed` or `unsubscribed`. |
| `listId` | Only contacts that are on this list (D-112). It must be a list ID, such as `lst_` and 24 letters or digits. A list of another account, and a list that does not exist, give an empty page and no error. The two cases look the same. |
| `segmentId` | Only contacts that meet the rule of this segment (D-126). It must be a segment ID, such as `seg_` and 24 letters or digits. A segment of another account, and a segment that does not exist, give `404 segment_not_found` with the field `segmentId`. It works together with the other filters. |
| `blocked` | `true` or `false` (D-112). `true`: only contacts whose address is blocked for all mail (a bounce, a complaint or a manual block). `false`: only the others. An unsubscribe blocks marketing only, so it does not count here. Use `subscriptionStatus=unsubscribed` for it. Any other value gives `400 invalid_request` with the field `blocked`. |
| `since` | Only contacts made at or after this time. |
| `until` | Only contacts made before this time. |

A time is in UTC, to the second, with up to three digits after it: `2026-12-22T09:00:00Z` or `2026-12-22T09:00:00.123Z`. No other zone and no other shape. A day that does not exist, such as 30 February, is refused. The time is when the contact was made (`createdAt`). `since` is in the window and `until` is not. If `since` is after `until`, the page is empty. The time filters work with `subscriptionStatus` and with `cursor` (D-080).

**Answer: `200 OK`.**

```json
{
  "data": [
    {
      "id": "ctc_...",
      "email": "person@example.org",
      "subscriptionStatus": "subscribed",
      "firstName": "Ada",
      "lastName": null,
      "attributes": { "plan": "pro" },
      "createdAt": "2026-12-22T09:00:00.000Z"
    }
  ],
  "nextCursor": "MjAyNi0xMi0yMlQwOTowMDowMC4xMjM0NTZafGN0Y18uLi4"
}
```

- `nextCursor` is `null` on the last page. Otherwise send it as `cursor` to get the next page. It is a closed box (see the glossary).
- There is no search by address. An address in a URL reaches the logs of every proxy on the way. To find one contact, read the list, or keep the `id` that `POST /v1/contacts` gave you.
- The list never gives a contact of another account.
- Reading is not written to the activity log.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `contacts:read` scope. |
| 400 | `invalid_request` | A query name that we do not know, a name that comes twice, a `limit` that is not digits, a `subscriptionStatus` that we do not know, or a `cursor` that is too long. The `field` names it. |
| 400 | `invalid_limit` | The `limit` is below 1 or above 100. The `field` is `limit`. |
| 400 | `invalid_cursor` | The `cursor` is not one that we gave you. The `field` is `cursor`. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `GET, POST`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/contacts/{id}`

Reads one contact of your account by its ID. Scope: `contacts:read` (D-059).

**Answer: `200 OK`.** The same fields as one item of the list.

```json
{
  "id": "ctc_...",
  "email": "person@example.org",
  "subscriptionStatus": "subscribed",
  "firstName": "Ada",
  "lastName": null,
  "attributes": { "plan": "pro" },
  "createdAt": "2026-12-22T09:00:00.000Z"
}
```

`firstName` and `lastName` are `null` until they are set. `attributes` is an object of your own fields, empty until you set some (D-124).

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `contacts:read` scope. |
| 404 | `contact_not_found` | No such contact in your account. A contact of another account, an ID that is not one of ours and an ID that does not exist all give this same answer. The `field` is `id`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

Another method than GET, PATCH and DELETE on this path gets `404 not_found`.

## `PATCH /v1/contacts/{id}`

Changes the first name, the last name or the custom fields of one contact (D-124). Scope: `contacts:write`. It never changes the address, the status or the consent. Use `POST /v1/contacts/{id}/unsubscribe` and the consent routes for those.

**Body** (JSON object). At least one field. A field that is not in this list is refused.

| Field | Type | Notes |
|---|---|---|
| `firstName` | string or `null` | 1 to 100 characters of plain text. `null` removes it. |
| `lastName` | string or `null` | The same rules as `firstName`. |
| `attributes` | object | Your own fields, such as `{ "plan": "pro" }`. It changes only the fields that you name: a field that you do not name stays as it is. A value of `null` removes that field. See the rules below. |

**Rules for the details**, on this route, on `POST /v1/contacts` and in `POST /v1/contacts/import`:

- A name has no line breaks, no control characters and no characters that change the text direction. Spaces at the start and the end are cut off.
- A contact has at most 20 fields. The name of a field is 1 to 40 characters: lower case letters, digits and `_`, and it starts with a letter. A value is a string of 1 to 500 characters, with the same limits on characters as a name. A value cannot be a number, a list or an object. Send `"10"`, not `10`.
- An error never repeats what you sent. It names the field.
- Details are personal data. They are never in the activity log or in any other log. The log entry `contact.updated` holds the contact ID only.

**Answer: `200 OK`.** The contact, as `GET /v1/contacts/{id}` gives it, and `changed`.

```json
{
  "id": "ctc_...",
  "email": "person@example.org",
  "subscriptionStatus": "subscribed",
  "firstName": "Ada",
  "lastName": "Lovelace",
  "attributes": { "plan": "pro" },
  "createdAt": "2026-12-22T09:00:00.000Z",
  "changed": true
}
```

- It is safe to repeat. When nothing is different, `changed` is `false` and nothing is written or logged. It does not read an `Idempotency-Key`.
- Two calls at the same moment do not lose each other's fields.
- A call that is refused changes nothing. The checks come first.
- It counts against the daily limit of the key (D-100) when it changes something.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `contacts:write` scope. This is checked before the ID and the body. |
| 404 | `contact_not_found` | No such contact in your account. The `field` is `id`. |
| 400 | `invalid_request` | The body is not a JSON object, has no field, has a field that is not known, or a field has the wrong type. The `field` names it. |
| 400 | `invalid_name` | A name is empty, too long or has refused characters. The `field` is `firstName` or `lastName`. |
| 400 | `invalid_attributes` | A field name or a value is not valid, or the contact would have more than 20 fields. The `field` is `attributes` or `attributes.<name>`. |
| 429 | `key_limit_reached` | The key used its daily limit (D-100). |
| 413 | `request_too_large` | The body is over the limit. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/contacts/{id}/lists`

Lists the lists that one contact is on, the newest link first, one page at a time (D-116). It needs **both** scopes: `contacts:read` and `lists:read`. A key with only one gets `403 missing_scope`. It shows list names and counts and no address. A list holds no consent, so being on a list says nothing about opt-in.

**Query.** `limit` (1 to 100, default 20) and `cursor`, as for `GET /v1/lists`.

**Answer: `200 OK`.** `{ "data": [ { "id": "lst_...", "name": "Customers", "memberCount": 42, "createdAt": "...", "updatedAt": "..." } ], "nextCursor": null }`. A contact on no list gets an empty `data`.

**Errors.** As for `GET /v1/lists`, and `404 contact_not_found`. A contact of another account, an ID that is not one of ours and an ID that does not exist all give this same answer. The `field` is `id`.

## `GET /v1/contacts/{id}/consents`

Lists the consent records of one contact, newest first, one page at a time. Scope: `contacts:read` (D-068). A consent record says when a person agreed to marketing mail and how we learned of it. A record is never changed or removed, so this list is the proof that a person agreed. A key without the scope gets `403 missing_scope`.

**Query.** All fields are optional. A name we do not know is refused, and so is a name that comes twice.

| Field | Meaning |
|---|---|
| `limit` | How many records in a page: a whole number from 1 to 100. The default is 20. |
| `cursor` | The `nextCursor` of the page before. Send it as it is. Leave it out for the first page. |
| `source` | Only records with this source: `api`, `form`, `import` or `dashboard` (D-094). Any other value is refused. |
| `since` | Only records made at or after this time. |
| `until` | Only records made before this time. |

A time is in UTC, to the second, with up to three digits after it: `2026-12-22T09:00:00Z` or `2026-12-22T09:00:00.123Z`. No other zone and no other shape. A day that does not exist, such as 30 February, is refused. The time is when the record was made (`createdAt`). `since` is in the window and `until` is not. If `since` is after `until`, the page is empty. A contact of another account still gets `404 contact_not_found`. The time filters work with `cursor` (D-089).

**Answer: `200 OK`.**

```json
{
  "data": [
    {
      "id": "cns_...",
      "source": "form",
      "note": "Ticked the box on the pricing page",
      "createdAt": "2026-12-22T09:00:00.000Z"
    }
  ],
  "nextCursor": null
}
```

- `source` is `api`, `form`, `import` or `dashboard`: where the agreement came from.
- `note` is a short text about how the person agreed, as you wrote it. It is `null` when there is none.
- A contact that never agreed gives an empty page. That is not an error.
- `nextCursor` is `null` on the last page.
- Reading is not written to the activity log.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `contacts:read` scope. |
| 404 | `contact_not_found` | No contact with this ID in your account. A contact of another account gets the same answer. The `field` is `id`. |
| 400 | `invalid_request` | A query name that we do not know, a name that comes twice, a `limit` that is not digits, or a `cursor` that is too long. The `field` names it. |
| 400 | `invalid_limit` | The `limit` is below 1 or above 100. The `field` is `limit`. |
| 400 | `invalid_cursor` | The `cursor` is not one that we gave you. The `field` is `cursor`. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `GET`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/usage`

Counts the **active contacts** and the emails of your account in one calendar month (D-104). Scope: `usage:read`. A key without it gets `403 missing_scope`, before the query is read. An active contact is an address that we emailed in the month. Stored contacts are free and are not counted. The numbers come from the stored send records every time. They are not a counter.

**Query.** One optional field. A name we do not know is refused, and so is a name that comes twice.

| Field | Meaning |
|---|---|
| `month` | The month, as `2026-12`. It is a calendar month in UTC. The years 2020 to 2200 are allowed. Without it, the answer is for the month that is running now. |

**What counts.** An email counts in the month when **SES took it** (`sentAt`). An email that is still queued, and an email that failed and never left, do not count. A contact that got mail in both streams counts once in `total`, and once in each stream.

**Answer: `200 OK`.**

```json
{
  "month": "2026-12",
  "since": "2026-12-01T00:00:00.000Z",
  "until": "2027-01-01T00:00:00.000Z",
  "activeContacts": { "total": 3, "byStream": { "transactional": 2, "marketing": 2 } },
  "emails": { "total": 5, "byStream": { "transactional": 3, "marketing": 2 } },
  "limit": 1000,
  "remaining": 997,
  "overLimit": false
}
```

- `since` is in the month and `until` is not.
- `limit` is the limit of active contacts that is set for the service, or `null` when none is set. Plans are not built yet, so the limit is one setting for all accounts (`ACTIVE_CONTACTS_LIMIT`). When billing comes, it will be the limit of the plan.
- `remaining` is `limit` minus the active contacts, or `null` with no limit. It can be below 0.
- `overLimit` is `true` when the active contacts are above the limit.
- **A limit never holds, delays or blocks an email.** It is a number to show. A transactional email is never held by it (D-104).
- Reading usage is not written to the activity log.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `key_paused` | The key is paused. |
| 403 | `missing_scope` | The key has no `usage:read` scope. |
| 400 | `invalid_request` | A query field that we do not know, or one that comes twice. |
| 400 | `invalid_month` | The month is not like `2026-12`, is not a real month, or is outside 2020 to 2200. The `field` is `month`. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `GET`. |
| 500 | `server_misconfigured` | The setting `ACTIVE_CONTACTS_LIMIT` is not a whole number. The message names the setting and shows no value. |
| 500 | `internal_error` | Our fault. |

## Sign-in (`/auth`) and `GET /v1/me`

For the dashboard (D-139). A person signs in with an email address and a password. Agents never do: they use an API key. A key never opens a person route. A cookie may open a route of a key, with the scopes of the role of the person: to read (D-141) and to change things (D-146).

**Four routes are always open.** Two more groups open only when the setup can send email (D-152, see below). Every other path under `/auth` answers `404 not_found`.

| Route | What it does |
|---|---|
| `POST /auth/sign-up/email` | Body: `name`, `email`, `password` (12 to 128 characters). Makes the person and a workspace of which they are the owner, and signs them in. With the setting `AUTH_SIGN_UP=invite_only` (D-154) it works only for an address that has an open invite: any other address gets `403 sign_up_closed` and nothing is made. |
| `POST /auth/sign-in/email` | Body: `email`, `password`. Sets the sign-in cookie. |
| `POST /auth/sign-out` | Ends the sign-in. |
| `GET /auth/get-session` | Says if the cookie is still good. |

**Reset of a password by email (D-152).** Open only when system mail is set up. Without it, these routes answer `404 not_found` like any other.

| Route | What it does |
|---|---|
| `POST /auth/request-password-reset` | Body: `email`, `redirectTo` (a page of the dashboard, on a trusted web address). Sends an email with a link, if the address is a person of ours. **The answer is `200` with `{ "status": true }` for any address**, so nobody can learn who has an account. 5 asks an hour from one network address, then `429 too_many_requests`. |
| `GET /auth/reset-password/{token}?callbackURL=...` | The link in the email. It sends the person on (`302`) to `callbackURL` with `?token=...`, or with `?error=INVALID_TOKEN` when the link is old or wrong. |
| `POST /auth/reset-password` | Body: `newPassword` (12 to 128 characters), `token`. Sets the password and ends every sign-in of that person. A link works once and for one hour. |

**Check of an email address (D-152).** Open only when system mail is set up and the setting `AUTH_REQUIRE_EMAIL_CHECK` is `true`. Then a sign-up does not sign the person in: it sends an email with a link. Sign-in answers `401 invalid_credentials` with the message "Confirm your email address first" until the link is opened, and sends the link again.

| Route | What it does |
|---|---|
| `GET /auth/verify-email?token=...&callbackURL=...` | The link in the email. It confirms the address, signs the person in and sends them (`302`) to `callbackURL`. It works for one hour. |
| `POST /auth/send-verification-email` | Body: `email`, `callbackURL`. Sends the link again. 5 asks an hour from one network address. |

- **The cookie** is `HttpOnly`, `Secure` and `SameSite=Lax`. A sign-in lasts 7 days and renews once a day.
- **Errors use our shape:** `401 invalid_credentials` (a wrong password and an unknown address look the same), `403 invalid_origin`, `403 sign_up_closed` (D-154, sign-up only, when the setting is `invite_only` and the address has no open invite: the same answer for an address with no invite, a used one, an ended one and one that ran out), `429 too_many_requests` (5 sign-in tries a minute and 10 sign-ups an hour from one network address), `400 invalid_request`, `404 not_found`, `405 method_not_allowed` (with `Allow`), `413 request_too_large` (the body is 4096 bytes at most and needs `Content-Length`), `500 server_misconfigured` and `500 internal_error`.
- **A call that changes something needs a trusted `Origin` header.** The trusted web addresses are the setting `AUTH_TRUSTED_ORIGINS` and the address of the API. Without one, the answer is `403 invalid_origin`. A call that only reads has no such rule.
- **The role of a person** is read from our database on every call, never from the cookie.

## `GET /v1/me`

Says who is signed in (D-139). It is for a person with a sign-in cookie. There is no scope. Every role may call it. It only reads, and it is not written to the activity log. The query has no fields.

**Answer: `200 OK`.**

```json
{
  "userId": "usr_...",
  "accountId": "acc_...",
  "role": "owner",
  "name": "Asha Example",
  "email": "asha@example.org",
  "accounts": [{ "id": "acc_...", "name": "Asha's workspace", "role": "owner" }]
}
```

`accounts` lists every account that the person belongs to (D-153), the oldest place first. `accountId` and `role` are for the account that the call uses: see "Picking an account" below.

**Errors:** `401 not_signed_in` (no cookie, a bad cookie, or a key), `404 not_found` (the `X-Account-Id` header names an account that is not the person's), `400 invalid_request`, `405 method_not_allowed` (the `Allow` header says `GET`), `500 server_misconfigured` (a sign-in setting is bad), `500 internal_error`.

## Picking an account (`X-Account-Id`)

A person can belong to more than one account, for example their own workspace and the team that invited them (D-153). A call with a sign-in cookie uses **the oldest place of the person** unless it sends the header `X-Account-Id: acc_...`. The header works on every route that a cookie opens, including the reads (D-141) and the changes (D-146).

- The role is the role of the person **in the account that they picked**, read from our database on every call. A person who is an owner of their own workspace and a marketer in a team is a marketer when they pick the team.
- **An account that is not the person's, an ID that does not exist, and a text that is not an ID all get the same answer:** `404 not_found`, with the `field` `X-Account-Id`. A person cannot find out which accounts exist. A person who was removed from an account gets this answer at once.
- The check of the sign-in and of the `Origin` header comes first, so a call without a sign-in learns nothing about the header.
- A key ignores the header. A key belongs to one account.

## Reads with a sign-in cookie (D-141)

A signed-in person may call 40 of the GET routes without a key. They send the sign-in cookie and no `Authorization` header. The route then works as it does for a key, with the read scopes of the role of the person:

| Role | Read scopes |
|---|---|
| owner, admin, developer | every scope that ends in `:read` |
| marketer | the same, without `keys:read` |

- The account is the account of the person. A person never reads another account, and another account's thing gives `404`, as for a key.
- A key in the `Authorization` header always wins. A wrong key gives `401 invalid_key`, and the cookie is not used.
- For a call that changes something, see "Changes with a sign-in cookie" below (D-146).
- `GET /v1/account/limits` is for a key only. It says what the key may do.
- A call with no key and no valid cookie gets `401 invalid_key` when there is no cookie at all, and `401 not_signed_in` when the cookie is not a sign-in.
- A read is not written to the activity log.
- In the contract bundle, such a route has `security: [{ apiKey: [] }, { session: [] }]` and `x-altsend-person-read: true`.

## Changes with a sign-in cookie (D-146)

A signed-in person may also call the routes that change something, without a key: every `POST`, `PATCH` and `DELETE` route that is not made only for a person. They send the sign-in cookie, a trusted `Origin` header and no `Authorization` header. The route then works as it does for a key, with the scopes of the role of the person.

| Role | Scopes to change things |
|---|---|
| owner, admin | all of them: `emails:send`, `contacts:write`, `contacts:subscribe`, `contacts:delete`, `domains:write`, `keys:write`, `broadcasts:write`, `broadcasts:send`, `lists:write`, `templates:write`, `segments:write` |
| developer | `emails:send`, `contacts:write`, `domains:write`, `keys:write`, `lists:write`, `templates:write`, `segments:write` |
| marketer | `contacts:write`, `contacts:subscribe`, `contacts:delete`, `broadcasts:write`, `broadcasts:send`, `lists:write`, `templates:write`, `segments:write` |

The person also has every read scope of the role (D-141). A role that lacks a scope gets `403 missing_scope`, as a key does.

- **`Origin` is needed.** A call that changes something with no `Origin`, or with one that we do not trust, gets `403 invalid_origin`, and nothing changes. A call with a bad cookie gets `401 not_signed_in`. A call with no cookie and no key gets `401 invalid_key`.
- **A key in the `Authorization` header always wins.** The cookie is then not looked at, and the scopes of the key apply.
- **The account is the account of the person.** Another account's thing gives `404`.
- **The role is read from our database on every call,** so a change of role works at once.
- **The log names the person.** The entry has `actorType: "person"` and the user ID as `actorId`. A request for approval made by a person names the person too.
- **The approval gate is the same.** A broadcast send, a big import, a delete and a merge still wait for a decision. A person decides on the routes that are made for a person (`approve`, `reject`, `lift`). A scope never skips the gate.
- **A person has no daily write limit and no approval mode.** Those are controls of a key.
- **A key that a person makes** can have only the scopes that the role has, and never `keys:write`. It is shown once, as for a key.
- **A person can take back their own approval request** with the cookie (`POST /v1/approvals/{id}/withdraw`, D-155). Only the request that this person asked for: a request of a key or of another person gets `404 approval_not_found`. Any other decision is for an owner or an admin on `approve` and `reject`.
- In the contract bundle, such a route has `security: [{ apiKey: [] }, { session: [] }]` and `x-altsend-person-write: true`.

## `GET /v1/account`

Says who the account of your key is (D-128). Scope: `account:read`. A key without it gets `403 missing_scope`, before the query is read. The account always comes from the key, so there is no ID to send and no other account to see. The query has no fields. A name we do not know is refused.

**Answer: `200 OK`.**

```json
{ "id": "acc_...", "name": "Example Studio", "createdAt": "2026-12-01T08:00:00.000Z" }
```

It only reads, and it is not written to the activity log.

**Errors:** `401 invalid_key`, `403 key_paused`, `403 missing_scope`, `400 invalid_request`, `405 method_not_allowed` (the `Allow` header says `GET`), `500 internal_error`.

## `GET /v1/account/limits`

Shows the limits that apply to you and to the key that makes the call (D-128). Scope: `account:read`. The query has no fields.

**Answer: `200 OK`.**

```json
{
  "activeContacts": { "limit": 1000 },
  "key": {
    "approvalMode": "pending_approval",
    "dailyWriteLimit": 50,
    "usedToday": 3,
    "remainingToday": 47,
    "expiresAt": "2027-01-01T00:00:00.000Z"
  }
}
```

- `activeContacts.limit` is the limit of active contacts that is set for the service, or `null`. It is the same number that `GET /v1/usage` shows. Plans are not built yet, so it is one setting for all accounts (`ACTIVE_CONTACTS_LIMIT`). **A limit never holds, delays or blocks an email.**
- `key.approvalMode` is what the key does when an action needs a person (D-100). `key.dailyWriteLimit` is the most changes the key may make in one UTC day, or `null`.
- `key.usedToday` counts the changes that this key made today (UTC), the same way the limit check counts them. Sending mail and the two ways to make a key safer (revoke and pause) do not count. `key.remainingToday` is the limit minus `usedToday`, never below 0, or `null` for a key with no limit.
- `key.expiresAt` is the time the key stops working, or `null` (D-118).

**Errors:** the same as `GET /v1/account`, and `500 server_misconfigured` when the setting `ACTIVE_CONTACTS_LIMIT` is not a whole number. The message names the setting and shows no value.

## `GET /v1/account/sending`

Shows whether the account is set up to send (D-128). Scope: `account:read`. The query has no fields.

**Answer: `200 OK`.**

```json
{
  "domains": { "verified": 1, "pending": 0, "failed": 0 },
  "streams": [
    { "stream": "transactional", "status": "running", "pause": null },
    {
      "stream": "marketing",
      "status": "paused",
      "pause": { "id": "pau_...", "reason": "bounce_rate", "pausedAt": "2026-12-20T10:00:00.000Z" }
    }
  ]
}
```

- `domains` counts the sending domains of the account by where they stand. A domain that was removed is not counted.
- `streams` are the same two entries as `GET /v1/streams`, always in the order transactional, then marketing. A pause of marketing never touches transactional mail.
- **It decides nothing.** It is a view. The checks that really stop an email (a suppressed address, an unverified domain, a paused stream) live in the send code, and this route changes none of them.

**Errors:** the same as `GET /v1/account`.

## `GET /v1/suppressions`

Lists the addresses that we will not send to for your account, newest first, one page at a time. Scope: `contacts:read` (D-063). It is the same kind of data as the contact list, so it uses the same scope. A key without it gets `403 missing_scope`.

An address lands here when a person unsubscribes, an email to it bounces, it complains, or a person blocks it by hand. Nothing adds it back (CLAUDE.md, rule 4).

**Query.** All fields are optional. A name we do not know is refused, and so is a name that comes twice.

| Field | Meaning |
|---|---|
| `limit` | How many entries in a page: a whole number from 1 to 100. The default is 20. |
| `cursor` | The `nextCursor` of the page before. Send it as it is. Leave it out for the first page. |
| `reason` | Only entries with this reason: `unsubscribe`, `bounce`, `complaint`, `manual` or `soft_bounce` (D-135). |
| `scope` | Only entries with this scope: `all` or `marketing`. |
| `since` | Only entries made at or after this time. |
| `until` | Only entries made before this time. |

A time is in UTC, to the second, with up to three digits after it: `2026-12-22T09:00:00Z` or `2026-12-22T09:00:00.123Z`. No other zone and no other shape. A day that does not exist, such as 30 February, is refused. The time is when the entry was made (`createdAt`). `since` is in the window and `until` is not. If `since` is after `until`, the page is empty. The time filters work with `reason`, `scope` and `cursor` (D-081).

**Answer: `200 OK`.**

```json
{
  "data": [
    {
      "id": "sup_...",
      "email": "person@example.org",
      "reason": "unsubscribe",
      "scope": "marketing",
      "createdAt": "2026-12-22T09:00:00.000Z"
    }
  ],
  "nextCursor": null
}
```

- `scope` says what the entry blocks. `marketing`: only marketing mail. An unsubscribe is `marketing`, and so is a `soft_bounce` (D-135). `all`: all mail. A bounce, a complaint and a manual block are `all` (D-016).
- `email` is in lower case.
- `nextCursor` is `null` on the last page.
- Reading is not written to the activity log.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `contacts:read` scope. |
| 400 | `invalid_request` | A query name that we do not know, a name that comes twice, a `limit` that is not digits, a `reason` or `scope` that we do not know, or a `cursor` that is too long. The `field` names it. |
| 400 | `invalid_limit` | The `limit` is below 1 or above 100. The `field` is `limit`. |
| 400 | `invalid_cursor` | The `cursor` is not one that we gave you. The `field` is `cursor`. |
| 405 | `method_not_allowed` | Another method (not `GET` or `POST`). The `Allow` header says `GET, POST`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/suppressions/{id}`

Reads one suppressed address of your account by its ID. Scope: `contacts:read` (D-071), the same as the list. There is no read by address, because an address in a URL would reach the logs of every proxy on the way.

**Answer: `200 OK`.** The same fields as one entry of `GET /v1/suppressions`, not wrapped in `data`.

```json
{
  "id": "sup_...",
  "email": "blocked@example.org",
  "reason": "unsubscribe",
  "scope": "marketing",
  "createdAt": "2026-12-22T09:00:00.000Z"
}
```

- `reason` is `unsubscribe`, `bounce`, `complaint`, `manual` or `soft_bounce`. A `soft_bounce` is made by the soft-bounce rule (D-135), when it is on: too many soft bounces in a row.
- `scope` is `marketing` for an unsubscribe and for a `soft_bounce`, and `all` for the rest.
- Reading is not written to the activity log.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `contacts:read` scope. This is checked before the ID. |
| 404 | `suppression_not_found` | No suppression with this ID in your account. A suppression of another account, and an ID that cannot be one of ours, get the same answer. The `field` is `id`. This is a new code. |
| 404 | `not_found` | Another method. Nothing else is on this path yet. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `POST /v1/suppressions`

Blocks all mail to one address, by hand (D-108). Scope: `contacts:write`. It only adds a block. **No route removes a block**: nothing re-adds a suppressed address.

**Request**

```json
{ "email": "blocked@example.org" }
```

**Answer:** `201 Created` when the block is new, `200 OK` when the address was already blocked. The body is the suppression, the same shape as `GET /v1/suppressions/{id}`.

```json
{
  "id": "sup_...",
  "email": "blocked@example.org",
  "reason": "manual",
  "scope": "all",
  "createdAt": "2026-12-29T09:00:00.000Z"
}
```

- The reason is `manual` and the scope is `all`. Transactional and marketing mail both stop (D-016).
- The address is saved in lower case, trimmed.
- It is safe to repeat, so it does not read an `Idempotency-Key`. The second call gives the same suppression.
- **An address that is already blocked is not changed, with one exception.** An earlier unsubscribe blocked marketing only. It widens to all mail, and the reason becomes `manual`. A bounce or a complaint stays as it is.
- It does not change the contact. A blocked address that is also a contact stays in your contacts. Mail to it is refused.
- The activity log gets `address.suppressed`, with the key as the actor and the suppression ID as the target. It never holds the address.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `contacts:write` scope. |
| 400 | `invalid_request` | The body is not JSON, is not an object, has no `email`, has an `email` that is not text, or has a field that we do not know. The `field` names it. |
| 400 | `invalid_email` | The address is not valid. The `field` is `email`. |
| 413 | `request_too_large` | The body is too big. |
| 429 | `key_limit_reached` | The key reached its limit of changes for today (D-100). |
| 405 | `method_not_allowed` | Another method on this path. The `Allow` header says `GET, POST`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `POST /v1/suppressions/import`

Blocks many addresses in one call, by hand (D-111). Scope: `contacts:write`. It is the same as `POST /v1/suppressions`, for 1 to 500 addresses. It only adds blocks. **No route removes a block.** Use it for a list of people who asked, in a reply or a support ticket, to get no mail.

**Request**

```json
{ "emails": ["one@example.org", "two@example.org"] }
```

**Answer:** `200 OK`

```json
{ "total": 2, "created": 1, "alreadyBlocked": 1 }
```

- `total` is how many different addresses the call had. Different spellings of one address count once. `created` is how many are blocked for the first time. `alreadyBlocked` is how many were blocked before.
- Each address is blocked as with `POST /v1/suppressions`: the reason is `manual`, and all mail stops. An earlier unsubscribe widens to all mail. A bounce or a complaint stays as it is.
- **All addresses are checked first.** One that is not valid refuses the whole call, says its position, and blocks nothing.
- It is not one big database step. If it stops half way, send the same call again. The addresses that were done count as `alreadyBlocked`. It is safe to repeat, so it does not read an `Idempotency-Key`.
- The activity log gets `address.suppressed` for each new block, with the key as the actor and the suppression ID as the target. It never holds an address.
- It does not change any contact.
- The daily limit of a key (D-100) is checked once, when the call starts. A call can go over the limit by the size of the call.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `contacts:write` scope. |
| 400 | `invalid_request` | The body is not JSON, is not an object, has no `emails`, has an `emails` that is not a list of text, or has a field that we do not know. |
| 400 | `invalid_import` | The list is empty or has more than 500 addresses. The `field` is `emails`. |
| 400 | `invalid_email` | An address is not valid. The `field` is `emails.N`, with the position N (the first is 0). |
| 413 | `request_too_large` | The body is too big. |
| 429 | `key_limit_reached` | The key reached its limit of changes for today (D-100). |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/streams`

Says whether each of your two streams, transactional and marketing, is running or paused, and why. Scope: `emails:read` (D-064). A key without it gets `403 missing_scope`. It takes no query.

A stream pauses by itself when its bounce rate or complaint rate is too high, or when SES blocks the account. Each stream pauses on its own: a marketing pause never stops transactional mail. A person lifts a pause. Use this route to answer "why did my marketing email not go out?".

**Answer: `200 OK`.** Both streams are always there, transactional first.

```json
{
  "data": [
    { "stream": "transactional", "status": "running", "pause": null },
    {
      "stream": "marketing",
      "status": "paused",
      "pause": {
        "id": "pau_...",
        "reason": "bounce_rate",
        "pausedAt": "2026-12-22T09:00:00.000Z"
      }
    }
  ]
}
```

- `status` is `running` or `paused`. `pause` is `null` when the stream is running.
- `reason` is `bounce_rate`, `complaint_rate` or `ses_block`.
- A pause that a person lifted does not show here.
- Reading is not written to the activity log.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `emails:read` scope. |
| 400 | `invalid_request` | Any query name. The route takes none. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `GET`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/streams/pauses`

Lists the pauses of your streams, newest first, one page at a time. Scope: `emails:read` (D-069). `GET /v1/streams` says where each stream stands now. This list is the history behind it: when each stream was paused, why, and when a person lifted the pause. A key without the scope gets `403 missing_scope`.

**Query.** All fields are optional. A name we do not know is refused, and so is a name that comes twice.

| Field | Meaning |
|---|---|
| `limit` | How many pauses in a page: a whole number from 1 to 100. The default is 20. |
| `cursor` | The `nextCursor` of the page before. Send it as it is. Leave it out for the first page. |
| `stream` | Only pauses of this stream: `transactional` or `marketing`. |
| `reason` | Only pauses with this reason: `bounce_rate`, `complaint_rate` or `ses_block` (D-093). Any other value is refused. |
| `status` | `active` for pauses that are on, `lifted` for pauses that a person lifted. Leave it out for both. |
| `since` | Only pauses that began at or after this time. |
| `until` | Only pauses that began before this time. |
| `liftedSince` | Only pauses that a person lifted at or after this time (D-097). A pause that is still on is never in the list when this is set. |
| `liftedUntil` | Only pauses that a person lifted before this time (D-097). The same rule. |

A time is in UTC, to the second, with up to three digits after it: `2026-12-22T09:00:00Z` or `2026-12-22T09:00:00.123Z`. No other zone and no other shape. A day that does not exist, such as 30 February, is refused. The time of `since` and `until` is when the pause began (`pausedAt`). The time of `liftedSince` and `liftedUntil` is when a person lifted it (`liftedAt`), in the same shape. In each window the first time is in and the last is not. A pause that is still on has no lift time, so it is left out when `liftedSince` or `liftedUntil` is sent. With `status=active` the answer is then always empty. If `since` is after `until`, the page is empty. The time filters work with `stream`, `status` and `cursor` (D-084).

**Answer: `200 OK`.**

```json
{
  "data": [
    {
      "id": "pau_...",
      "stream": "marketing",
      "reason": "complaint_rate",
      "pausedAt": "2026-12-22T09:00:00.000Z",
      "liftedAt": null
    }
  ],
  "nextCursor": null
}
```

- `reason` is `bounce_rate`, `complaint_rate` or `ses_block`.
- `liftedAt` is `null` while the pause is on. A stream has at most one active pause.
- `nextCursor` is `null` on the last page.
- Reading is not written to the activity log.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `emails:read` scope. |
| 400 | `invalid_request` | A query name that we do not know, a name that comes twice, a `limit` that is not digits, a `stream` or `status` that we do not know, or a `cursor` that is too long. The `field` names it. |
| 400 | `invalid_limit` | The `limit` is below 1 or above 100. The `field` is `limit`. |
| 400 | `invalid_cursor` | The `cursor` is not one that we gave you. The `field` is `cursor`. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `GET`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/streams/pauses/{id}`

Reads one stream pause of your account by its ID. Scope: `emails:read` (D-075), the same as the list.

**Answer: `200 OK`.** The same fields as one entry of `GET /v1/streams/pauses`, not wrapped in `data`.

```json
{
  "id": "pau_...",
  "stream": "marketing",
  "reason": "bounce_rate",
  "pausedAt": "2026-12-22T09:00:00.000Z",
  "liftedAt": null
}
```

- `liftedAt` is `null` while the pause is on. A pause that a person lifted can still be read: it stays as history.
- Reading is not written to the activity log.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `emails:read` scope. This is checked before the ID. |
| 404 | `pause_not_found` | No pause with this ID in your account. A pause of another account, and an ID that cannot be one of ours, get the same answer. The `field` is `id`. |
| 404 | `not_found` | Another method. Nothing else is on this path. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/senders`

Lists the sender identities of your account, newest first, one page at a time. Scope: `domains:read` (D-065). A sender is part of the sending setup of a domain, so it uses the domain scope. A key without it gets `403 missing_scope`.

A sender identity is who an email can come from: a from address on one of your domains, and the name that people see in their inbox (D-018, D-020).

**Query.** All fields are optional. A name we do not know is refused, and so is a name that comes twice.

| Field | Meaning |
|---|---|
| `limit` | How many senders in a page: a whole number from 1 to 100. The default is 20. |
| `cursor` | The `nextCursor` of the page before. Send it as it is. Leave it out for the first page. |
| `domainId` | Only senders on this domain (an ID that starts with `dom_`). |
| `since` | Only senders made at or after this time. |
| `until` | Only senders made before this time. |

A time is in UTC, to the second, with up to three digits after it: `2026-12-22T09:00:00Z` or `2026-12-22T09:00:00.123Z`. No other zone and no other shape. A day that does not exist, such as 30 February, is refused. The time is when the sender was made (`createdAt`). `since` is in the window and `until` is not. If `since` is after `until`, the page is empty. The time filters work with `domainId` and with `cursor` (D-083).

**Answer: `200 OK`.**

```json
{
  "data": [
    {
      "id": "snd_...",
      "domainId": "dom_...",
      "fromEmail": "hello@mail.example.com",
      "fromName": "Example Team",
      "createdAt": "2026-12-22T09:00:00.000Z"
    }
  ],
  "nextCursor": null
}
```

- `fromEmail` is in lower case.
- A `domainId` of another account, or one that does not exist, gives an empty page. It is the same answer for both.
- `nextCursor` is `null` on the last page.
- Reading is not written to the activity log.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `domains:read` scope. |
| 400 | `invalid_request` | A query name that we do not know, a name that comes twice, a `limit` that is not digits, a `domainId` that is not a domain ID, or a `cursor` that is too long. The `field` names it. |
| 400 | `invalid_limit` | The `limit` is below 1 or above 100. The `field` is `limit`. |
| 400 | `invalid_cursor` | The `cursor` is not one that we gave you. The `field` is `cursor`. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `GET, POST` (D-113). |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/senders/{id}`

Reads one sender identity of your account by its ID. Scope: `domains:read` (D-070), the same as the list. There is no read by address, because an address in a URL would reach the logs of every proxy on the way.

**Answer: `200 OK`.** The same fields as one entry of `GET /v1/senders`, not wrapped in `data`.

```json
{
  "id": "snd_...",
  "domainId": "dom_...",
  "fromEmail": "hello@mail.example.com",
  "fromName": "Example Team",
  "createdAt": "2026-12-22T09:00:00.000Z"
}
```

- `fromEmail` is in lower case.
- Reading is not written to the activity log.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `domains:read` scope. This is checked before the ID. |
| 404 | `sender_not_found` | No sender with this ID in your account. A sender of another account, and an ID that cannot be one of ours, get the same answer. The `field` is `id`. |
| 404 | `not_found` | `POST` or `PUT` on this path. `PATCH` and `DELETE` are routes since D-113. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `POST /v1/senders`

Makes a sender identity (D-113). Scope: `domains:write`. A sender is a from address on one of your domains and the name that people see in their inbox.

**Request**

```json
{ "domainId": "dom_...", "fromEmail": "hello@mail.example.com", "fromName": "Example Team" }
```

**Answer:** `201 Created` when the sender is new, `200 OK` when the same sender was there already. The body is the sender, the same as `GET /v1/senders/{id}`, with `created`.

```json
{
  "id": "snd_...",
  "domainId": "dom_...",
  "fromEmail": "hello@mail.example.com",
  "fromName": "Example Team",
  "createdAt": "2026-12-29T09:00:00.000Z",
  "created": true
}
```

- The address is saved in lower case. The name is trimmed. The name is 1 to 100 characters, with no line break, no control character, no character that changes the text direction, and no `@`, `<` or `>`.
- **The address must be on the domain you name.** The domain must be one of yours. A free mailbox domain, such as gmail.com, is refused. The domain does not have to be verified yet, so you can set up while DNS waits. Sending still needs a verified domain.
- It is safe to repeat, so it does not read an `Idempotency-Key`. The same address and the same name give the same sender. The same address with another name is `409 sender_exists`: use `PATCH` to change the name.
- The activity log gets `sender.created`, with the key as the actor and the sender ID as the target. It never holds an address or a name.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `domains:write` scope. |
| 400 | `invalid_request` | The body is not JSON, is not an object, has a field of the wrong type, is missing a field, or has a field that we do not know. |
| 400 | `invalid_email` | The address is not valid. The `field` is `fromEmail`. |
| 400 | `invalid_from_name` | The name breaks the rules above. The `field` is `fromName`. |
| 404 | `sender_domain_not_found` | The domain is not one of yours, or does not exist, or the ID is not a domain ID. The cases look the same. The `field` is `domainId`. |
| 403 | `sender_domain_not_allowed` | The domain is a free mailbox. |
| 422 | `sender_not_on_domain` | The address is not on the domain. |
| 409 | `sender_exists` | The address is a sender already, with another name. |
| 413 | `request_too_large` | The body is too big. |
| 429 | `key_limit_reached` | The key reached its limit of changes for today (D-100). |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `PATCH /v1/senders/{id}`

Changes the name of a sender (D-113). Scope: `domains:write`. The address does not change: make a new sender for another address.

**Request:** `{ "fromName": "New Name" }`, with the same rules for the name as `POST /v1/senders`.

**Answer: `200 OK`.** The sender, with `changed`. `changed` is `false` when the sender had this name already. Nothing was written then.

- **A rename is refused while a person has not decided on a send of this sender.** If a draft of this sender has a request to send that is waiting, or approved and not used yet, the answer is `409 sender_in_use`. A person who said yes to a draft must not find another name on the email. Wait until the request is used or rejected, then rename.
- The activity log gets `sender.renamed`. It never holds a name.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `domains:write` scope. |
| 404 | `sender_not_found` | No sender with this ID in your account. A sender of another account, and an ID that cannot be one of ours, get the same answer. The `field` is `id`. |
| 400 | `invalid_request` | The body is not JSON, is not an object, has no `fromName`, has a `fromName` that is not text, or has a field that we do not know. |
| 400 | `invalid_from_name` | The name breaks the rules. The `field` is `fromName`. |
| 409 | `sender_in_use` | A request to send a draft of this sender is open. |
| 413 | `request_too_large` | The body is too big. |
| 429 | `key_limit_reached` | The key reached its limit of changes for today (D-100). |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `DELETE /v1/senders/{id}`

Removes a sender (D-113). Scope: `domains:write`. **Removing data needs a person to approve it** (D-098). This route cannot approve anything.

- The first call saves a request for a person and removes nothing. The answer is `202 Accepted` with the approval ID: `{ "id": "snd_...", "approval": { "id": "apr_...", "status": "pending" } }`. Follow it with `GET /v1/approvals/{id}`.
- After an owner or an admin approved it, **send the same call again**. The sender is removed once, and the answer is `200 OK`: `{ "id": "snd_...", "deleted": true }`.
- **A sender that a broadcast points at is kept**, whatever the state of the broadcast. The answer is `409 sender_in_use`, and no person is asked. The broadcast is the record of who it came from.
- Emails that were sent keep the address they were sent from.
- The request says which sender and on which domain. It never holds an address.
- The activity log gets `sender.deleted`.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `domains:write` scope. |
| 404 | `sender_not_found` | No sender with this ID in your account. A sender of another account, and an ID that cannot be one of ours, get the same answer. |
| 409 | `sender_in_use` | A broadcast uses this sender. |
| 409 | `approval_required` | The key is in the mode `blocked`: it cannot ask a person. |
| 429 | `key_limit_reached` | The key reached its limit of changes for today (D-100). |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/keys`

Lists the API keys of your account, newest first, one page at a time. Scope: `keys:read` (D-067). It shows enough to tell keys apart and to know what each may do. It never shows a secret or a hash. A key without the scope gets `403 missing_scope`.

**Query.** All fields are optional. A name we do not know is refused, and so is a name that comes twice.

| Field | Meaning |
|---|---|
| `limit` | How many keys in a page: a whole number from 1 to 100. The default is 20. |
| `cursor` | The `nextCursor` of the page before. Send it as it is. Leave it out for the first page. |
| `status` | `active` for keys that work, `revoked` for keys that were revoked. Leave it out for both. |
| `since` | Only keys made at or after this time. |
| `until` | Only keys made before this time. |

A time is in UTC, to the second, with up to three digits after it: `2026-12-22T09:00:00Z` or `2026-12-22T09:00:00.123Z`. No other zone and no other shape. A day that does not exist, such as 30 February, is refused. The time is when the key was made (`createdAt`), not when it was revoked. `since` is in the window and `until` is not. If `since` is after `until`, the page is empty. The time filters work with `status` and with `cursor` (D-082).

**Answer: `200 OK`.**

```json
{
  "data": [
    {
      "id": "key_...",
      "name": "Send only",
      "last4": "z9Y8",
      "scopes": ["emails:send", "emails:read"],
      "createdAt": "2026-12-22T09:00:00.000Z",
      "revokedAt": null,
      "pausedAt": null,
      "approvalMode": "pending_approval",
      "dailyWriteLimit": null,
      "expiresAt": null
    }
  ],
  "nextCursor": null
}
```

- `last4` is the last 4 characters of the secret. The secret is shown once, when the key is made, and cannot be read back.
- `revokedAt` is `null` while the key works.
- `pausedAt` is `null` unless the key is paused (the kill switch, see `POST /v1/keys/{id}/pause`). A paused key is refused on every route.
- `approvalMode` is `pending_approval` or `blocked`. `dailyWriteLimit` is the most changes the key may make in one UTC day, or `null` for no limit (D-100).
- `expiresAt` is the time the key stops working, or `null` for a key that does not stop (D-118). After that time every call with the key gets `401 key_expired`. A key gets a time when it is made, when it is rotated with a time for the old key to stop (D-117), or from `PATCH /v1/keys/{id}`.
- A revoked key stays in the list, so the activity log still points at a key that can be found.
- `nextCursor` is `null` on the last page.
- Reading is not written to the activity log.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `keys:read` scope. |
| 400 | `invalid_request` | A query name that we do not know, a name that comes twice, a `limit` that is not digits, a `status` that we do not know, or a `cursor` that is too long. The `field` names it. |
| 400 | `invalid_limit` | The `limit` is below 1 or above 100. The `field` is `limit`. |
| 400 | `invalid_cursor` | The `cursor` is not one that we gave you. The `field` is `cursor`. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `GET, POST`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/approvals`

Lists the approval requests of your account, newest first, one page at a time. Scope: `approvals:read` (D-098). An approval request is how an agent or a key asks a person to approve an action: a broadcast send, the release of a held send, a contact import over 1,000, a delete or merge, or a change of a sending domain. The action does not run until a person approves. **No route makes, approves or rejects a request.** Only a person who is an owner or an admin decides, in the dashboard, and no key can, whatever its scopes.

**Query.** All fields are optional. A name we do not know is refused, and so is a name that comes twice.

| Field | Meaning |
|---|---|
| `limit` | How many requests in a page: a whole number from 1 to 100. The default is 20. |
| `cursor` | The `nextCursor` of the page before. Send it as it is. Leave it out for the first page. |
| `status` | `pending`, `approved`, `rejected`, `expired` or `withdrawn` (D-114). |
| `kind` | `broadcast_send`, `release_hold`, `contact_import`, `delete_data`, `merge_data` or `domain_change`. |
| `since` | Only requests made at or after this time. |
| `until` | Only requests made before this time. |

A time is in UTC, to the second, with up to three digits after it: `2026-12-22T09:00:00Z` or `2026-12-22T09:00:00.123Z`. No other zone and no other shape.

**Answer: `200 OK`.**

```json
{
  "data": [
    {
      "id": "apr_...",
      "kind": "broadcast_send",
      "status": "approved",
      "subjectType": "broadcast",
      "subjectId": "bct_...",
      "summary": "Send the spring sale email to 120 people.",
      "requestedByType": "agent",
      "requestedById": "key_...",
      "createdAt": "2026-12-22T09:00:00.000Z",
      "decidedAt": "2026-12-22T09:05:00.000Z",
      "decidedById": "usr_...",
      "decisionNote": "Fine.",
      "usedAt": null
    }
  ],
  "nextCursor": null
}
```

- `subjectType` and `subjectId` say what the request is about. The ID is an opaque ID. It is never an address or a body.
- `summary` is one plain sentence for the person who decides.
- `requestedByType` is `person`, `agent`, `key` or `system`. `requestedById` is `null` when there is no ID.
- `decidedAt`, `decidedById` and `decisionNote` are `null` while the request is `pending`. `decidedById` is the user ID of the person who decided.
- `usedAt` is the time the approved action ran. It is `null` until then. An approval runs one action, once.
- **`expired`** (D-114) means nobody decided in time, or a person approved and the action did not run in time. The time limit is a setting of ours. It may be off. An expired request cannot be decided or used, and the same action can be asked again. **`withdrawn`** means the key or the person that asked took the request back (see below). Neither one is a decision by a person, so `decidedAt` stays `null` for them.
- Asking twice for the same action gives the same request, so a retry does not fill the list.
- `nextCursor` is `null` on the last page.
- Reading is not written to the activity log.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `approvals:read` scope. |
| 400 | `invalid_request` | A query name that we do not know, a name that comes twice, a `limit` that is not digits, a `status`, `kind` or time that we do not know, or a `cursor` that is too long. The `field` names it. |
| 400 | `invalid_limit` | The `limit` is below 1 or above 100. The `field` is `limit`. |
| 400 | `invalid_cursor` | The `cursor` is not one that we gave you. The `field` is `cursor`. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `GET`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

**Codes that other routes give when an approval is missing.** `approval_required` (409): the action needs a person to approve it first. `approval_not_found` (404): no request with this ID in your account. `approval_already_decided` (409): a person decided the other way already. `invalid_approval` (400): a subject or summary that is not allowed.

## `GET /v1/approvals/{id}`

Reads one approval request of your account by its ID. Scope: `approvals:read` (D-098), the same as the list.

**Answer: `200 OK`.** The same fields as one entry of `GET /v1/approvals`, not wrapped in `data`.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `approvals:read` scope. This is checked before the ID. |
| 404 | `approval_not_found` | No request with this ID in your account. A request of another account, and an ID that cannot be one of ours, get the same answer. The `field` is `id`. |
| 404 | `not_found` | Another method, or a path such as `/v1/approvals/{id}/approve`. The only route that changes a request is the withdraw below. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `POST /v1/approvals/{id}/withdraw`

Lets the key that asked, or the signed-in person who asked, take their own request back (D-114, D-155). Scope: `approvals:read`, the scope that sees the request. Every role has it. There is no body. It only ever makes things safer: the action cannot run after it, and the same action can be asked again as a new request. **It cannot approve, reject or use anything.** Only a person approves.

**Answer: `200 OK`.** `{ "id": "apr_...", "status": "withdrawn", "changed": true }`. `changed` is `false` when the request was withdrawn already. Nothing was written then, so it is safe to call twice.

- It works on a request that is `pending`, or `approved` and not used yet. A request that a person already rejected, that was used, or that expired cannot be withdrawn: the answer is `409 approval_already_decided`.
- **Only who made the request may withdraw it.** A key withdraws only a request that it made. A signed-in person (cookie, with a trusted `Origin` header) withdraws only a request that they made. A request of another key, of another person, of a key when a person calls (and the other way round), of another account, an ID that does not exist and an ID that cannot be one of ours all get the same answer: `404 approval_not_found`. An owner or an admin who wants to end the request of someone else rejects it.
- A key that reached its daily limit (D-100) may still withdraw. The withdraw is in the activity log as `approval.withdrawn.<kind>`, with the key (or the person) as the actor and the request ID as the target. It never holds the summary.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `approvals:read` scope. This is checked before the ID. |
| 404 | `approval_not_found` | See above. The `field` is `id`. |
| 409 | `approval_already_decided` | The request was rejected, used or expired. The message says which. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `POST`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `POST /v1/approvals/{id}/approve` and `POST /v1/approvals/{id}/reject`

A person decides a request (D-140). These are the two routes where "agents prepare, people approve" happens. They are **for a person with a sign-in cookie** (D-139). **A key can never call them**: a key gets `401 not_signed_in`, whatever its scopes. There is no scope. Only an owner or an admin may decide. A developer or a marketer gets `403 missing_role`. Core checks the role, so the dashboard, the API and the MCP server cannot skip it.

A call that changes something must come from a trusted web address (the `Origin` header, see Sign-in). The body is a JSON object, and it is needed: send `{}` when there is no note.

```json
{ "note": "Checked the list." }
```

- `note` is optional: at most 300 characters, no new lines or tabs.
- **Answer: `200 OK`.** `{ "id": "apr_...", "status": "approved", "changed": true }`. The status is `approved` on the approve route and `rejected` on the reject route. `changed` is `false` when the request already had this same decision, for example when the same click is sent twice. Nothing is written then.
- **Approving does not run the action.** It only lets the action run once. The action asks to run, and it runs only if a person approved it, and only once.
- A request that was decided the other way, that expired or that was withdrawn cannot be decided: `409 approval_already_decided`. Ask for a new approval.
- **Another account's request, an ID that does not exist and an ID that cannot be one of ours all get the same answer:** `404 approval_not_found`. The `field` is `id`.
- The decision is in the activity log as `approval.approved.<kind>` or `approval.rejected.<kind>`, with the person as the actor and the request ID as the target. It never holds the summary or the note.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `not_signed_in` | No cookie, a bad cookie, or a key. |
| 403 | `invalid_origin` | The `Origin` header is missing or not trusted. |
| 403 | `missing_role` | The person is a developer or a marketer. |
| 404 | `approval_not_found` | See above. |
| 409 | `approval_already_decided` | The request was decided the other way, expired or was withdrawn. |
| 400 | `invalid_note` | The note is too long or has a control character. The `field` is `note`. |
| 400 | `invalid_request` | The body is missing, is not a JSON object, or has a field that we do not know. |
| 413 | `request_too_large` | The body is too big. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `POST`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault, or a sign-in setting is bad. |

## `POST /v1/streams/pauses/{id}/lift`

A person lifts one stream pause (D-140). The stream sends again at once. Mail that was held while the stream was paused goes out when its queue job retries. **For a person only**, in the same way as the routes above: a key gets `401 not_signed_in`, only an owner or an admin may call it, and a call needs a trusted `Origin`. There is no body.

**Answer: `200 OK`.** The pause, as in `GET /v1/streams/pauses/{id}`, with one more field: `changed`.

```json
{
  "id": "pau_...",
  "stream": "marketing",
  "reason": "bounce_rate",
  "pausedAt": "2026-12-01T08:00:00.000Z",
  "liftedAt": "2026-12-02T09:30:00.000Z",
  "changed": true
}
```

- `changed` is `false` when this pause was lifted before. `liftedAt` does not move, and nothing is written.
- A newer pause on the same stream is never lifted by a call that names an older one.
- **Another account's pause, an ID that does not exist and an ID that cannot be one of ours all get the same answer:** `404 pause_not_found`. A developer or a marketer gets `403 missing_role` before the ID is looked at, so they cannot find out which pauses exist.
- It is in the activity log as `stream.lifted.<stream>`, with the person as the actor and the pause ID as the target.
- Lifting a pause does not change the rules that made it. If the bounce rate is still over the limit, the auto-pause check can pause the stream again. It counts only mail sent after the lift.

**Errors:** `401 not_signed_in`, `403 invalid_origin`, `403 missing_role`, `404 pause_not_found`, `405 method_not_allowed` (the `Allow` header says `POST`), `500 internal_error`, `500 server_misconfigured`.

## `GET /v1/team/members`

Lists the people in your account (D-149), newest first, one page at a time. **For a person only**, in the same way as the routes above: a key gets `401 not_signed_in`, and only an owner or an admin may call it. It only reads, and it is not written to the activity log.

The query is the same as for the other lists: `limit` (1 to 100, 20 if left out) and `cursor` (the `nextCursor` of the page before). No other field is allowed.

**Answer: `200 OK`.**

```json
{
  "data": [
    {
      "id": "mem_...",
      "accountId": "acc_...",
      "userId": "usr_...",
      "name": "Ben Example",
      "email": "ben@example.org",
      "role": "developer",
      "joinedAt": "2026-12-01T08:00:00.000Z"
    }
  ],
  "nextCursor": null
}
```

- The `id` is the ID of the place of the person in this account (`mem_...`). Use it on the two routes below. The `userId` is the person.
- Only the people of your account are listed. The address is shown to an owner or an admin of the same account, and to nobody else.
- A second person joins an account by an invite: see `POST /v1/team/invites` below.

**Errors:** `401 not_signed_in`, `403 missing_role`, `400 invalid_limit`, `400 invalid_cursor`, `400 invalid_request` (a query field that we do not know), `405 method_not_allowed` (the `Allow` header says `GET`), `500 internal_error`, `500 server_misconfigured`.

## `POST /v1/team/members/{id}/role`

Changes the role of one person in your account (D-149). **For a person only**: a key gets `401 not_signed_in`. Only an owner or an admin may call it, and a call needs a trusted `Origin`.

```json
{ "role": "developer" }
```

The role is `owner`, `admin`, `developer` or `marketer`. No other field is allowed.

**Answer: `200 OK`.** `{ "id": "mem_...", "role": "developer", "changed": true }`. `changed` is `false` when the person had this role already. Nothing is written then, so it is safe to call twice.

- **An owner** may give any role to anyone, and may step down.
- **An admin** may change a developer, a marketer and another admin. An admin may not change an owner and may not make anybody an owner: `403 missing_role`.
- **The account always keeps one owner.** The last owner cannot be made anything else: `409 last_owner`. Make another person an owner first. Two calls at the same moment cannot take the last owner away.
- The change acts at once. The same person, with the same cookie, has the new role on the next call.
- **Another account's person, an ID that does not exist and an ID that cannot be one of ours all get the same answer:** `404 member_not_found`. A developer or a marketer gets `403 missing_role` before the ID is looked at, so they cannot find out who is in the team.
- It is in the activity log as `member.role_changed.<role>`, with the person as the actor and the `mem_...` ID as the target. It never holds a name or an address.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `not_signed_in` | No cookie, a bad cookie, or a key. |
| 403 | `invalid_origin` | The `Origin` header is missing or not trusted. |
| 403 | `missing_role` | The caller is a developer or a marketer, or an admin who tried to change an owner or to make an owner. |
| 404 | `member_not_found` | See above. The `field` is `id`. |
| 400 | `invalid_role` | The role is not one of the four. The `field` is `role`. |
| 409 | `last_owner` | The change would leave the account with no owner. |
| 400 | `invalid_request` | The body is missing, is not a JSON object, has no `role`, or has a field that we do not know. |
| 413 | `request_too_large` | The body is too big. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `POST`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault, or a sign-in setting is bad. |

## `DELETE /v1/team/members/{id}`

Takes one person out of your account (D-149). **For a person only**: a key gets `401 not_signed_in`. Only an owner or an admin may call it, and a call needs a trusted `Origin`. There is no body.

**Answer: `200 OK`.** `{ "id": "mem_...", "removed": true }`.

- The person and their sign-in stay. Only their place in this account goes. On their next call with the same cookie they cannot open this account any more.
- The same rules as for a role change hold: an admin may not remove an owner (`403 missing_role`), and the last owner cannot be removed (`409 last_owner`). A person may remove themselves, unless they are the last owner.
- The keys that the person made stay with the account. An owner or an admin can stop them on the key routes.
- It is the action of the person who calls it, so it does not wait for a second approval.
- Calling it twice: the second call gets `404 member_not_found`, because the person is gone. Nothing is written then.
- **Another account's person, an ID that does not exist and an ID that cannot be one of ours all get the same answer:** `404 member_not_found`. A developer or a marketer gets `403 missing_role` before the ID is looked at.
- It is in the activity log as `member.removed`, with the person as the actor and the `mem_...` ID as the target. It never holds a name or an address.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `not_signed_in` | No cookie, a bad cookie, or a key. |
| 403 | `invalid_origin` | The `Origin` header is missing or not trusted. |
| 403 | `missing_role` | The caller is a developer or a marketer, or an admin who tried to remove an owner. |
| 404 | `member_not_found` | See above. The `field` is `id`. |
| 409 | `last_owner` | The person is the last owner of the account. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `DELETE`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault, or a sign-in setting is bad. |

## `POST /v1/team/invites`

Invites a person to your account by email (D-153). **For a person only**: a key, an agent or an MCP tool gets `401 not_signed_in`. Only an owner or an admin may call it, and a call needs a trusted `Origin`. The route accepts an `Idempotency-Key`.

```json
{ "email": "ben@example.org", "role": "developer" }
```

The role is `admin`, `developer` or `marketer`. **An invite never makes an owner.** To make an owner, invite the person as an admin, then ask an owner to change the role. No other field is allowed.

**Answer: `201 Created`** (or `200 OK` for a repeat of the same `Idempotency-Key`):

```json
{
  "id": "inv_...",
  "email": "ben@example.org",
  "role": "developer",
  "status": "pending",
  "createdAt": "2027-01-02T10:00:00.000Z",
  "expiresAt": "2027-01-09T10:00:00.000Z",
  "acceptedAt": null,
  "created": true
}
```

- **What happens:** we save the invite and send one email from our own address (system mail, D-152) to the person. The email holds a link with a token. It works for 7 days. The words of the email are fixed: no name and no account name goes in them.
- **The token is never in an answer, a list, a log or the database.** It is only in the email. The database holds a hash of it.
- The address is saved in lower case. The person must sign in (or sign up) with the same address to accept.
- **One open invite for one address.** A new invite for the same address ends the old one and its link stops working. So "send again" is a new call.
- **A limit per day.** An account may make 20 invites in 24 hours (the setting `TEAM_INVITES_PER_DAY`). Ended invites count too. This keeps our address from being used to send many emails to strangers.
- `created` is `false` for a repeat of the same `Idempotency-Key` in the same account. The answer is the first invite, and no second email is sent.
- The email is system mail, so it does not wait for a marketing safeguard. An address that has a bounce or a complaint on our own list gets `422 recipient_suppressed`, and the invite is ended at once.
- It is in the activity log as `invite.created.<role>`, with the person as the actor and the `inv_...` ID as the target. It never holds an address or a token.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `not_signed_in` | No cookie, a bad cookie, or a key. |
| 403 | `invalid_origin` | The `Origin` header is missing or not trusted. |
| 403 | `missing_role` | The caller is a developer or a marketer. |
| 400 | `invalid_email` | The text is not an email address. The `field` is `email`. |
| 400 | `invalid_role` | The role is not `admin`, `developer` or `marketer`. The `field` is `role`. |
| 409 | `already_member` | This person is in your account already. The `field` is `email`. |
| 429 | `too_many_invites` | The account made too many invites in the last 24 hours. |
| 422 | `recipient_suppressed` | We cannot send email to this address. The `field` is `email`. |
| 500 | `server_misconfigured` | Invites are not set up on our side (no system mail or no link). The answer does not say which. |
| 400 | `invalid_request` | The body is missing, is not a JSON object, has a field that we do not know, or the `Idempotency-Key` is bad. |
| 413 | `request_too_large` | The body is too big. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `POST`. |
| 500 | `internal_error` | Our fault. |

## `GET /v1/team/invites`

Lists the invites of your account (D-153), newest first, one page at a time. **For a person only.** Only an owner or an admin may call it. It only reads, and it is not written to the activity log. The query is `limit` (1 to 100, 20 if left out) and `cursor`.

**Answer: `200 OK`.** `{ "data": [ ...invites as above, without "created"... ], "nextCursor": null }`.

- `status` is `pending`, `accepted`, `expired` or `revoked`. It is worked out when you ask.
- The list shows only the invites of your account. It never shows a token or a link.

**Errors:** `401 not_signed_in`, `403 missing_role`, `400 invalid_limit`, `400 invalid_cursor`, `400 invalid_request`, `405 method_not_allowed` (the `Allow` header says `GET`), `500 internal_error`.

## `DELETE /v1/team/invites/{id}`

Ends an invite, so its link stops working (D-153). **For a person only.** Only an owner or an admin may call it, and a call needs a trusted `Origin`. There is no body.

**Answer: `200 OK`.** `{ "id": "inv_...", "revoked": true, "changed": true }`. `changed` is `false` when the invite was ended before. Nothing is written then, so it is safe to call twice.

- An invite that was accepted cannot be ended: `409 invite_already_used`. The person is a member now. Take them out with `DELETE /v1/team/members/{id}`.
- **Another account's invite, an ID that does not exist and a text that is not an ID all get the same answer:** `404 invite_not_found`, with the `field` `id`. A developer or a marketer gets `403 missing_role` first.
- It is in the activity log as `invite.revoked`.

**Errors:** `401 not_signed_in`, `403 invalid_origin`, `403 missing_role`, `404 invite_not_found`, `409 invite_already_used`, `405 method_not_allowed` (the `Allow` header says `DELETE`), `500 internal_error`.

## `POST /v1/invites/accept`

Joins an account with the token from an invite email (D-153). **For a person only.** Any signed-in person may call it, in any role. A call needs a trusted `Origin`.

```json
{ "token": "..." }
```

**Answer: `200 OK`.** `{ "accountId": "acc_...", "role": "developer", "joined": true }`. `role` is the role in the account that the person joined. `joined` is `false` when the person was a member already: they keep the role they had, and the link is used up.

- **The person must be signed in with the address that was invited.** A person who is not signed in gets `401 not_signed_in`. The dashboard sends them to sign in or sign up first.
- **One plain answer for every token that does not work:** `404 invite_not_found`, with the `field` `token`. It is the same for a wrong token, an old one, a used one, an ended one, and one for another address. A stolen or guessed token learns nothing.
- The person keeps the workspace they had. They now belong to one more account, and they pick it with `X-Account-Id` (see above).
- Two calls at the same moment make one member.
- It is in the activity log of the account that was joined as `member.joined.<role>`, with the new member as the actor.

**Errors:** `401 not_signed_in`, `403 invalid_origin`, `404 invite_not_found`, `400 invalid_request`, `413 request_too_large`, `405 method_not_allowed` (the `Allow` header says `POST`), `500 internal_error`.

## `GET /v1/keys/{id}`

Reads one API key of your account by its ID. Scope: `keys:read` (D-072), the same as the list. It never shows a secret or a hash.

**Answer: `200 OK`.** The same fields as one entry of `GET /v1/keys`, not wrapped in `data`.

```json
{
  "id": "key_...",
  "name": "Send only",
  "last4": "z9Y8",
  "scopes": ["emails:send", "emails:read"],
  "createdAt": "2026-12-22T09:00:00.000Z",
  "revokedAt": null,
  "pausedAt": null,
  "approvalMode": "pending_approval",
  "dailyWriteLimit": null,
  "expiresAt": null
}
```

- `last4` is the last 4 characters of the secret.
- `expiresAt` is the time the key stops working, or `null` (D-118).
- A revoked key can be read. `revokedAt` says when it was revoked.
- Reading is not written to the activity log.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `keys:read` scope. This is checked before the ID. |
| 404 | `key_not_found` | No API key with this ID in your account. A key of another account, and an ID that cannot be one of ours, get the same answer. The `field` is `id`. |
| 404 | `not_found` | Another method that is not `DELETE` or `PATCH`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `POST /v1/keys`

Makes a new API key in your account. Scope: `keys:write` (D-100). The secret is in the answer **once**. We store only a hash, so we cannot show it again. Save it at once.

**Body**

```json
{
  "name": "Support agent",
  "scopes": ["emails:read", "contacts:write"],
  "approvalMode": "pending_approval",
  "dailyWriteLimit": 200,
  "expiresAt": "2027-01-05T10:00:00Z"
}
```

| Field | Meaning |
|---|---|
| `name` | Required. 1 to 100 characters. |
| `scopes` | Required. At least one scope. See "What a key can give" below. |
| `approvalMode` | Optional. `pending_approval` (the default): when the key asks for something that needs a person, the request waits for one. `blocked`: the key may not ask at all, and the action is refused with `approval_required`. |
| `dailyWriteLimit` | Optional. A whole number from 1 to 1,000,000, or `null` for no limit. The most changes the key may make in one UTC day. See "The daily limit" below. |
| `expiresAt` | Optional. When the key stops working, as a UTC time such as `2027-01-05T10:00:00Z`. It must be in the future. After it, every call with the key gets `401 key_expired`. Leave it out for a key that does not stop (D-118). |

**Answer: `201 Created`.**

```json
{
  "id": "key_...",
  "name": "Support agent",
  "scopes": ["emails:read", "contacts:write"],
  "last4": "z9Y8",
  "approvalMode": "pending_approval",
  "dailyWriteLimit": 200,
  "expiresAt": "2027-01-05T10:00:00.000Z",
  "secret": "sk_..."
}
```

**What a key can give.** A key can make only a weaker key than itself:

- It can give only scopes that it has itself.
- It can never give `keys:write`. A person makes a key that can make keys.
- A key whose `approvalMode` is `blocked` can make only keys that are `blocked`.
- A key that has a daily limit can make only keys with a limit that is the same or lower. It must give one.
- A key that stops working at a time can make only keys that stop then or sooner. It must give an `expiresAt` that is not later than its own (D-118).

**Safe to repeat with an `Idempotency-Key` (D-155).** Send the header `Idempotency-Key` (1 to 255 visible characters, no spaces). A second call with the same value in the same account makes **no second key** and shows **no secret**, because a secret cannot be saved to be given again. The answer is `409 key_already_created`, and the message holds the ID of the first key. If you did not get the answer the first time, swap the first key with `POST /v1/keys/{id}/rotate` (it gives a new secret), or revoke it and make a new one with a new `Idempotency-Key`. The refusal does not depend on the body: a repeat with other fields is refused too. A call without the header makes a key every time, as before. A call that is refused for another reason does not use up the value.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `key_paused` | The key is paused. Only a person can resume it. |
| 403 | `missing_scope` | The key has no `keys:write` scope. This is checked before the body. |
| 400 | `invalid_request` | The body is not JSON, a field is missing or has the wrong type, or a field that we do not know is in it. The `field` names it. |
| 400 | `invalid_key_name` | The `name` is empty or longer than 100 characters. |
| 400 | `invalid_scopes` | No scope, a scope that we do not know, a scope that the calling key does not have, or `keys:write`. The `field` is `scopes`. |
| 400 | `invalid_approval_mode` | An `approvalMode` that we do not know, or `pending_approval` from a key that is `blocked`. |
| 400 | `invalid_key_limit` | A limit that is not a whole number from 1 to 1,000,000, or a limit that is higher than the calling key's own, or no limit from a key that has one. |
| 400 | `invalid_key_expiry` | An `expiresAt` that is not in the future, or no `expiresAt` or a later one from a key that itself stops working. The `field` is `expiresAt`. |
| 400 | `invalid_request` | (also) The `Idempotency-Key` is empty, longer than 255 characters or has a space. The `field` is `Idempotency-Key`. |
| 409 | `key_already_created` | A key was already made with this `Idempotency-Key` (D-155). The message holds its ID. The secret is not shown again. The `field` is `Idempotency-Key`. |
| 429 | `key_limit_reached` | The calling key used its daily limit. |
| 413 | `request_too_large` | The body is over the limit. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `GET, POST`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `DELETE /v1/keys/{id}`

Revokes an API key of your account for good. Scope: `keys:write` (D-100). A key can revoke itself and any other key in the account. It works at once: the next call with the revoked key gets `401 invalid_key`. The key stays in `GET /v1/keys` with `revokedAt` set.

**Answer: `200 OK`.** The key, as in `GET /v1/keys/{id}`, plus `changed`. `changed` is `false` when the key was already revoked. Safe to repeat. The daily limit does not stop it.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `key_paused` | The key is paused. |
| 403 | `missing_scope` | The key has no `keys:write` scope. This is checked before the ID. |
| 404 | `key_not_found` | No API key with this ID in your account, or an ID that is not one of ours. The `field` is `id`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `POST /v1/keys/{id}/pause`

The kill switch (D-100). Pauses an API key of your account. Scope: `keys:write`. A key can pause itself and any other key in the account. It works at once: from now on every call with the paused key, read or write, gets `403 key_paused`.

**There is no route to resume a key.** Only a person who is an owner or an admin can resume it, from the dashboard (not built yet). A key can never free a paused key, whatever scopes it has. Revoke the key if it must stay off for good.

**Answer: `200 OK`.** The key, as in `GET /v1/keys/{id}`, plus `changed`. `pausedAt` is set. `changed` is `false` when the key was already paused or was revoked. Safe to repeat. The daily limit does not stop it.

**Errors.** The same as `DELETE /v1/keys/{id}`.

**The daily limit.** A key can have a `dailyWriteLimit` (D-100). It counts the changes that the key made today (UTC), from the activity log: a contact, a domain, a key. When the key reached the limit, the next change gets `429 key_limit_reached` and nothing is saved. Reads are never counted or stopped. **Sending email is never counted or stopped,** so a limit can never hold a transactional email. Revoking and pausing are not counted either, so a key at its limit can still be switched off. The limit is soft: two calls at the same moment can both pass at the edge. Only a person can change a limit or a mode after the key was made.

## `POST /v1/keys/{id}/rotate`

Swaps an API key for a new one (D-117). Scope: `keys:write`. The new key has the same name, scopes, approval mode and daily limit as the old one. The old key then stops: at once, or at a time that you give, so that the program that uses it can move to the new key first.

**Body.** A JSON object. Send `{}` to stop the old key at once. A field that is not in this list is refused.

| Field | Meaning |
|---|---|
| `oldKeyExpiresAt` | When the old key stops, as a UTC time such as `2027-01-05T10:00:00Z`. It must be in the future. Until then the old key works as before. After that, every call with it gets `401 key_expired`. If the old key already had an earlier stop time, the earlier time stays: a time can only get closer. |

**The new key is never stronger than the key that rotates it.** The same rules as for `POST /v1/keys` hold: the new key can have only the scopes that the caller has, never `keys:write`, and no more freedom than the caller (the approval mode and the daily limit). So **a key with `keys:write` cannot be swapped by a key**, not even itself. A person has to do that, from the dashboard (not built yet). A key that is **paused** cannot be swapped either, because the swap would free it: a person has to resume it or revoke it first. A caller that itself stops working at a time makes a new key that stops at the same time (D-118). Otherwise the new key does not stop.

**Answer: `201 Created`.**

```json
{
  "key": {
    "id": "key_...",
    "name": "Billing agent",
    "scopes": ["emails:send"],
    "last4": "Ab3d",
    "approvalMode": "pending_approval",
    "dailyWriteLimit": null,
    "expiresAt": null,
    "secret": "sk_..."
  },
  "replaced": { "id": "key_...", "status": "revoked", "expiresAt": null }
}
```

- `secret` is shown once, here, and nowhere else. We keep only a hash. The activity log never holds it.
- `replaced.status` is `revoked` when the old key stopped at once, or `expiring` with `expiresAt` when it stops at that time.
- **This route cannot be repeated safely.** A secret cannot be saved to be given again, so there is no `Idempotency-Key`. If the answer is lost, the new key exists but nobody knows its secret. Revoke it with `DELETE /v1/keys/{id}` and rotate again.
- The new key is made first and the old key stops after it. If the call fails in between, both keys work. Check `GET /v1/keys` and revoke the one you do not need.
- The activity log gets `api_key.created` (the new key), and `api_key.revoked` or `api_key.expiry_set` (the old key), all with the calling key as the actor. A swap with a stop time counts as two changes for the daily limit of the caller.

**Errors**

| Status | Code | When |
|---|---|---|
| 400 | `invalid_request` | The body is not a JSON object, has a field that is not known, or the time is not a real UTC time. |
| 400 | `invalid_key_expiry` | The time for the old key to stop is not in the future. The `field` is `oldKeyExpiresAt`. |
| 400 | `invalid_scopes` | The old key has `keys:write`, or a scope that the caller lacks. |
| 400 | `invalid_approval_mode`, `invalid_key_limit` | The old key has more freedom than the caller. |
| 401 | `invalid_key`, `key_expired` | No key, an unknown key, a revoked key, or an expired key. |
| 403 | `missing_scope` | The key has no `keys:write` scope. This is checked before the ID and the body. |
| 403 | `key_paused` | The calling key is paused. |
| 404 | `key_not_found` | No API key with this ID in your account. A key of another account, and an ID that cannot be one of ours, get the same answer. The `field` is `id`. |
| 409 | `key_not_active` | The old key is revoked, has expired or is paused. The `field` is `id`. |
| 429 | `key_limit_reached` | The calling key used its daily limit (D-100). |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `PATCH /v1/keys/{id}`

Renames an API key, or sets an earlier time for it to stop working (D-118). Scope: `keys:write`. A key can change itself or any other key of the account. This route can only make a key safer: the stop time can be set and can move closer, never later and never away. It cannot change the scopes, the approval mode, the daily limit or the pause. Only a person changes those, from the dashboard (not built yet).

**Body.** A JSON object with at least one of these fields. A field that is not in this list, such as `scopes` or `dailyWriteLimit`, is refused. A `null` is refused too.

```json
{ "name": "Support agent", "expiresAt": "2027-01-05T10:00:00Z" }
```

| Field | Meaning |
|---|---|
| `name` | A new name, 1 to 100 characters. Spaces at the ends are cut off. |
| `expiresAt` | When the key stops working, as a UTC time such as `2027-01-05T10:00:00Z`. It must be in the future. If the key already has a stop time, the new time must be the same or earlier. |

**Answer: `200 OK`.** The key, as in `GET /v1/keys/{id}`, and `changed`.

```json
{
  "id": "key_...",
  "name": "Support agent",
  "last4": "z9Y8",
  "scopes": ["emails:read"],
  "createdAt": "2026-12-22T09:00:00.000Z",
  "revokedAt": null,
  "pausedAt": null,
  "approvalMode": "pending_approval",
  "dailyWriteLimit": null,
  "expiresAt": "2027-01-05T10:00:00.000Z",
  "changed": true
}
```

- `changed` is `false` when the name and the stop time were already as asked. Nothing is written and nothing is logged then. It is safe to repeat the call.
- A revoked key, and a key whose time has passed, cannot be changed. Make a new key.
- A paused key can be renamed and given a stop time. It stays paused.
- The activity log gets `api_key.renamed` and `api_key.expiry_set`, with the calling key as the actor. Each counts as one change for the daily limit of the calling key.
- To stop a key at once, revoke it with `DELETE /v1/keys/{id}`. It is not stopped by the daily limit.

**Errors**

| Status | Code | When |
|---|---|---|
| 400 | `invalid_request` | The body is not a JSON object, has no field, has a field that is not known, has a `null`, or the time is not a real UTC time. |
| 400 | `invalid_key_name` | The name is empty or longer than 100 characters. The `field` is `name`. |
| 400 | `invalid_key_expiry` | The time is not in the future, or it is later than the stop time that the key already has. The `field` is `expiresAt`. |
| 401 | `invalid_key`, `key_expired` | No key, an unknown key, a revoked key, or an expired key. |
| 403 | `missing_scope` | The key has no `keys:write` scope. This is checked before the ID and the body. |
| 403 | `key_paused` | The calling key is paused. |
| 404 | `key_not_found` | No API key with this ID in your account. A key of another account, and an ID that cannot be one of ours, get the same answer. The `field` is `id`. |
| 409 | `key_not_active` | The key is revoked or has expired. The `field` is `id`. |
| 413 | `request_too_large` | The body is over the limit. |
| 429 | `key_limit_reached` | The calling key used its daily limit (D-100). |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/activity`

Reads the activity log of your account, newest first, one page at a time: who did what, to what, and when. Scope: `activity:read` (D-066). The log shows what people, agents and keys did, so it has its own scope. A key without it gets `403 missing_scope`.

The log holds IDs and action names. It never holds an email address, a message body or a key.

**Query.** All fields are optional. A name we do not know is refused, and so is a name that comes twice.

| Field | Meaning |
|---|---|
| `limit` | How many entries in a page: a whole number from 1 to 100. The default is 20. |
| `cursor` | The `nextCursor` of the page before. Send it as it is. Leave it out for the first page. |
| `actorType` | Only entries by this kind of actor: `person`, `agent`, `key` or `system`. |
| `actorId` | Only entries by this one person, agent or key. It is the whole ID, exactly (D-095). Letters, digits, dots, dashes and underscores, 1 to 100 characters. |
| `action` | Only entries with exactly this action, for example `api_key.created`. |
| `targetType` | Only entries about this kind of thing, for example `message` or `api_key`. |
| `targetId` | Only entries about this one thing, for example an email ID. |
| `since` | Only entries made at or after this time. |
| `until` | Only entries made before this time. |

`action`, `targetType` and `targetId` take 1 to 100 letters, digits, dots, dashes and underscores.

A time is in UTC, to the second, with up to three digits after it: `2026-12-22T09:00:00Z` or `2026-12-22T09:00:00.123Z`. No other zone and no other shape. A day that does not exist, such as 30 February, is refused. `since` is in the window and `until` is not. If `since` is after `until`, the page is empty. The time filters work with every other filter and with `cursor` (D-076).

**Answer: `200 OK`.**

```json
{
  "data": [
    {
      "id": "act_...",
      "actorType": "key",
      "actorId": "key_...",
      "action": "message.queued",
      "targetType": "message",
      "targetId": "msg_...",
      "createdAt": "2026-12-22T09:00:00.000Z"
    }
  ],
  "nextCursor": null
}
```

- `actorId` is the ID of the person, agent or key. It is `null` for the system.
- `targetType` and `targetId` are `null` when the action has no single target.
- `nextCursor` is `null` on the last page.
- Reading the log is not written to the log.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `activity:read` scope. |
| 400 | `invalid_request` | A query name that we do not know, a name that comes twice, a `limit` that is not digits, an `actorType` that we do not know, an `action`, `targetType` or `targetId` in a wrong shape, a time in a wrong shape, or a `cursor` that is too long. The `field` names it. |
| 400 | `invalid_limit` | The `limit` is below 1 or above 100. The `field` is `limit`. |
| 400 | `invalid_cursor` | The `cursor` is not one that we gave you. The `field` is `cursor`. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `GET`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/activity/{id}`

Reads one entry of the activity log of your account by its ID. Scope: `activity:read` (D-073), the same as the list.

**Answer: `200 OK`.** The same fields as one entry of `GET /v1/activity`, not wrapped in `data`.

```json
{
  "id": "act_...",
  "actorType": "key",
  "actorId": "key_...",
  "action": "message.queued",
  "targetType": "message",
  "targetId": "msg_...",
  "createdAt": "2026-12-22T09:00:00.000Z"
}
```

- `actorId` is `null` for the system. `targetType` and `targetId` are `null` when the action has no single target.
- Reading is not written to the activity log.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `activity:read` scope. This is checked before the ID. |
| 404 | `activity_not_found` | No entry with this ID in your account. An entry of another account, and an ID that cannot be one of ours, get the same answer. The `field` is `id`. |
| 404 | `not_found` | Another method. Nothing else is on this path. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/stats`

Counts your emails and what SES told us about them, in a time that you choose. Opens and clicks are not counted here (D-136): a fake open from a mail privacy proxy would give a wrong number. Search them with `GET /v1/events`. Scope: `emails:read` (D-062). A key without it gets `403 missing_scope`.

**Query.** Both fields are needed. A name we do not know is refused, and so is a name that comes twice.

| Field | Meaning |
|---|---|
| `since` | The start of the time. It is included. |
| `until` | The end of the time. It is not included. |
| `domainId` | Optional. Count only the emails sent from this domain, and their events. It must be a domain ID, such as `dom_` and 24 letters or digits. A domain name is not accepted. |
| `stream` | Optional. Count only the emails of this stream, and their events: `transactional` or `marketing`. |
| `contactId` | Optional. Count only the emails sent to this contact, and their events. It must be a contact ID, such as `ctc_` and 24 letters or digits. An address is not accepted (D-071). |
| `broadcastId` | Optional. Count only the emails of this broadcast, and their events (D-110). It must be a broadcast ID, such as `bct_` and 24 letters or digits. |
| `interval` | Optional. `day`: also count each UTC day on its own (D-121). Any other value gives `400 invalid_request` with the field `interval`. |
| `groupBy` | Optional. `stream`: also count each stream on its own (D-121). Any other value gives `400 invalid_request` with the field `groupBy`. |
| `include` | Optional. `engagement`: also count opens and clicks (D-145). Any other value gives `400 invalid_request` with the field `include`. |

A time is in UTC, to the second, with up to three digits after it: `2026-12-10T00:00:00Z` or `2026-12-10T00:00:00.123Z`. The same shape as for `GET /v1/events`. There is no default time, so an answer never depends on the day that you asked. The time must not be empty and must not be longer than 92 days.

With `domainId`, the emails are the ones sent from that domain, and the events are those of these emails, counted by when they happened (D-087). A domain of another account, or one that does not exist, gives zeros and no error. The two cases look the same, so a key cannot find out if a domain ID exists in another account. A wrong shape gives `400 invalid_request` with the field `domainId`.

With `stream`, the emails are the ones in that stream, and the events are those of these emails (D-090). Any other value gives `400 invalid_request` with the field `stream`. `domainId` and `stream` can be used together: an email must be sent from that domain and be in that stream.

With `contactId`, the emails are the ones sent to that contact, and the events are those of these emails (D-091). A contact of another account, or one that does not exist, gives zeros and no error. The two cases look the same, so a key cannot find out if a contact ID exists in another account. A wrong shape gives `400 invalid_request` with the field `contactId`. `contactId` works with `domainId` and `stream`: an email must match all of them.

With `broadcastId`, the emails are the ones of that broadcast, and the events are those of these emails (D-110). A broadcast of another account, or one that does not exist, gives zeros and no error. The two cases look the same. A wrong shape gives `400 invalid_request` with the field `broadcastId`. It works with all the other filters: an email must match all of them. `GET /v1/broadcasts/{id}/results` gives the counts of one broadcast without a time.

**Answer: `200 OK`.**

```json
{
  "since": "2026-12-10T00:00:00.000Z",
  "until": "2026-12-20T00:00:00.000Z",
  "emails": {
    "total": 7,
    "byStatus": { "queued": 1, "sent": 1, "delivered": 2, "bounced": 1, "complained": 1, "failed": 1 }
  },
  "events": {
    "total": 7,
    "byType": {
      "delivered": 2,
      "hard_bounce": 1,
      "soft_bounce": 1,
      "complaint": 1,
      "reject": 1,
      "delivery_delay": 1
    }
  }
}
```

- `emails` counts the emails that we accepted in the time, by when we accepted them. `byStatus` says where each one stands **now**, not where it stood in the time.
- `events` counts what SES told us in the time, by when it happened (the same as `GET /v1/events`).
- Every status and every type is always there, with `0` when there is none.
- The two counts are separate on purpose. An email from the start of the time can have an event after the end of it.
- The numbers are counted from the stored emails and events each time. Reading is not written to the activity log.

**By day (`interval=day`, D-121).** The answer also has `days`: one entry for each UTC day that the time touches, oldest first. A day with no mail is there too, with zeros. Each entry has `day` (such as `2026-12-10`) and the same `emails` and `events` as above. The counts of a day are the counts of the part of the time that falls on that day, so a time that starts at noon counts only from noon on its first day. All the days add up to the numbers of the whole time. A time of 92 days gives at most 93 entries.

```json
{
  "since": "2026-12-10T00:00:00.000Z",
  "until": "2026-12-12T00:00:00.000Z",
  "emails": { "total": 3, "byStatus": { "...": 0 } },
  "events": { "total": 2, "byType": { "...": 0 } },
  "days": [
    { "day": "2026-12-10", "emails": { "total": 2, "byStatus": { "...": 0 } }, "events": { "total": 2, "byType": { "...": 0 } } },
    { "day": "2026-12-11", "emails": { "total": 1, "byStatus": { "...": 0 } }, "events": { "total": 0, "byType": { "...": 0 } } }
  ]
}
```

**By stream (`groupBy=stream`, D-121).** The answer also has `byStream` with the keys `transactional` and `marketing`. Both are always there. Each has `emails` and `events`, counted as above, and the two add up to the numbers of the whole time. With the `stream` filter, the other stream has zeros. An event counts in the stream of its email.

`interval` and `groupBy` can be used together, and with every other filter. Without them, the answer has no `days` and no `byStream`, as before.

**Opens and clicks (`include=engagement`, D-145).** The answer also has `engagement` with four numbers: `opened`, `clicked`, `likelyMachineOpened` and `likelyMachineClicked`. They are the same four numbers as in the results of a broadcast (D-142). Each counts **emails, not events**: an email that was opened five times counts once. An open or a click that looks like a program (a link scanner, or mail privacy protection) counts only in the `likelyMachine…` numbers, never in `opened` or `clicked`. An email that has both kinds counts in both. The time is the time of the open or the click, not the time of the email: `since` is included and `until` is not. All the other filters (`domainId`, `stream`, `contactId`, `broadcastId`) work on the email of the open or click. With `interval=day`, each entry in `days` has its own `engagement`. With `groupBy=stream`, each entry in `byStream` has its own `engagement`. A day that was opened on twice for one email counts that email on each day, so the days can add up to more than the whole. The numbers are 0 when tracking is off. Without `include`, none of these fields is in the answer, so an answer that you asked for before does not change. `events` stays the news of SES only: an open or a click is never in `events.total` or `events.byType`. Any other value of `include` gives `400 invalid_request` with the field `include`. The scope is still `emails:read`, and a person with the cookie may read it (D-141).

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `emails:read` scope. |
| 400 | `invalid_request` | A missing time, a query name that we do not know, a name that comes twice, a value of `interval`, `groupBy` or `include` that we do not know, or a time in a wrong shape. The `field` names it. |
| 400 | `invalid_window` | The `since` time is not before the `until` time, or the time is longer than 92 days. The `field` is `since`. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `GET`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/domains`

Lists the sending domains of your account, newest first, one page at a time. Scope: `domains:read` (D-061). A key without it gets `403 missing_scope`.

A domain can send only when its status is `verified`. This is the route to ask "can I send from this domain yet?". It only reads. To add, check or remove a domain, see `POST /v1/domains`, `POST /v1/domains/{id}/verify` and `DELETE /v1/domains/{id}` (D-099).

**Query.** All fields are optional. A name we do not know is refused, and so is a name that comes twice.

| Field | Meaning |
|---|---|
| `limit` | How many domains in a page: a whole number from 1 to 100. The default is 20. |
| `cursor` | The `nextCursor` of the page before. Send it as it is. Leave it out for the first page. |
| `status` | Only domains with this status: `pending`, `verified`, `failed` or `removed`. A removed domain shows in the list with the status `removed`, and `status=removed` finds it (D-099). |
| `since` | Only domains added at or after this time. |
| `until` | Only domains added before this time. |

A time is in UTC, to the second, with up to three digits after it: `2026-12-22T09:00:00Z` or `2026-12-22T09:00:00.123Z`. No other zone and no other shape. A day that does not exist, such as 30 February, is refused. The time is when the domain was added (`createdAt`). `since` is in the window and `until` is not. If `since` is after `until`, the page is empty. The time filters work with `status` and with `cursor` (D-088).

**Answer: `200 OK`.**

```json
{
  "data": [
    {
      "id": "dom_...",
      "name": "mail.example.com",
      "status": "verified",
      "createdAt": "2026-12-22T09:00:00.000Z"
    }
  ],
  "nextCursor": null
}
```

- `status` is `pending` (waiting for its DNS records to be checked), `verified` (it may send), `failed` (it was checked and did not pass) or `removed` (you removed it, and it never sends again).
- `name` is the domain in lower case.
- `nextCursor` is `null` on the last page.
- Reading is not written to the activity log.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `domains:read` scope. |
| 400 | `invalid_request` | A query name that we do not know, a name that comes twice, a `limit` that is not digits, a `status` that we do not know, or a `cursor` that is too long. The `field` names it. |
| 400 | `invalid_limit` | The `limit` is below 1 or above 100. The `field` is `limit`. |
| 400 | `invalid_cursor` | The `cursor` is not one that we gave you. The `field` is `cursor`. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `GET, POST`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/domains/{id}`

Reads one sending domain of your account by its ID. Scope: `domains:read` (D-061).

**Answer: `200 OK`.** The same fields as one item of the list.

```json
{
  "id": "dom_...",
  "name": "mail.example.com",
  "status": "verified",
  "createdAt": "2026-12-22T09:00:00.000Z"
}
```

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `domains:read` scope. |
| 404 | `domain_not_found` | No such domain in your account. A domain of another account, an ID that is not one of ours and an ID that does not exist all give this same answer. The `field` is `id`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

`DELETE` on this path removes the domain (see below). Another method on this path gets `404 not_found`.

## `POST /v1/domains`

Adds a sending domain to your account. Scope: `domains:write` (D-099). It sends nothing and needs no approval. The domain starts as `pending`. It can send only after you add the DNS records and a check passes.

**Body**

```json
{ "name": "mail.example.com" }
```

`name` is the domain, in any letter case. It is saved in lower case. A free mailbox domain such as `gmail.com`, or a name that is not a domain, is refused. No other field is allowed.

**Answer: `201 Created`** for a new domain, and **`200 OK`** with `"created": false` when your account already has it. Adding the same name again is safe and changes nothing.

```json
{
  "id": "dom_...",
  "name": "mail.example.com",
  "status": "pending",
  "createdAt": "2026-12-22T09:00:00.000Z",
  "created": true,
  "dnsRecords": [
    { "type": "CNAME", "name": "abc123._domainkey.mail.example.com", "value": "abc123.dkim.amazonses.com" },
    { "type": "CNAME", "name": "def456._domainkey.mail.example.com", "value": "def456.dkim.amazonses.com" },
    { "type": "CNAME", "name": "ghi789._domainkey.mail.example.com", "value": "ghi789.dkim.amazonses.com" }
  ]
}
```

Add all three records at your DNS host, then call `POST /v1/domains/{id}/verify`. DNS can take some time to spread, so a check right away may still say `pending`.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `domains:write` scope. This is checked before the body. |
| 400 | `invalid_request` | The body is not JSON, is not an object, has no `name`, or has a field we do not know. The `field` names it. |
| 400 | `invalid_domain` | The name is not a domain, or it is a free mailbox domain. The `field` is `name`. |
| 409 | `domain_taken` | Another account already uses this domain. The `field` is `name`. |
| 413 | `request_too_large` | The body is over the limit. |
| 503 | `domain_service_unavailable` | SES is not reachable or not set up. Nothing was saved. Try again later. |
| 405 | `method_not_allowed` | Another method on `/v1/domains`. The `Allow` header says `GET, POST`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `POST /v1/domains/{id}/verify`

Asks SES where the DNS check of a domain stands, and saves the answer. Scope: `domains:write` (D-099). It has no body. Safe to call again and again.

**Answer: `200 OK`.** The domain, its DNS records, and whether the status changed.

```json
{
  "id": "dom_...",
  "name": "mail.example.com",
  "status": "verified",
  "createdAt": "2026-12-22T09:00:00.000Z",
  "changed": true,
  "dnsRecords": [ { "type": "CNAME", "name": "...", "value": "..." } ]
}
```

- `verified`: SES checked all three records and lets the domain send.
- `pending`: SES still waits for the records. Check again later.
- `failed`: SES gave up, or does not know the domain. Fix the records and call `verify` again.
- A domain that was `verified` and that SES no longer accepts goes back to `pending`, and it stops sending.
- A change is in the activity log.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `domains:write` scope. This is checked before the ID. |
| 404 | `domain_not_found` | No such domain in your account, an ID that is not one of ours, a domain of another account, or a removed domain. The `field` is `id`. |
| 503 | `domain_service_unavailable` | SES is not reachable or not set up. The domain did not change. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/domains/{id}/dns-records`

Gives the DNS records for a domain again. Scope: `domains:read` (D-099).

**Answer: `200 OK`.**

```json
{
  "domain": { "id": "dom_...", "name": "mail.example.com", "status": "pending", "createdAt": "2026-12-22T09:00:00.000Z" },
  "dnsRecords": [ { "type": "CNAME", "name": "...", "value": "..." } ]
}
```

A removed domain has an empty `dnsRecords` list. Errors: `401 invalid_key`, `403 missing_scope`, `404 domain_not_found` (the same cases as above, except that a removed domain is found), `500`.

## `DELETE /v1/domains/{id}`

Removes a sending domain. Scope: `domains:write` (D-099). **A person has to approve first** (D-098). This route cannot approve anything, and neither can any key.

1. **The first call** saves a request for a person to approve and answers **`202 Accepted`**. The domain is not removed and keeps sending.

```json
{
  "id": "dom_...",
  "name": "mail.example.com",
  "status": "verified",
  "createdAt": "2026-12-22T09:00:00.000Z",
  "approval": { "id": "apr_...", "status": "pending" }
}
```

   You can follow the request with `GET /v1/approvals/{id}`. Calling again while it waits gives the same request.
2. **After an owner or an admin approved it**, call again. The domain is removed and **`200 OK`** is the answer. The approval works once.

```json
{
  "id": "dom_...",
  "name": "mail.example.com",
  "status": "removed",
  "createdAt": "2026-12-22T09:00:00.000Z",
  "changed": true
}
```

3. A domain that is already removed gives `200` with `"changed": false` and does nothing more.

A removed domain never sends again. Emails that were queued before the removal are failed with `sender_domain_not_verified`. The domain stays in `GET /v1/domains` with the status `removed`. You can add the same name again with `POST /v1/domains`. It starts as `pending`.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `domains:write` scope. This is checked before the ID. |
| 404 | `domain_not_found` | No such domain in your account, or an ID that is not one of ours. The `field` is `id`. |
| 503 | `domain_service_unavailable` | SES could not delete the domain. Nothing changed and the approval is still good. Call again later. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `POST /v1/templates`

Saves a template: a subject and words with placeholders, to use again (D-125). Scopes: `templates:write`. **A template sends nothing and needs no approval.** Use it in `POST /v1/emails` (one email with values), or in `POST /v1/broadcasts` (a draft that starts from it).

**Body** (JSON object). A field that is not in this list is refused.

| Field | Meaning |
|---|---|
| `name` | Required. 1 to 100 characters. For people to tell templates apart. Two templates can have the same name. |
| `subject` | Required. 1 to 200 characters, on one line. |
| `bodyText` | Required. The plain text version, 1 to 100,000 characters. |
| `bodyHtml` | Optional. The HTML version, 1 to 200,000 characters, or `null`. |

The limits and the characters that are refused are the same as for a broadcast draft, so a template always fits in one.

**Placeholders.** A placeholder is `{{name}}` or `{{name|fallback}}`.

- `name` is 1 to 40 characters: letters, digits and `_`, starting with a letter. The names `firstName`, `lastName` and `email` are the details of a contact (D-124). Any other name is a custom field of the contact, or a key in `values` on `POST /v1/emails`. A built-in name wins over a custom field with the same name.
- `fallback` is used when there is no value. It is 0 to 100 characters of plain text, with no `|` and no line breaks. `{{name|}}` means "nothing".
- A `{{` that does not close, or a name that is not valid, is refused: the call says which of the three fields has it and does not repeat your text. A single `}}` is plain text.
- A value is put in once. Text that is inside a value is never filled again. In the HTML, a value and a fallback are escaped. In the subject, a line break in a value becomes a space.
- The words are saved as you wrote them. They are filled when an email is sent.

**Safe to repeat.** Send an `Idempotency-Key` header (1 to 255 visible characters). The same key in the same account gives the first template again.

**Answer: `201 Created`** for a new template, or **`200 OK`** with `"created": false` for a repeat.

```json
{
  "id": "tpl_...",
  "name": "Welcome",
  "subject": "Welcome, {{firstName|friend}}",
  "bodyText": "Hello {{firstName|friend}}.",
  "bodyHtml": null,
  "createdAt": "2026-12-22T09:00:00.000Z",
  "updatedAt": "2026-12-22T09:00:00.000Z",
  "created": true
}
```

The activity entry `template.created` holds the template ID only, never a word of it. There is no way to delete a template yet: a delete will need a person to approve it, like any other delete (D-098).

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `key_paused` | The key is paused. |
| 403 | `missing_scope` | The key has no `templates:write` scope. This is checked before the body. |
| 400 | `invalid_request` | The body is not JSON, a field has the wrong type, a field is missing or not known, or the `Idempotency-Key` is not valid. The `field` names it. |
| 400 | `invalid_template` | A name, subject, text or HTML that is empty, too long or has a character that is not allowed, or a placeholder that is not valid. The `field` names it. |
| 429 | `key_limit_reached` | The key used its daily limit (D-100). |
| 413 | `request_too_large` | The body is over the limit. |
| 405 | `method_not_allowed` | Another method on `/v1/templates`. The `Allow` header says `GET, POST`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/templates`

Lists the templates of your account, newest first, one page at a time (D-125). Scope: `templates:read`.

| Query | Meaning |
|---|---|
| `limit` | 1 to 100. The default is 20. |
| `cursor` | The `nextCursor` of the page before. |

```json
{
  "data": [
    {
      "id": "tpl_...",
      "name": "Welcome",
      "subject": "Welcome, {{firstName|friend}}",
      "createdAt": "2026-12-22T09:00:00.000Z",
      "updatedAt": "2026-12-22T09:00:00.000Z"
    }
  ],
  "nextCursor": null
}
```

The list does not show the words. Read one template to see them. A query that we do not know is refused with `invalid_request`. A read is not written to the activity log.

**Errors:** `invalid_key` (401), `key_paused` (403), `missing_scope` (403, no `templates:read`), `invalid_request` (400, with the `field`), `internal_error` and `server_misconfigured` (500).

## `GET /v1/templates/{id}`

Reads one template, with its words (D-125). Scope: `templates:read`. The answer is the object of `POST /v1/templates`, without `created`.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `templates:read` scope. This is checked before the ID. |
| 404 | `template_not_found` | No template with this ID in your account. A template of another account, and an ID that is not a template ID, get the same answer. The `field` is `id`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `POST /v1/templates/{id}/preview`

Shows how a template reads with the values that you give (D-137). Scope: `templates:read`. It only reads: it sends nothing, saves nothing, and is not written to the activity log. It fills the subject, the text and the HTML in the same way as a send does (`POST /v1/emails` with a `templateId`), with the same checks, so the preview is the email that a send would make.

**Body** (JSON object, can be `{}`). A field that is not in this list is refused.

| Field | Meaning |
|---|---|
| `values` | Optional. An object of names and values, as for `POST /v1/emails`: at most 20, each name 1 to 40 characters (letters, digits and `_`, starting with a letter), each value 1 to 500 characters of plain text with no line breaks. |

A send fills `email` with the address that it goes to. A preview has no address, so give `email` in `values` if the template uses `{{email}}`.

**Answer: `200 OK`.**

```json
{
  "id": "tpl_...",
  "subject": "Welcome, Asha",
  "text": "Hello Asha. Your plan is pro.",
  "html": "<p>Hello Asha</p>"
}
```

- `html` is `null` when the template has no HTML. In the HTML, every value is escaped. In the subject, a line break in a value becomes a space.
- A placeholder with a fallback uses it when there is no value. A placeholder with no value and no fallback is refused, as in a send: the error names it.
- A value is put in once. Text that is inside a value is never filled again.
- The footer and the unsubscribe link of a marketing email are not in the preview. They belong to a broadcast (`GET /v1/broadcasts/{id}/preview`).

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `templates:read` scope. This is checked before the ID and the body. |
| 404 | `template_not_found` | No template with this ID in your account. A template of another account, and an ID that is not a template ID, get the same answer. The `field` is `id`. This is checked before the body. |
| 400 | `invalid_request` | The body is not a JSON object, a field is not known, or `values` is not an object of text. The `field` names it. |
| 400 | `invalid_template_values` | Too many values, a bad name or value, or a name in the template that has no value and no fallback. The `field` is `values` or `values.<name>`. The message never shows a value. |
| 413 | `request_too_large` | The body is over the limit. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `POST`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `PATCH /v1/templates/{id}`

Changes a template (D-125). Scope: `templates:write`. Send at least one of `name`, `subject`, `bodyText` and `bodyHtml` (`null` takes the HTML away). Only the fields that you send change. The rules are the same as for `POST /v1/templates`.

**Answer: `200 OK`.** The template, and `changed`. It is safe to repeat: when nothing is different, `changed` is `false` and nothing is written or logged. A change to a template **does not change a draft or an email that was made from it before**, because they hold a copy of the words.

The activity entry `template.updated` holds the template ID only. It counts against the daily limit of the key (D-100) when it changes something.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `key_paused` | The key is paused. |
| 403 | `missing_scope` | The key has no `templates:write` scope. This is checked before the ID and the body. |
| 404 | `template_not_found` | No template with this ID in your account. The `field` is `id`. |
| 400 | `invalid_request` | The body is not a JSON object, has no field, or has a field that is not known or has the wrong type. The `field` names it. |
| 400 | `invalid_template` | A field that is empty, too long or has a character that is not allowed, or a placeholder that is not valid. The `field` names it. |
| 429 | `key_limit_reached` | The key used its daily limit (D-100). |
| 413 | `request_too_large` | The body is over the limit. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `POST /v1/segments`

Saves a segment: a rule for who a broadcast reaches (D-126). Scope: `segments:write`. **A segment sends nothing and needs no approval.** Use it as the `segmentId` of a broadcast draft, or as a filter on `GET /v1/contacts`.

**Body**

```json
{
  "name": "Pro users in Pune",
  "rule": {
    "conditions": [
      { "type": "list", "listId": "lst_..." },
      { "type": "attribute", "name": "plan", "op": "equals", "value": "pro" },
      { "type": "attribute", "name": "city", "op": "exists" },
      { "type": "name", "field": "firstName", "op": "exists" },
      { "type": "added", "since": "2026-01-01T00:00:00Z" }
    ]
  }
}
```

| Field | Meaning |
|---|---|
| `name` | Required. 1 to 100 characters, on one line. For people to tell segments apart. Two segments can have the same name. |
| `rule` | Required. An object with a list of `conditions`, 1 to 10. **A contact must meet every condition** (all of them, never any of them). A field that is not in the table below is refused. |

**The conditions**

| `type` | Other fields | A contact meets it when |
|---|---|---|
| `list` | `listId`: a list of your account | The contact is on the list. |
| `added` | `since` and `until`: times with a zone, such as `2026-12-01T00:00:00Z`. At least one of them. `since` must be before `until`. | The contact was made at or after `since`, and before `until`. |
| `attribute` | `name`: a custom field (D-124), 1 to 40 characters, lower case letters, digits and `_`, starting with a letter. `op`: `equals` or `not_equals`, with a `value` of 1 to 500 characters of plain text. | `equals`: the field is set to exactly this value. Capital letters count: `Pro` is not `pro`. `not_equals`: the field is not set, or it has another value. |
| `attribute` | `name`, and `op`: `exists` or `missing`. No `value`. | `exists`: the field is set. `missing`: it is not. |
| `name` | `field`: `firstName` or `lastName`. `op`: `exists` or `missing`. | The first or last name is set, or not. |

A segment **does not add consent**. A broadcast that uses a segment still goes only to people with a stored opt-in who are not suppressed. A rule can only make the audience smaller.

**Answer: `201 Created`** for a new segment, or **`200 OK`** with `"created": false` for a repeat.

```json
{
  "id": "seg_...",
  "name": "Pro users in Pune",
  "rule": { "conditions": [ ... ] },
  "createdAt": "2026-12-22T09:00:00.000Z",
  "updatedAt": "2026-12-22T09:00:00.000Z",
  "created": true
}
```

Times in the rule are shown in UTC, to the millisecond. **Safe to repeat.** Send an `Idempotency-Key` header (1 to 255 visible characters). The same key in the same account gives the first segment again.

The activity entry `segment.created` holds the segment ID only, never a word of the name or the rule. There is no way to delete a segment yet: a delete will need a person to approve it, like any other delete (D-098).

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `key_paused` | The key is paused. |
| 403 | `missing_scope` | The key has no `segments:write` scope. This is checked before the body. |
| 400 | `invalid_request` | The body is not JSON, `rule` is not an object with a list of conditions, a field has the wrong type, a field that we do not know is in it, or the `Idempotency-Key` is not valid. The `field` names it. |
| 400 | `invalid_segment` | A name or a rule that is not valid: a condition of a type we do not know, a value that is too long or has a line break, a name of a field that is not allowed, a time that is not a time, or more than 10 conditions. The `field` names the place, such as `rule.conditions[2].name`. The message never repeats the value. |
| 404 | `list_not_found` | A `list` condition names a list that is not in your account. A list of another account gets the same answer. The `field` is `rule.conditions[N].listId`. |
| 429 | `key_limit_reached` | The key used its daily limit (D-100). |
| 413 | `request_too_large` | The body is over the limit. |
| 405 | `method_not_allowed` | Another method on `/v1/segments`. The `Allow` header says `GET, POST`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/segments`

Lists the segments of your account, newest first, one page at a time (D-126). Scope: `segments:read`.

| Query | Meaning |
|---|---|
| `limit` | 1 to 100. The default is 20. |
| `cursor` | The `nextCursor` of the page before. |

```json
{
  "data": [
    {
      "id": "seg_...",
      "name": "Pro users in Pune",
      "createdAt": "2026-12-22T09:00:00.000Z",
      "updatedAt": "2026-12-22T09:00:00.000Z"
    }
  ],
  "nextCursor": null
}
```

The list does not show the rule. Read one segment to see it. A query that we do not know is refused with `invalid_request`. A read is not written to the activity log.

**Errors:** `invalid_key` (401), `key_paused` (403), `missing_scope` (403, no `segments:read`), `invalid_request` (400, with the `field`), `internal_error` and `server_misconfigured` (500).

## `GET /v1/segments/{id}`

Reads one segment, with its rule (D-126). Scope: `segments:read`. The answer is the object of `POST /v1/segments`, without `created`.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `segments:read` scope. This is checked before the ID. |
| 404 | `segment_not_found` | No segment with this ID in your account. A segment of another account, and an ID that is not a segment ID, get the same answer. The `field` is `id`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `PATCH /v1/segments/{id}`

Changes a segment (D-126). Scope: `segments:write`. Send at least one of `name` and `rule`. Only the fields that you send change. The rules are the same as for `POST /v1/segments`. A new `rule` replaces the whole rule.

**Answer: `200 OK`.** The segment, and `changed`. It is safe to repeat: when nothing is different (the same name and a rule that says the same thing), `changed` is `false` and nothing is written or logged. A change to a segment **does not change a broadcast draft that used it before**, because a draft keeps its own copy of the rule. To give a draft the new rule, send its `segmentId` again with `PATCH /v1/broadcasts/{id}`. That makes a new revision, so a person has to approve again.

The activity entry `segment.updated` holds the segment ID only. It counts against the daily limit of the key (D-100) when it changes something.

**Errors.** The same as `POST /v1/segments`, and:

| Status | Code | When |
|---|---|---|
| 404 | `segment_not_found` | No segment with this ID in your account. The `field` is `id`. |
| 400 | `invalid_request` | Also when neither `name` nor `rule` is sent. |

## `GET /v1/segments/{id}/count`

Counts who is in a segment today (D-126). Scope: `segments:read`. It gives two numbers and no address and no name, so it does not need `contacts:read`.

```json
{ "id": "seg_...", "matching": 120, "reachable": 97 }
```

| Field | Meaning |
|---|---|
| `matching` | Contacts of your account that meet the rule. |
| `reachable` | Of those, the people a broadcast would reach today: a stored opt-in, and no suppression. |

The number is for now. It changes when contacts change. A read is not written to the activity log.

**Errors:** `invalid_key` (401), `key_paused` (403), `missing_scope` (403, no `segments:read`), `segment_not_found` (404, with the `field` `id`), `internal_error` and `server_misconfigured` (500).

## `DELETE /v1/templates/{id}`

Deletes a template (D-129). Scope: `templates:write`. **Deleting data needs a person to approve it first** (D-098). The first call saves the request and answers `202`. It deletes nothing. After a person approved it, **send the same call again** and the template is deleted, once.

**Answer: `202 Accepted`** when a person has to approve: `{ "id": "tpl_...", "approval": { "id": "apr_...", "status": "pending" } }`. A second call gives the same request.

**Answer: `200 OK`** when the template was deleted: `{ "id": "tpl_...", "deleted": true }`. Asking again gives `404 template_not_found`.

- **Nothing else changes.** A draft or an email that was made from the template keeps its own copy of the words, so none of them changes.
- The approval is for this one template. An approval for another template does not work.
- A key in the approval mode `blocked` (D-100) cannot ask. It gets `409 approval_required`.
- The request says the name of the template. It has no words and no address.
- The activity log gets `template.deleted`, with the template ID.

**Errors.** `invalid_key`, `key_paused`, `missing_scope` (no `templates:write`, checked before the ID), `404 template_not_found` (also for a template of another account), `409 approval_required`, `429 key_limit_reached`, `internal_error`.

## `DELETE /v1/segments/{id}`

Deletes a segment (D-129). Scope: `segments:write`. **Deleting data needs a person to approve it first** (D-098). The first call saves the request and answers `202`. It deletes nothing. After a person approved it, **send the same call again** and the segment is deleted, once.

**Answer: `202 Accepted`** when a person has to approve: `{ "id": "seg_...", "approval": { "id": "apr_...", "status": "pending" } }`. A second call gives the same request.

**Answer: `200 OK`** when the segment was deleted: `{ "id": "seg_...", "deleted": true }`. Asking again gives `404 segment_not_found`.

- **A segment that a broadcast uses is kept.** The answer is `409 segment_in_use`, and no request is saved. A broadcast keeps the segment ID, and it is the record of whom it went to. If a broadcast starts to use the segment after the approval and before the delete, the call also answers `409 segment_in_use` and the approval stays good.
- No contact and no list changes.
- The approval is for this one segment. An approval for another segment does not work.
- A key in the approval mode `blocked` (D-100) cannot ask. It gets `409 approval_required`.
- The request says the name of the segment. It has no rule and no address.
- The activity log gets `segment.deleted`, with the segment ID.

**Errors.** `invalid_key`, `key_paused`, `missing_scope` (no `segments:write`, checked before the ID), `404 segment_not_found` (also for a segment of another account), `409 segment_in_use`, `409 approval_required`, `429 key_limit_reached`, `internal_error`.

## `POST /v1/broadcasts`

Makes a broadcast draft: one marketing email that is prepared now and sent to many people later. Scope: `broadcasts:write` (D-101). **A draft sends nothing and needs no approval.** A send needs a person to approve it first (see `POST /v1/broadcasts/{id}/request-send`).

**Body**

```json
{
  "name": "December news",
  "senderId": "snd_...",
  "subject": "What is new in December",
  "bodyText": "Hello. Here is the news.",
  "bodyHtml": "<p>Hello. Here is the news.</p>",
  "listId": "lst_...",
  "segmentId": "seg_..."
}
```

| Field | Meaning |
|---|---|
| `name` | Required. 1 to 100 characters. For people to tell broadcasts apart. It is not the subject. |
| `senderId` | Required. A sender of your account (`GET /v1/senders`). The domain does not have to be verified yet. |
| `subject` | Required, unless you send a `templateId`. 1 to 200 characters, on one line. |
| `bodyText` | Required, unless you send a `templateId`. The plain text version, 1 to 100,000 characters. |
| `bodyHtml` | Optional. The HTML version, 1 to 200,000 characters, or `null`. With a `templateId`, a value here replaces the HTML of the template, and `null` means no HTML. |
| `templateId` | Optional. A template of your account (D-125). The draft gets a **copy** of the subject and the words of the template, for each one that you do not send. A later change to the template does not change the draft. |
| `segmentId` | Optional. A segment of your account (`POST /v1/segments`), or `null` (D-126). The draft gets a **copy of the rule** of the segment. The broadcast then goes only to people who meet every condition of the rule, are on the list (if there is one), have a stored opt-in, and are not suppressed. A later change to the segment does not change the draft. |
| `scheduledFor` | Optional. When to send the draft (D-127): a time **with a zone**, such as `2026-12-23T09:00:00Z` or `2026-12-23T14:30:00+05:30`, that has not come yet. A time with no zone, a day that does not exist and a time that has passed give `400 invalid_broadcast` with the field `scheduledFor`. A draft with a time is not sent by `POST /v1/broadcasts/{id}/send`. A person approves it, a key arms it with `POST /v1/broadcasts/{id}/schedule`, and a timed job sends it at that time. |
| `listId` | Optional. A list of your account (`POST /v1/lists`), or `null`. The broadcast then goes only to the people on that list who have a stored opt-in and are not suppressed (D-103). Without a list, it goes to everyone with a stored opt-in. A list adds no consent. |

A name or a subject cannot have a line break, another control character or a character that changes the text direction. A body can have line breaks and tabs, and no other control character. The unsubscribe link and headers are added when the broadcast is sent. Do not add your own.

**Placeholders (D-125).** The subject, the text and the HTML can have placeholders such as `{{firstName|there}}`. The rules are with `POST /v1/templates`. A broadcast goes to many people, and some have no value, so **in a draft every placeholder needs a fallback**, except `{{email}}`. The draft keeps the placeholders. Each email is filled when it is sent, from the details of the one contact it goes to (`firstName`, `lastName`, `email` and the custom fields, D-124). `GET /v1/broadcasts/{id}/preview` shows the fallbacks and a made-up address.

**Safe to repeat.** Send an `Idempotency-Key` header (1 to 255 visible characters). The same key in the same account gives the first draft again.

**Answer: `201 Created`** for a new draft, or **`200 OK`** with `"created": false` for a repeat.

```json
{
  "id": "bct_...",
  "name": "December news",
  "senderId": "snd_...",
  "subject": "What is new in December",
  "listId": "lst_...",
  "segmentId": "seg_...",
  "scheduledFor": "2026-12-23T09:00:00.000Z",
  "scheduleApproved": false,
  "wordsDeleted": false,
  "status": "draft",
  "revision": 1,
  "createdAt": "2026-12-22T09:00:00.000Z",
  "updatedAt": "2026-12-22T09:00:00.000Z",
  "bodyText": "Hello. Here is the news.",
  "bodyHtml": "<p>Hello. Here is the news.</p>",
  "created": true
}
```

- `listId` is the list of the broadcast, or `null`. Every broadcast answer has it (D-103).
- `segmentId` is the segment of the broadcast, or `null`. Every broadcast answer has it (D-126). The rule that the draft copied is not shown. Read the segment to see its newest rule.
- `scheduledFor` is the send time of the draft in UTC, or `null`. `scheduleApproved` is `true` when a person approved this revision with its time and a key armed it (`POST /v1/broadcasts/{id}/schedule`). The draft then waits for its time, and its `status` is still `draft`. Every broadcast answer has both (D-127).
- `wordsDeleted` is `true` when the retention job wiped the words of a broadcast that ended (D-128). `bodyText` is then an empty text and `bodyHtml` is `null`. The name, the subject, the audience and the numbers stay. Only a broadcast that was sent, cancelled or discarded can lose its words, and never while one of its emails is still queued. Such a broadcast cannot be copied or previewed (`409 broadcast_words_deleted`). Every broadcast answer has this field.
- `status` is `draft`, or `discarded` for a draft that was dropped. A broadcast that was sent shows `sending`, `sent` or, when a key stopped it, `cancelled` (D-115).
- `revision` starts at 1 and grows with every change. An approval is for one revision.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `key_paused` | The key is paused. |
| 403 | `missing_scope` | The key has no `broadcasts:write` scope. This is checked before the body. |
| 400 | `invalid_request` | The body is not JSON, a field has the wrong type, a field is missing, a field that we do not know is in it, or the `Idempotency-Key` is not valid. The `field` names it. |
| 400 | `invalid_broadcast` | A name, subject, text or HTML that is empty, too long or has a character that is not allowed, a subject or text that is missing and not given by a template, or a placeholder with no fallback. The `field` names it. |
| 404 | `sender_not_found` | No sender with this ID in your account. A sender of another account gets the same answer. The `field` is `senderId`. |
| 404 | `list_not_found` | No list with this ID in your account. A list of another account gets the same answer. The `field` is `listId`. |
| 404 | `template_not_found` | No template with this ID in your account. The `field` is `templateId`. |
| 404 | `segment_not_found` | No segment with this ID in your account. A segment of another account gets the same answer. The `field` is `segmentId`. |
| 429 | `key_limit_reached` | The key used its daily limit (D-100). |
| 413 | `request_too_large` | The body is over the limit. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `GET, POST`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/broadcasts`

Lists the broadcasts of your account, newest first, one page at a time. Scope: `broadcasts:read` (D-101). The list shows no words: read one broadcast to see them. Reading is not written to the activity log.

**Query.** All fields are optional. A name we do not know is refused, and so is a name that comes twice.

| Field | Meaning |
|---|---|
| `limit` | How many in a page: a whole number from 1 to 100. The default is 20. |
| `cursor` | The `nextCursor` of the page before. Send it as it is. |
| `status` | `draft`, `discarded`, `sending`, `sent` or `cancelled` (D-115). Leave it out for all of them. |
| `senderId` | Only broadcasts of this sender (D-116). A sender ID has the form `snd_` and 24 characters. Any other shape is refused. A sender of another account, or one that does not exist, gives an empty page. |
| `listId` | Only broadcasts that go to this list (D-116). The same rules as `senderId`, with the form `lst_`. |
| `schedule` | Only broadcasts in this state of the send time (D-130): `none` (no send time), `needs_approval` (a draft with a time that no person approved yet) or `armed` (a draft with a time that a person approved, so the timed job sends it). `needs_approval` and `armed` match drafts only. Any other value is refused. |
| `since` | Only broadcasts made at or after this time (UTC, `2026-12-22T09:00:00Z`). |
| `until` | Only broadcasts made before this time. |

**Answer: `200 OK`.** `{ "data": [ ... ], "nextCursor": null }`. Each entry has `id`, `name`, `senderId`, `subject`, `listId`, `segmentId`, `scheduledFor`, `scheduleApproved`, `wordsDeleted`, `status`, `revision`, `createdAt` and `updatedAt`.

**Errors:** `401 invalid_key`, `403 key_paused`, `403 missing_scope` (no `broadcasts:read`), `400 invalid_request`, `400 invalid_limit`, `400 invalid_cursor`, `500 internal_error`.

## `GET /v1/broadcasts/{id}`

Reads one broadcast of your account, with its words. Scope: `broadcasts:read` (D-101).

**Answer: `200 OK`.** The same fields as `POST /v1/broadcasts`, without `created`.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `broadcasts:read` scope. This is checked before the ID. |
| 404 | `broadcast_not_found` | No broadcast with this ID in your account. A broadcast of another account, and an ID that cannot be one of ours, get the same answer. The `field` is `id`. |
| 404 | `not_found` | Another method that is not `PATCH` or `DELETE`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `PATCH /v1/broadcasts/{id}`

Changes a draft. Scope: `broadcasts:write` (D-101). Send only the fields to change: `name`, `senderId`, `subject`, `bodyText`, `bodyHtml` (`null` takes the HTML away) `listId` (`null` takes the list away, so the broadcast goes to everyone with a stored opt-in again) `segmentId` (`null` takes the segment away, and the same ID again takes the newest rule of that segment) and `scheduledFor` (`null` takes the send time away). A new list, a new segment rule or a new time makes a new revision, so a person has to approve again. **Any change to a draft that a key armed ends the arming** (`scheduleApproved` becomes `false`), because the approval was for the old revision. To stop a scheduled send, change the draft, send `scheduledFor: null`, or use `DELETE /v1/broadcasts/{id}/schedule`, which keeps the draft and the time. The values follow the same rules as `POST /v1/broadcasts`.

**Answer: `200 OK`.** The draft, as in `GET /v1/broadcasts/{id}`, plus `changed`. A change that makes a difference gives a new `revision` and `"changed": true`. A change that sets the same values writes nothing, keeps the revision and answers `"changed": false`.

**An edit needs a new approval.** An approval is for one revision. If a person approved revision 1 and you change the words, the new revision 2 has no approval, and you have to ask again.

**Errors.** The same as `POST /v1/broadcasts`, and:

| Status | Code | When |
|---|---|---|
| 404 | `broadcast_not_found` | No broadcast with this ID in your account. The `field` is `id`. |
| 409 | `broadcast_not_draft` | The broadcast was discarded. |
| 400 | `invalid_broadcast` | Also when no field is sent at all. |
| 404 | `list_not_found` | The `listId` is not a list of your account. The `field` is `listId`. |
| 404 | `segment_not_found` | The `segmentId` is not a segment of your account. The `field` is `segmentId`. |

## `DELETE /v1/broadcasts/{id}`

Discards a draft. Scope: `broadcasts:write` (D-101). The row stays with the status `discarded`, so the activity log and any approval still point at it. A discarded broadcast never sends and cannot change. Safe to repeat.

**Answer: `200 OK`.** The broadcast, plus `changed`. `changed` is `false` when it was already discarded.

**Errors:** `401 invalid_key`, `403 key_paused`, `403 missing_scope` (no `broadcasts:write`), `404 broadcast_not_found`, `429 key_limit_reached`, `500 internal_error`.

## `POST /v1/broadcasts/{id}/request-send`

Asks a person to approve sending a draft. Scope: `broadcasts:write` (D-101, D-098). **This route cannot send, and it cannot approve.** It saves a request of the kind `broadcast_send` for exactly this revision and answers `202 Accepted`. A person who is an owner or an admin decides, in the dashboard (not built yet). `POST /v1/broadcasts/{id}/send` uses this approval, once.

Before it saves a request, it checks that a person could approve something real:

- The broadcast is a draft.
- The domain of its sender is `verified`.
- At least one contact has a stored opt-in and is not suppressed. An unsubscribe, a bounce and a complaint all keep marketing away.
- If the draft has a send time, it has not passed. The text that the person reads names the time, so they approve a time and not only a text (D-127). A draft that is armed already (`scheduleApproved`) gets `409 broadcast_scheduled`.

**Answer: `202 Accepted`.**

```json
{
  "id": "bct_...",
  "revision": 1,
  "status": "draft",
  "recipients": 1204,
  "approval": { "id": "apr_...", "status": "pending" }
}
```

`recipients` is how many people qualify now. The real list is made when the broadcast is sent. Asking again for the same revision gives the same request. You can follow it with `GET /v1/approvals/{id}`.

A key whose `approvalMode` is `blocked` cannot ask (D-100): the answer is `409 approval_required` and no request is saved.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `key_paused` | The key is paused. |
| 403 | `missing_scope` | The key has no `broadcasts:write` scope. This is checked before the ID. |
| 404 | `broadcast_not_found` | No broadcast with this ID in your account. The `field` is `id`. |
| 409 | `broadcast_not_draft` | The broadcast was discarded, or it is already sending. |
| 403 | `sender_domain_not_verified` | The domain of the sender is not verified. Finish the domain setup, or change the sender. The `field` is `senderId`. |
| 409 | `broadcast_no_recipients` | Nobody has a stored opt-in and no suppression. |
| 409 | `approval_required` | The key is in the mode `blocked` and may not ask a person. |
| 409 | `broadcast_scheduled` | The draft is armed already: a person approved it and it waits for its time. |
| 400 | `invalid_broadcast` | The send time of the draft has passed. The `field` is `scheduledFor`. |
| 429 | `key_limit_reached` | The key used its daily limit (D-100). |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `POST /v1/broadcasts/{id}/send`

Sends a draft that a person approved. Scope: `broadcasts:send` (D-105). The request has **no body**: a body is not read, so it cannot change what is sent. The draft, its revision and the approval decide everything.

**A key can only send what a person approved for exactly this draft and this revision.** First the key asks with `POST /v1/broadcasts/{id}/request-send`. An owner or an admin approves it. Then the key calls this route. The approval is used once. If the draft is edited after the approval, it has a new revision and needs a new approval. An approval for another broadcast does not work. The scope is only the right to *call* this route, and it never replaces the approval.

**What it does.** In one transaction it:

1. Locks the draft, and checks that it is still a draft.
2. Checks that the domain of the sender is `verified`, and that the marketing stream is not paused. A pause of the transactional stream does not stop it.
3. Uses the approval (D-098).
4. Saves one queued email of the marketing stream for each contact with a stored opt-in and no suppression. With a list, only the people on the list (D-103). **If the setting `MARKETING_CEILING_PER_MONTH` is set, a person who already got that many marketing emails this calendar month (UTC) is left out** (D-131, see below).
5. Sets the status of the broadcast to `sending`, and writes the activity log.

If anything fails, nothing is kept and the approval is free again. After the transaction, the door puts the saved emails on the marketing queue in batches of 100, and answers. **This route never calls SES and never waits for it.**

**Answer: `202 Accepted`.**

```json
{
  "id": "bct_...",
  "revision": 1,
  "status": "sending",
  "recipients": 1204,
  "skippedByCeiling": 0,
  "queued": true
}
```

- `recipients` is how many emails were saved. It is the number that was found at the moment of the send, so it can differ from the number that the person saw when they approved.
- `skippedByCeiling` is how many people with a stored opt-in were left out because each had got the most marketing emails that one person may get this month (D-131). It is `0` when there is no ceiling. The number that a person saw when they approved does not take the ceiling into account, so it can be higher than `recipients`.
- `queued` is `false` when the emails were saved but the queue did not take them. The emails stay saved. Do not call this route again: the approval is used, and the answer would be `409 broadcast_not_draft`. A later piece re-queues emails that nobody picked up (D-106).
- The delivery of these emails to SES is a later piece (D-106). Until then they stay `queued`.

**The marketing ceiling (D-131).** The most marketing emails that one person gets in a calendar month (UTC). The number is the setting `MARKETING_CEILING_PER_MONTH` (the plan is 30). It is optional: without it there is no ceiling. It counts the marketing emails that were saved for the person this month, from the send records: queued, sent, delivered, bounced and complained, and not an email that failed before it left. **It never counts a transactional email and never holds one.** The same rule applies to a send with a time (D-127), with the month of the moment the job runs. If every person is over the ceiling, the answer is `409 broadcast_no_recipients`, and the approval is free again. A bad value in the setting answers `500 server_misconfigured` before the approval is used.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `key_paused` | The key is paused. |
| 403 | `missing_scope` | The key has no `broadcasts:send` scope. This is checked before the ID. |
| 404 | `broadcast_not_found` | No broadcast with this ID in your account. The `field` is `id`. |
| 409 | `broadcast_not_draft` | The broadcast was discarded, or it is already sending. |
| 409 | `approval_required` | No person approved this draft and this revision, the approval is still pending, it was rejected, or it was used. A key in the mode `blocked` also gets this. |
| 403 | `sender_domain_not_verified` | The domain of the sender is not verified. The `field` is `senderId`. |
| 409 | `stream_paused` | The marketing stream is paused. A person lifts the pause. |
| 409 | `broadcast_no_recipients` | Nobody has a stored opt-in and no suppression now, or everyone who has is over the marketing ceiling this month (the message says which). The approval is not used. |
| 500 | `server_misconfigured` | The setting `MARKETING_CEILING_PER_MONTH` is not a whole number above 0. The approval is not used. |
| 409 | `broadcast_scheduled` | The draft has a send time (D-127). A person approved it for that time, so a call cannot send it now. Use `POST /v1/broadcasts/{id}/schedule`, or take the time away with `PATCH` and `scheduledFor: null`. The approval is not used. |
| 429 | `key_limit_reached` | The key used its daily limit (D-100). |

## `POST /v1/broadcasts/{id}/duplicate`

Copies a broadcast into a new draft (D-116). Scope: `broadcasts:write`. There is no body. The copy has the same sender, subject, text, HTML and list. Its name is the old name and ` (copy)`, cut so that it fits the limit of 100 characters. It is a plain draft with `revision` 1.

- **The source can have any status.** A broadcast that was sent, cancelled or discarded can be made again. The source does not change.
- **The copy is not approved.** An approval of the source does not cover it. To send it, ask for approval for the copy as for any draft. Nothing is sent, and no email is made.
- It counts as one change for the daily limit of the key (D-100). A key in the mode `blocked` may copy, because a draft sends nothing.
- **Safe to repeat** with an `Idempotency-Key` header: the same key gives the first copy.
- The activity log gets `broadcast.duplicated`, with the key as the actor and the ID of the new draft as the target. It never holds a word of the broadcast.

**Answer: `201 Created`** for a new copy, or **`200 OK`** for a repeat with the same key. The body is the new draft with all its fields, as for `GET /v1/broadcasts/{id}`, plus `"created": true` or `false`.

**Errors**

| Status | Code | When |
|---|---|---|
| 400 | `invalid_request` | The `Idempotency-Key` has a space or is longer than 255 characters. The `field` is `Idempotency-Key`. |
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `broadcasts:write` scope. This is checked before the ID. |
| 404 | `broadcast_not_found` | No broadcast with this ID in your account. A broadcast of another account, and an ID that cannot be one of ours, get the same answer. The `field` is `id`. |
| 409 | `broadcast_words_deleted` | The retention job wiped the words of the source (D-128), so there is nothing to copy. Write a new draft. The `field` is `id`. |
| 429 | `key_limit_reached` | The key used its daily limit (D-100). |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/broadcasts/{id}/preview`

Shows how a broadcast will read (D-116). Scope: `broadcasts:read`. It only reads: it sends nothing, saves nothing, makes no approval and is not written to the activity log. A broadcast of any status can be previewed.

**Answer: `200 OK`.**

```json
{
  "id": "bct_...",
  "status": "draft",
  "revision": 2,
  "from": { "name": "Example News", "address": "news@example.com" },
  "subject": "What is new in December",
  "text": "Hello. Here is the news.",
  "html": "<p>Hello.</p>",
  "footer": {
    "text": "--\nYou get this email because you agreed to hear from the sender.\nUnsubscribe: [unsubscribe link]\n",
    "html": "<div style=\"...\">...<a href=\"[unsubscribe link]\">Unsubscribe</a>...</div>"
  },
  "senderDomainVerified": true,
  "problems": []
}
```

- `from` is the sender of the broadcast. `html` is `null` when the draft has only text.
- `footer` is what every email of the send gets at its end (D-120): a line about why the person gets the email, and the unsubscribe link. In the preview the link is the placeholder `[unsubscribe link]`, because each email gets its own. `footer.html` is `null` when the broadcast has no HTML. `text` and `html` above are the words as saved, **without** the footer.
- `senderDomainVerified` is `false` when the domain of the sender is not verified. A send needs it to be, so fix this before you ask for approval.
- `problems` is empty when the email can be built. If not, each entry has a `code` (for example `invalid_subject`), a `field` and a fixed `message`. The message never holds a word of the email. Fix the field and read the preview again.
- **The real unsubscribe link is not in the preview.** Every marketing email gets its own one-click unsubscribe link, the two `List-Unsubscribe` headers and the visible footer when it is sent. The link depends on the address of each reader, so no one link can stand for them.

**Errors:** `401 invalid_key`, `403 missing_scope` (no `broadcasts:read`, checked before the ID), `404 broadcast_not_found` (the same rules as above), `409 broadcast_words_deleted` (the words of the broadcast were wiped by the retention job, D-128), `500 internal_error`.

## `POST /v1/broadcasts/{id}/schedule`

Arms a draft that has a send time (D-127). Scope: `broadcasts:send`. The request has **no body**. A key in the mode `blocked` cannot call it.

**A key can only arm what a person approved for exactly this draft, this revision and so this time.** First the key sets `scheduledFor` on the draft. Then it asks with `POST /v1/broadcasts/{id}/request-send`, and the request names the time. An owner or an admin approves it. Then the key calls this route, and the approval is **used here, once**, the same way `POST /v1/broadcasts/{id}/send` uses it. If the draft is edited after the approval, it has a new revision and needs a new approval.

**What it does.** In one transaction it locks the draft, checks that it is a draft with a time that has not passed and that the domain of the sender is `verified`, uses the approval, and marks the draft as armed. **It saves no email, it queues nothing and it never calls SES.** The draft stays a `draft`, and `scheduleApproved` is `true`.

**What happens at the time.** A timed job (it runs every five minutes, and it is off until `SCHEDULED_SEND_MAX_LATE_HOURS` is set) finds each armed draft whose time has come. It checks again that the draft is still a draft and still armed, that the domain is `verified` and that the marketing stream is not paused. Then it does what a send does: it saves one queued marketing email for each person who has a stored opt-in and no suppression **at that moment**, so a person who unsubscribed after the approval is not reached. The status becomes `sending`, and the activity log gets `broadcast.send_started` with the actor `system`. If the domain is not verified, marketing is paused, or nobody is left (also when everyone left is over the marketing ceiling, D-131), the job waits and tries again at the next run. The same ceiling setting applies: people who got the most emails this month are left out. If the draft is later than the limit, it is **not sent**: the arming ends, the activity log gets `broadcast.schedule_lapsed`, and a person has to approve again. A pause of the transactional stream does not matter, and transactional mail never waits for a scheduled send.

**Answer: `202 Accepted`** when it was armed now, `200 OK` when it was armed already (the call is safe to repeat and uses no second approval).

```json
{
  "id": "bct_...",
  "revision": 1,
  "scheduledFor": "2026-12-23T09:00:00.000Z",
  "changed": true
}
```

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `key_paused` | The key is paused. |
| 403 | `missing_scope` | The key has no `broadcasts:send` scope. This is checked before the ID. |
| 404 | `broadcast_not_found` | No broadcast with this ID in your account. The `field` is `id`. |
| 409 | `broadcast_not_draft` | The broadcast was discarded, or it is already sending. |
| 400 | `invalid_broadcast` | The draft has no send time, or its time has passed. The `field` is `scheduledFor`. The approval is not used. |
| 403 | `sender_domain_not_verified` | The domain of the sender is not verified. The `field` is `senderId`. The approval is not used. |
| 409 | `approval_required` | No person approved this draft and this revision (so this time), the approval is still pending, it was rejected, or it was used. A key in the mode `blocked` also gets this. |
| 429 | `key_limit_reached` | The key used its daily limit (D-100). |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `DELETE /v1/broadcasts/{id}/schedule`

Pulls back an approved send time (D-130). Scope: `broadcasts:write`. A draft that a key armed with `POST /v1/broadcasts/{id}/schedule` goes back to a draft that has a send time and no approval. The timed job will not send it. **It sends nothing, uses no approval and asks for none:** stopping a send is the safe direction, so a key in the approval mode `blocked` may call it.

**Answer: `200 OK`.** The draft, as `PATCH /v1/broadcasts/{id}` answers it, with `changed`. `scheduleApproved` is `false`, and the time, the words and the audience are as they were. The `revision` is one higher, so the old approval can never be used again. To send at that time after all, ask a person to approve again (`POST /v1/broadcasts/{id}/request-send`), then arm it again.

- **Safe to repeat.** A draft that is not armed answers `changed: false`, and nothing is written.
- **It is safe against the timed job.** Both lock the draft. If the job started the draft first, this call answers `409 broadcast_not_draft`. If this call came first, the job finds a draft that is not armed and leaves it.
- A broadcast that is sending, sent, cancelled or discarded answers `409 broadcast_not_draft`.
- The activity log gets `broadcast.schedule_ended`, with the broadcast ID. It is the same entry as when an edit ends the arming.

**Errors.** `invalid_key`, `key_paused`, `missing_scope` (no `broadcasts:write`, checked before the ID), `404 broadcast_not_found` (also for another account), `409 broadcast_not_draft`, `429 key_limit_reached`, `internal_error`.

## `POST /v1/broadcasts/{id}/cancel`

Stops a broadcast that is sending (D-115). Scope: `broadcasts:write`. There is no body. **Stopping is the safe direction**: it sends, releases and approves nothing, so it needs no person to approve it. A key in the mode `blocked`, and a key that reached its daily limit (D-100), may still stop a broadcast.

**Answer: `200 OK`.** `{ "id": "bct_...", "status": "cancelled", "changed": true, "cancelledEmails": 42 }`.

- **The emails that are still waiting fail** with the code `broadcast_cancelled`. They show in the results of the broadcast as `failed`. `cancelledEmails` is how many this call stopped.
- **An email that a worker already took is not touched.** SES may have it already, so it finishes as it would have. Stopping it could make it go twice, or hide an email that went. Because of this, a few emails can still go out right after the call.
- The broadcast becomes `cancelled` and stays so. It cannot be sent again, discarded or changed. Make a new draft.
- A later job for an email of this broadcast fails the email with `broadcast_cancelled` and sends nothing, also when the email was held and comes back after the cancel.
- **Transactional mail is never touched.** Only marketing emails of this one broadcast change.
- It is safe to repeat. A broadcast that is cancelled already answers `changed: false` and `cancelledEmails: 0`, and writes nothing.
- The activity log gets `broadcast.cancelled`, with the key as the actor and the broadcast ID as the target. It never holds an address.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `broadcasts:write` scope. This is checked before the ID. |
| 404 | `broadcast_not_found` | No broadcast with this ID in your account. A broadcast of another account, and an ID that cannot be one of ours, get the same answer. The `field` is `id`. |
| 409 | `broadcast_not_sending` | The broadcast is a draft, was discarded or is `sent` already. A draft can be discarded with `DELETE /v1/broadcasts/{id}`. The `field` is `id`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/broadcasts/{id}/results`

Shows what happened to the emails of one broadcast. Scope: `broadcasts:read` (D-107). It only reads. It sends nothing, changes nothing and is not written to the activity log.

**Answer: `200 OK`.**

```json
{
  "id": "bct_...",
  "status": "sent",
  "recipients": 1200,
  "counts": {
    "queued": 0,
    "sent": 40,
    "delivered": 1100,
    "bounced": 20,
    "complained": 2,
    "failed": 38
  },
  "failures": [
    { "code": "recipient_suppressed", "count": 30 },
    { "code": "recipient_not_subscribed", "count": 8 }
  ],
  "engagement": {
    "opened": 410,
    "clicked": 95,
    "likelyMachineOpened": 230,
    "likelyMachineClicked": 12
  }
}
```

- `recipients` is every email that the send saved. It is the sum of the six counts. A draft has `0`.
- `queued`: not handed to SES yet. `sent`: SES took the email and nothing more is known yet. `delivered`, `bounced` and `complained` come from the news that SES sends back (D-037). `failed`: we did not send it. The counts move as news arrives, so read the route again later.
- `failures` lists why the failed emails failed, the most common first. A code never holds an address or a word of the email.
- `engagement` says what people did with the emails (D-142). Each number counts **emails**, not events: an email that was opened five times counts once. `opened` and `clicked` count emails with at least one open or click that looks like a person. `likelyMachineOpened` and `likelyMachineClicked` count emails with at least one that looks like a program, such as a link scanner or a mail privacy proxy (D-136). A program never counts in `opened` or `clicked`, and nothing bills or acts on it. An email that has both kinds counts in both. All four are `0` when tracking is off (`TRACKING_ENABLED`) or nobody opened or clicked anything. The field is new. A program that does not know it can ignore it.
- **`status` `sent` does not mean that every email arrived.** The broadcast turns from `sending` to `sent` when no email of it is still `queued`: each one was handed to SES, or it failed. A later bounce or complaint changes the email and the counts, and never the status of the broadcast. A broadcast whose emails are held, for example by a pause of the marketing stream, stays `sending`.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `broadcasts:read` scope. This is checked before the ID. |
| 404 | `broadcast_not_found` | No broadcast with this ID in your account. A broadcast of another account, and an ID that cannot be one of ours, get the same answer. The `field` is `id`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `POST /v1/lists`

Makes a list (D-103). Scope: `lists:write`. A list is a name for a group of contacts. **A list holds no consent.** A person on a list gets marketing mail only when they have a stored opt-in and are not suppressed, as without a list. Putting someone on a list never changes their status.

**Body.** `{ "name": "Customers" }`. The name is 1 to 100 characters, with no control character and no character that changes the text direction. Spaces at the start and the end are cut off. A field that is not in this list is refused.

**Safe to repeat.** A name is unique in your account, in any case: "Customers" and "customers" are the same list. If a list with this name is there, you get it back with `"created": false`.

**Answer: `201 Created`** for a new list, or **`200 OK`** with `"created": false`.

```json
{
  "id": "lst_...",
  "name": "Customers",
  "memberCount": 0,
  "createdAt": "2026-12-29T09:00:00.000Z",
  "updatedAt": "2026-12-29T09:00:00.000Z",
  "created": true
}
```

The activity log gets `list.created` for a new list, and nothing for a repeat.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `key_paused` | The key is paused. |
| 403 | `missing_scope` | The key has no `lists:write` scope. This is checked before the body. |
| 400 | `invalid_request` | The body is not JSON, `name` is missing or not text, or a field that we do not know is in it. |
| 400 | `invalid_list` | The name is empty, too long or has a character that is not allowed. The `field` is `name`. |
| 429 | `key_limit_reached` | The key used its daily limit (D-100). Every list change counts. |
| 413 | `request_too_large` | The body is over the limit. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `GET, POST`. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `GET /v1/lists`

Lists the lists of your account, newest first, one page at a time. Scope: `lists:read` (D-103). A key without it gets `403 missing_scope`.

**Query.** All fields are optional. A name we do not know is refused.

| Field | Meaning |
|---|---|
| `limit` | How many lists in a page: a whole number from 1 to 100. The default is 20. |
| `cursor` | The `nextCursor` of the page before. Send it as it is. |
| `since` | Only lists made at or after this time (UTC, as for `GET /v1/contacts`). |
| `until` | Only lists made before this time. |

**Answer: `200 OK`.** `{ "data": [ ...lists ], "nextCursor": "..." | null }`. Each list has `id`, `name`, `memberCount`, `createdAt` and `updatedAt`. `memberCount` is how many contacts are on it now.

**Errors.** `invalid_key`, `key_paused`, `missing_scope` (no `lists:read`), `invalid_request` (a bad query), `invalid_limit`, `invalid_cursor`, `internal_error`. The same as the other lists.

## `GET /v1/lists/{id}`

Reads one list (D-103). Scope: `lists:read`. The answer is one list, as in the page above. A list of another account, an ID that cannot be one of ours and an unknown ID all give `404 list_not_found` (the `field` is `id`).

## `PATCH /v1/lists/{id}`

Renames a list (D-103). Scope: `lists:write`. **Body.** `{ "name": "Clients" }`, with the same rules as `POST /v1/lists`.

**Answer: `200 OK`.** The list, plus `changed`. The same name writes nothing and answers `"changed": false`. A change of case counts as a change. The activity log gets `list.renamed`.

**Errors.** As for `POST /v1/lists`, and `404 list_not_found`, and `409 list_name_taken` (another list of your account has this name, in any case; the `field` is `name`).

## `DELETE /v1/lists/{id}`

Deletes a list (D-103). Scope: `lists:write`. **Deleting data needs a person to approve it first** (D-098). The first call saves the request and answers `202`. It deletes nothing. After a person approved it, **send the same call again** and the list is deleted, once.

**Answer: `202 Accepted`** when a person has to approve: `{ "id": "lst_...", "approval": { "id": "apr_...", "status": "pending" } }`. A second call gives the same request.

**Answer: `200 OK`** when the list was deleted: `{ "id": "lst_...", "deleted": true }`. Asking again gives `404 list_not_found`.

- **The contacts stay.** Only the list and its links to contacts are deleted. No consent and no suppression changes.
- **A list that a broadcast uses is kept.** The answer is `409 list_in_use`, and no request is saved. Change or discard the broadcast first. If a broadcast starts to use the list after the approval and before the delete, the call also answers `409 list_in_use` and the approval stays good.
- The approval is for this one list. An approval for another list does not work.
- A key in the approval mode `blocked` (D-100) cannot ask. It gets `409 approval_required`.
- The request says the name of the list and how many links it has. It has no address.
- The activity log gets `list.deleted`.

**Errors.** `invalid_key`, `key_paused`, `missing_scope` (no `lists:write`, checked before the ID), `404 list_not_found`, `409 list_in_use`, `409 approval_required`, `429 key_limit_reached`, `internal_error`.

## `POST /v1/lists/{id}/contacts`

Puts contacts on a list, by contact ID (D-103). Scope: `lists:write`. The contacts must already exist (`POST /v1/contacts` or `POST /v1/contacts/import`). **It never changes a status and never records consent.**

**Body.** `{ "contactIds": ["ctc_...", "ctc_..."] }`. 1 to 1,000 IDs. A bigger group has to be split into more than one call. The same ID twice counts once.

**Answer: `200 OK`.** `{ "added": 2, "existing": 1 }`. `added` is the contacts that are new on the list. `existing` is the ones that were on it already. It is safe to repeat. The activity log gets one `list.contacts_added` for the call, and none when nobody was added. It holds the list ID and never an address.

**All or nothing.** If one ID is not a contact of your account, the whole call is refused and nobody is added. The answer is `404 contact_not_found`, and the `field` says the place of the first bad ID, such as `contactIds.1`. A contact of another account gets the same answer as one that does not exist.

**Errors.** `invalid_key`, `key_paused`, `missing_scope` (no `lists:write`), `invalid_request` (a bad body), `400 invalid_list_members` (no IDs, or more than 1,000; the `field` is `contactIds`), `404 list_not_found`, `404 contact_not_found`, `413 request_too_large`, `429 key_limit_reached`, `internal_error`.

## `GET /v1/lists/{id}/contacts`

Lists the contacts on one list, the newest link first, one page at a time (D-103). It shows addresses, so it needs **both** scopes: `lists:read` and `contacts:read`. A key with only one gets `403 missing_scope`.

**Query.** `limit` (1 to 100, default 20) and `cursor`, as for `GET /v1/lists`. There are no time filters.

**Answer: `200 OK`.** `{ "data": [ { "id": "ctc_...", "email": "ada@example.org", "subscriptionStatus": "subscribed" } ], "nextCursor": null }`.

**Errors.** As for `GET /v1/lists`, and `404 list_not_found`.

## `DELETE /v1/lists/{id}/contacts/{contactId}`

Takes one contact off a list (D-103). Scope: `lists:write`. The contact stays, and so does its status. It needs no approval, because nothing is lost: the contact can be put back.

**Answer: `200 OK`.** `{ "removed": true }`, or `{ "removed": false }` when the contact was not on the list. It is safe to repeat. The activity log gets `list.contact_removed` only when a link was removed.

**Errors.** `invalid_key`, `key_paused`, `missing_scope` (no `lists:write`), `404 list_not_found`, `404 contact_not_found` (a contact ID that cannot be one of ours; the `field` is `contactId`), `429 key_limit_reached`, `internal_error`.

## `POST /v1/contacts/import`

Adds many contacts in one call (D-102). Scope: `contacts:write`. Marking the people as opted in needs a second scope, `contacts:subscribe`. **An import of more than 1,000 different addresses needs a person to approve it first** (D-098). Up to 1,000 run at once.

**Body** (JSON object). A field that is not in this list is refused.

| Field | Type | Notes |
|---|---|---|
| `contacts` | array | Required. 1 to 10,000 objects, each with an `email` and, if you like, `firstName`, `lastName` and `attributes` (D-124, the rules are with `PATCH /v1/contacts/{id}`). The details are saved for a contact that is new. **A contact that you already have is not changed by an import.** Change it with `PATCH`. If an address comes twice, its first row counts. A bigger list has to be split into more than one import. The size of the body can make the limit lower: the answer is `413 request_too_large`. |
| `subscribe` | boolean | `true` records that all of these people agreed to marketing mail. It needs the `contacts:subscribe` scope and a `consentNote`. `false` or missing leaves the status as it is. This route never unsubscribes. |
| `consentNote` | string | How the people agreed, in 1 to 500 characters. One note for the whole import. Required with `subscribe: true`. Refused without it. |
| `listId` | string | Also puts every contact of the import on this list of your account (D-103). It needs the `lists:write` scope. A suppressed address that `subscribe` skips is not put on it. It changes no consent. |

Every address is checked before anything is saved. One address that is not valid refuses the whole import, and nothing is imported. The same address twice (in any case, with spaces around it) counts once.

**Answer: `200 OK`** when the import ran.

```json
{ "status": "imported", "total": 3, "created": 2, "existing": 1, "subscribed": 2, "skippedSuppressed": 0, "addedToList": 3 }
```

| Field | Meaning |
|---|---|
| `total` | How many different addresses were in the list. |
| `created` | New contacts. They start as `never_subscribed`. |
| `existing` | Addresses that were already contacts. Their data is not changed, except that `subscribe` marks them as opted in. |
| `subscribed` | Contacts that were marked as opted in now. Each one has its own consent record, with the source `import` and your note. A contact that was already subscribed is not counted and gets no second record. |
| `skippedSuppressed` | With `subscribe: true`: suppressed addresses that were left out. Nothing re-adds a suppressed address. They are not added as contacts. |
| `addedToList` | With `listId`: how many contacts are new on the list. A contact that was on it already is not counted. It is always 0 without a list. |

**Answer: `202 Accepted`** when a person has to approve first. **Nothing is imported.**

```json
{ "status": "approval_pending", "total": 1500, "approval": { "id": "apr_...", "status": "pending" } }
```

A person who is an owner or an admin decides, in the dashboard (not built yet). You can follow the request with `GET /v1/approvals/{id}`. After the approval, **send the same call again** (the same addresses and the same `subscribe` and `consentNote`) and it imports and answers `200`. The list itself is not saved. The approval is for a fingerprint of the list, so the order of the rows and the case of the addresses do not matter, and a list that differs by one address, or by one name or field, needs a new approval. The `listId` is part of the fingerprint: an approval for an import into one list does not work for an import into another list, or into none. An approval works once. If the first call ran again after an import, it asks again.

- It is safe to repeat. A second call creates nothing new.
- A key in the approval mode `blocked` (D-100) cannot ask. It gets `409 approval_required` and no request is saved.
- The activity log gets one entry, `contact.imported`, for the whole import. It holds IDs and never an address.
- It does not read an `Idempotency-Key`.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `key_paused` | The key is paused. |
| 403 | `missing_scope` | The key has no `contacts:write` scope, or `subscribe` is `true` and it has no `contacts:subscribe` scope, or a `listId` is sent and it has no `lists:write` scope. The first two are checked before the body. |
| 404 | `list_not_found` | The `listId` is not a list of your account. Nothing was imported. The `field` is `listId`. |
| 400 | `invalid_request` | The body is not JSON, a field has the wrong type, `contacts` is missing, or a field that we do not know is in it. |
| 400 | `invalid_import` | The list is empty or has more than 10,000 contacts. The `field` is `contacts`. |
| 400 | `invalid_email` | An address is not valid. The `field` names its place, such as `contacts.2.email`. Nothing was imported. |
| 400 | `invalid_note` | `subscribe` is `true` and the note is missing or longer than 500 characters, or a note comes without `subscribe`. |
| 400 | `invalid_name` | A name is not valid. The `field` names its place, such as `contacts.2.firstName`. Nothing was imported. |
| 400 | `invalid_attributes` | A field name or a value is not valid, or a row has more than 20 fields. The `field` names its place, such as `contacts.2.attributes.plan`. Nothing was imported. |
| 409 | `approval_required` | The list needs a person, and the key is in the mode `blocked`. |
| 429 | `key_limit_reached` | The key used its daily limit (D-100). |
| 413 | `request_too_large` | The body is over the limit. |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `POST /v1/contacts/{id}/unsubscribe`

Unsubscribes one contact on request (D-108). Scope: `contacts:write`. Use it when your own system got the request, for example from a reply or a support ticket. It has no body.

**Answer:** `201 Created` when the unsubscribe is new, `200 OK` when the contact was already blocked. The body is the suppression, the same shape as `GET /v1/suppressions/{id}`.

```json
{
  "id": "sup_...",
  "email": "person@example.org",
  "reason": "unsubscribe",
  "scope": "marketing",
  "createdAt": "2026-12-29T09:00:00.000Z"
}
```

- **It stops marketing only.** Transactional mail still goes. A person who wants no mail at all needs `POST /v1/suppressions`.
- The contact turns `unsubscribed`. A person who unsubscribed can still be a contact. Nothing re-subscribes them: a contact that is suppressed cannot be subscribed again (D-016).
- **It never widens a block.** A contact whose address is already blocked for all mail (a bounce, a complaint or a manual block) stays blocked for all mail, and the answer is `200` with that suppression.
- It is safe to repeat, so it does not read an `Idempotency-Key`.
- The activity log gets `address.suppressed` and `contact.unsubscribed`, with the key as the actor and IDs as the targets. It never holds the address.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `contacts:write` scope. This is checked before the ID. |
| 404 | `contact_not_found` | No contact with this ID in your account. A contact of another account, and an ID that cannot be one of ours, get the same answer. The `field` is `id`. |
| 429 | `key_limit_reached` | The key reached its limit of changes for today (D-100). |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `POST /v1/contacts/unsubscribe`

Unsubscribes many contacts in one call (D-111). Scope: `contacts:write`. It is the same as `POST /v1/contacts/{id}/unsubscribe`, for 1 to 500 contacts.

**Request**

```json
{ "contactIds": ["ctc_...", "ctc_..."] }
```

**Answer:** `200 OK`

```json
{ "total": 2, "created": 2, "alreadyBlocked": 0 }
```

- `total` is how many different contacts the call had. The same ID twice counts once. `created` is how many are unsubscribed now. `alreadyBlocked` is how many were blocked before.
- **It stops marketing only.** Transactional mail still goes. It never widens a block: a contact that is blocked for all mail stays blocked for all mail.
- **All IDs are checked first.** An ID that is not a contact of your account refuses the whole call with `404 contact_not_found`, says its position, and changes nothing. A contact of another account, and an ID that cannot be one of ours, get the same answer.
- It is safe to repeat, in the same way as `POST /v1/suppressions/import`, so it does not read an `Idempotency-Key`.
- The activity log gets `address.suppressed` and `contact.unsubscribed` for each new unsubscribe. It never holds an address.
- The daily limit of a key (D-100) is checked once, when the call starts.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `contacts:write` scope. This is checked before the list. |
| 400 | `invalid_request` | The body is not JSON, is not an object, has no `contactIds`, has a `contactIds` that is not a list of text, or has a field that we do not know. |
| 400 | `invalid_import` | The list is empty or has more than 500 IDs. The `field` is `contactIds`. |
| 404 | `contact_not_found` | An ID is not one of your contacts. The `field` is `contactIds.N`, with the position N (the first is 0). |
| 413 | `request_too_large` | The body is too big. |
| 429 | `key_limit_reached` | The key reached its limit of changes for today (D-100). |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `DELETE /v1/contacts/{id}`

Deletes a contact (D-102). Scope: `contacts:delete`. **Deleting data needs a person to approve it first** (D-098). The first call saves the request and answers `202`. It deletes nothing. After a person approved it, **send the same call again** and the contact is deleted, once.

**Answer: `202 Accepted`** when a person has to approve.

```json
{ "id": "ctc_...", "approval": { "id": "apr_...", "status": "pending" } }
```

**Answer: `200 OK`** when the contact was deleted: `{ "id": "ctc_...", "deleted": true }`. Asking again after that gives `404 contact_not_found`.

**What can be deleted.** Only a contact that has **no emails and no stored opt-in**, such as one that a wrong import made. Those rows are the record of what we sent and who agreed, so a contact that has them is kept: the answer is `409 contact_has_history`, and no request is saved. To stop mailing such a person, suppress the address instead. **A suppression is never removed** by a delete: a deleted address stays blocked.

- The approval is for this one contact. An approval for another contact does not work.
- If an email or an opt-in appears after the approval and before the delete, the call answers `409 contact_has_history` and the approval stays good.
- A key in the approval mode `blocked` (D-100) cannot ask. It gets `409 approval_required`.
- The activity log gets `contact.deleted`, with the ID and never the address.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `key_paused` | The key is paused. |
| 403 | `missing_scope` | The key has no `contacts:delete` scope. This is checked before the ID. |
| 404 | `contact_not_found` | No contact with this ID in your account. A contact of another account, and an ID that cannot be one of ours, get the same answer. The `field` is `id`. |
| 409 | `contact_has_history` | The contact has emails or a stored opt-in. |
| 409 | `approval_required` | The key is in the mode `blocked` and may not ask a person. |
| 429 | `key_limit_reached` | The key used its daily limit (D-100). |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `POST /v1/contacts/{id}/merge`

Merges one contact into another (D-133). `{id}` is the contact that **goes away**. The `into` field in the body is the contact that **stays**. Scopes: **both** `contacts:write` and `contacts:delete`, because one contact is erased. **A merge needs a person to approve it first** (D-098, the kind is `merge_data`). The first call saves the request and answers `202`. It changes nothing. After a person approved it, **send the same call again** and the contacts are merged, once.

**Body** (JSON object). A field that is not in this list is refused.

| Field | Type | Notes |
|---|---|---|
| `into` | string | Required. The ID of the contact that stays. It must be a different contact of your account. |

**Answer: `202 Accepted`** when a person has to approve.

```json
{ "id": "ctc_...", "into": "ctc_...", "approval": { "id": "apr_...", "status": "pending" } }
```

**Answer: `200 OK`** when they were merged.

```json
{ "id": "ctc_...", "into": "ctc_...", "merged": true, "listsMoved": 2, "detailsFilled": true }
```

`listsMoved` is how many lists the kept contact joined. A list that both were on is not counted. `detailsFilled` is `true` when the kept contact got a name or a field. Asking again after that gives `404 contact_not_found`.

**What the merge does**
- The kept contact **joins the lists** of the contact that goes.
- The kept contact gets the **first name, the last name and the fields** that it does not have. **The kept contact always wins**: a value that it has is never replaced. The activity log gets `contact.updated` for it when something was filled.
- The contact that goes is **deleted**, with its list links.
- The **subscription status of the kept contact is never changed.**
- **A suppression is never touched.** The address that went stays blocked, as after a delete.

**What can be merged.** The contact that goes must have **no emails and no stored opt-in**, as for a delete. A stored opt-in is for one address. Moving it to another address would let us email a person who never agreed. So a contact that has emails or an opt-in is kept: the answer is `409 contact_has_history`, and no request is saved. The contact that stays may have any history.

- The approval is for this one pair, in this direction. An approval to merge A into B does not work for A into C, or for B into A. An approval to delete A does not work either.
- If an email or an opt-in appears after the approval and before the merge, the call answers `409 contact_has_history` and the approval stays good.
- If the merged contact would have more than 20 fields, the call answers `400 invalid_attributes` before it asks anyone. Two contacts with the same field name count it once.
- A key in the approval mode `blocked` (D-100) cannot ask. It gets `409 approval_required`.
- The activity log gets `contact.merged` (with the ID of the kept contact) and `contact.merged_away` (with the ID of the contact that went), and never an address or a name.

**Errors**

| Status | Code | When |
|---|---|---|
| 400 | `invalid_request` | The body is not a JSON object with `into` as a string. |
| 400 | `invalid_merge` | `into` is the same contact as `{id}`. The `field` is `into`. |
| 400 | `invalid_attributes` | The merged contact would have more than 20 fields. The `field` is `into`. |
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `key_paused` | The key is paused. |
| 403 | `missing_scope` | The key lacks `contacts:write` or `contacts:delete`. The message names the missing one. This is checked before the ID and the body. |
| 404 | `contact_not_found` | No contact with this ID in your account. The `field` is `id` for the contact that goes, and `into` for the contact that stays. A contact of another account, and an ID that cannot be one of ours, get the same answer. |
| 405 | `method_not_allowed` | The route takes `POST` only. |
| 409 | `contact_has_history` | The contact that goes has emails or a stored opt-in. |
| 409 | `approval_required` | The key is in the mode `blocked` and may not ask a person. |
| 413 | `request_too_large` | The body is too big. |
| 429 | `key_limit_reached` | The key used its daily limit (D-100). |
| 500 | `internal_error`, `server_misconfigured` | Our fault. |

## `POST /v1/contacts`

Adds a contact, or finds the one you already have (D-056). Scope: `contacts:write`. Recording that a person agreed to marketing mail needs a second scope, `contacts:subscribe`.

**Body** (JSON object). A field that is not in this list is refused.

| Field | Type | Notes |
|---|---|---|
| `email` | string | Required. Stored trimmed and in lower case. |
| `subscribe` | boolean | `true` records that this person agreed to marketing mail. It needs the `contacts:subscribe` scope and a `consentNote`. `false` or missing leaves the status as it is. This route never unsubscribes. |
| `consentNote` | string | How the person agreed, in 1 to 500 characters, such as "ticked the box on the sign-up page". Required with `subscribe: true`. Refused without it. |
| `firstName`, `lastName`, `attributes` | | The details of the contact (D-124). The rules are with `PATCH /v1/contacts/{id}`. For a new contact they are saved with it. For a contact that you already have, only the fields that you send are changed, as with `PATCH`. The answer does not show them: read the contact with `GET /v1/contacts/{id}`. |

**Answer: `201 Created`** when the contact is new, `200 OK` when you already had it.

```json
{ "id": "ctc_...", "email": "person@example.org", "subscriptionStatus": "never_subscribed", "created": true }
```

`subscriptionStatus` is `never_subscribed`, `subscribed` or `unsubscribed`. A new contact starts as `never_subscribed`, the same as a contact that a transactional email makes. Marketing goes only to a `subscribed` contact.

- It is safe to repeat. The same call twice gives one contact and, with `subscribe: true`, one consent record. It does not read an `Idempotency-Key`.
- A call that is refused changes nothing. The checks come first.
- A suppressed address can be added as a contact, but not subscribed (`recipient_suppressed`). Nothing re-adds a suppressed address.
- Stored contacts are free. Only an address that you email counts as an active contact.

**Errors**

| Status | Code | When |
|---|---|---|
| 401 | `invalid_key` | No key, a malformed key, an unknown key or a revoked key. |
| 403 | `missing_scope` | The key has no `contacts:write` scope, or `subscribe` is `true` and the key has no `contacts:subscribe` scope. |
| 400 | `invalid_request` | The body is not a JSON object, a field has the wrong type or is not known. The `field` names it. |
| 413 | `request_too_large` | The body is over the limit. |
| 400 | `invalid_email` | The address is not valid. |
| 400 | `invalid_note` | `subscribe` is `true` and `consentNote` is missing, empty or over 500 characters, or `consentNote` is given without `subscribe: true`. |
| 400 | `invalid_name` | A name is not valid (D-124). The `field` is `firstName` or `lastName`. |
| 400 | `invalid_attributes` | A field name or a value is not valid, or the contact would have more than 20 fields (D-124). |
| 422 | `recipient_suppressed` | `subscribe` is `true` and the address is suppressed. |
| 405 | `method_not_allowed` | Another method. The `Allow` header says `GET, POST`. |

## `GET` and `POST /unsubscribe/<token>`

The unsubscribe page (D-051). It is not under `/v1`: it is the link in a marketing email (D-024), on the tracking host. It needs no key. The token in the link is the email ID and a signature, so nobody can make a link for an email that is not theirs. Every answer is an HTML page, not JSON, because a person reads it.

| Method | What it does |
|---|---|
| `GET` (and `HEAD`) | Shows the sender and an "Unsubscribe" button. Changes nothing. Link scanners open links with a `GET`, so this must stay safe. |
| `POST` | Unsubscribes the address, for marketing mail only. The body is not read, so the one-click `List-Unsubscribe=One-Click` of a mail program (RFC 8058) and the page's own button both work. Safe to repeat. |

| Status | When |
|---|---|
| 200 | The page, or "You are unsubscribed" (also when the person was already unsubscribed). |
| 404 | The link is wrong in any way, or the email is gone. Both give the same page. |
| 405 | Another method. The `Allow` header says `GET, HEAD, POST`. |
| 500 | Our fault, or a setting is missing. The page says nothing about the cause, and a `POST` that gets it did not unsubscribe. |

Every answer has `Cache-Control: no-store`, a policy header that allows nothing to load, `Referrer-Policy: no-referrer` and `X-Robots-Tag: noindex`. The page never shows or logs an email address. A transactional email still reaches the address afterwards (D-017).

## Opens and clicks: `GET /t/o/<token>` and `GET /t/c/<token>`

Tracking for marketing emails (D-136). It is off until the setting `TRACKING_ENABLED` is `true` (see `docs/DEPLOYMENT.md`). When it is on, each marketing email gets a one-pixel picture at the end of its HTML, and each `http` or `https` link in its HTML goes through a click link. The text part is not changed. A transactional email is never tracked. The unsubscribe link is never wrapped. These links are on the tracking host, they are not under `/v1`, and they need no key.

| Link | What it does |
|---|---|
| `GET /t/o/<message ID>.<signature>` | The picture. Always answers `200` with a transparent GIF, even for a link that is wrong, so nobody can tell which emails exist. Saves an `opened` event when the link is right. |
| `GET /t/c/<message ID>.<address>.<signature>` | A click. The link holds the address that the person goes to, and the signature covers it. Saves a `clicked` event and answers `302` with `Location` set to that address. A link that is wrong in any way answers `404` and goes nowhere. |

- **No open redirect.** The address is inside the signed link. Nobody can make a link to an address of their own choice. Only `http` and `https` addresses with a host, no login, no space and at most 2000 characters are tracked. Other links in the email stay as they are.
- **`HEAD` records nothing.** Link scanners often send it first. Any other method except `GET` and `HEAD` gets `405` with `Allow: GET, HEAD`.
- **A failed save never stops the person.** The picture and the redirect are still answered.
- **The same host and secrets as the unsubscribe link** (`UNSUBSCRIBE_BASE_URL`, `UNSUBSCRIBE_SECRET`, `UNSUBSCRIBE_PREVIOUS_SECRETS`). The signatures start with `open:` and `click:`, so a tracking link never fits the unsubscribe page and the other way round. A link holds our message ID and never an address of a person. A link does not expire.
- **Every answer** has `Cache-Control: no-store, max-age=0`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff` and `X-Robots-Tag: noindex`.
- **What is saved:** the type, the time, the email and a flag `likelyMachine`. Not the address of the page, not the User-Agent and not the network. The same open of the same email by the same kind of reader in the same hour is one event.

**Opens and clicks that look like a program.** Apple Mail Privacy Protection loads every picture of every email, and link scanners follow every link. Both give opens and clicks that no person made. An event gets `likelyMachine: true` when any of these is true: there is no User-Agent, or it names a program (a scanner, a crawler, a preview tool, a command-line tool); the network that sent the request has a name from `TRACKING_MACHINE_NETWORKS` (default: a name with `apple` in it); the request came `TRACKING_MACHINE_MIN_SECONDS` seconds or less after SES took the email (default 10), or before it, or the send time is not known. It is a guess. `false` means that we found no sign of a program, not that a person did it. An event with `likelyMachine: true` is saved and shown, and nothing acts on it.

**Where they show.** Only in `GET /v1/events` and `GET /v1/events/{id}`. They are not in `GET /v1/stats`, not in the `events` of `GET /v1/emails/{id}`, and they never change the status of an email, a contact, a suppression, the active-contact count, a pause or the warm-up caps. Nothing is written to the activity log for them: it holds changes by a person, an agent or a key.

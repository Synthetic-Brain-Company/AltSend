# Glossary

**Status: Proposed.** One term per thing. Terms come from `CLAUDE.md`. If a term changes there, change it here in the same edit.

| Term | Meaning |
|---|---|
| Account | A customer workspace. Every query on customer data is scoped to one account. ID prefix `acc_`. |
| Active contact | An address we emailed in the calendar month. Stored contacts are free. The count comes from send records: an email counts when SES took it (D-104). Read it with `GET /v1/usage`. |
| Agent | An AI that prepares work. It never sends a broadcast or releases a held send. Shown in violet with the word "Agent". |
| Agent key | A credential for an agent. It has scopes, limits, an approval mode (`pending_approval` or `blocked`) and a kill switch. Shown once, stored only as a hash. See "Key controls". |
| Key controls | Three fields on every API key (D-100). `approvalMode`: whether the key may ask a person to approve something. `pausedAt`: the kill switch, which refuses the key on every route until a person resumes it. `dailyWriteLimit`: the most changes the key may make in one UTC day. Sending email is never limited. |
| Approval gate | The one place in `packages/core` where a person approves a broadcast, a release, a large import, a delete or merge, or a sending domain change. It has three steps: `openApproval` (anyone prepares and asks), `decideApprovalAs` (only an owner or an admin decides) and `useApproval` (the action runs once, only after approval). See D-098. |
| Approval request | One row that asks a person to approve one action. It is `pending`, `approved` or `rejected`, and it is used once. It names its subject by ID, never by address. |
| Auto-pause | Automatic stop of one stream when its bounce or complaint rate is too high. Numbers live in `packages/safeguards`. |
| Broadcast | One marketing email sent to many contacts. A person approves it. ID prefix `bct_`. |
| Broadcast status | `draft`, `discarded`, `sending` (the approved send saved the emails) or `sent` (no email of it is still queued: each was handed to SES or failed). `sent` does not mean that every email arrived (D-107). |
| List | A name for a group of contacts (D-103). It holds no consent: a person on a list gets marketing mail only with a stored opt-in and no suppression. A broadcast can name one list. The name is unique in an account, in any case. Deleting a list needs an approval, and the contacts stay. |
| Broadcast draft | A broadcast that is prepared and not sent (D-101). It has a name, a sender, a subject and a body. Each change makes a new revision, and an approval is for one revision. Status `draft`, or `discarded` for one that was dropped. |
| Hold | A send that waits for a person to release it. Never applies to transactional mail. |
| Marketing ceiling | The cap of 30 marketing emails per contact. Never applies to transactional mail. |
| Message | One email to one address. ID prefix `msg_`. |
| Unsubscribe link | The signed link in a marketing email, built by the marketing queue from config (`UNSUBSCRIBE_BASE_URL` and the secret) as `<tracking host>/unsubscribe/<message ID>.<signature>`. It holds no email address. It also goes in the `List-Unsubscribe` header. The page it opens is in the `api` Worker (D-051): a GET shows a button, a POST unsubscribes. |
| Free-mailbox list | The sites, such as gmail.com, that may never be a sender. It lives in the table `free_mailbox_domains` (ID prefix `fmd_`), one row for each site. One list for the whole platform. Edit the rows to change it. |
| Send limiter | The gate that every SES call asks first. A Durable Object in `apps/pipeline` (`SendLimiter`), one for our whole SES account. It answers if a send may go now, using the rules in `packages/safeguards`. |
| Approval expiry | The pipeline job that ends an approval request that waited too long, or that was approved and not used in time, as `expired` (D-114). It is off until `APPROVAL_TTL_HOURS` is set. |
| Domain check | The pipeline job that asks SES about each domain that is still `pending` and saves `verified` or `failed`, so the owner does not have to call verify (D-122). It only reads from SES. It is off until `DOMAIN_CHECK_MAX_AGE_HOURS` is set. |
| Body cleanup | The pipeline job that deletes the saved body of an email that ended and is older than `BODY_RETENTION_DAYS` (D-109). It is off until that setting is set. |
| Body store | Where the text and HTML of an email are kept: R2, under `accountId/messageId` (D-031). Postgres holds no body. `sendTransactional` writes it, and the queue job reads it. |
| Sweep | A job that runs on a schedule. It puts a job back on the queue for a saved transactional email that no job has reached for a while. It judges "a while" by `created_at` and `last_queued_at`, so a held message is never swept. It also marks a claimed email that nobody finished as `failed` with `outcome_unknown` (D-036). |
| SES event | News from Amazon about one email we sent: delivered, bounced or complained. EventBridge sends it to the edge Worker, which checks it and queues a small job. The pipeline Worker saves it (D-037). |
| Held job | A queue job that could not run yet because the send limiter had no slot, the stream was paused, or SES said to slow down. The Worker sends a new job with a delay and acknowledges the old one, so a held message is never counted against the queue's `max_retries` (D-032). |
| API key | A secret that lets a program call the API for one account. It has scopes and no role. Shown once, saved only as a hash (D-034). ID prefix `key_`. |
| Caller | Who is making a request. For now only a key, with its account, key ID and scopes. The account comes from the caller and never from the request (D-034). |
| Scope | One thing a key may do. Today: `emails:send`, `emails:read`, `contacts:read`, `contacts:write`, `contacts:subscribe`, `domains:read`, `domains:write`, `activity:read`, `keys:read`, `keys:write`, `broadcasts:read`, `broadcasts:write`, `contacts:delete`, `approvals:read`, `lists:read`, `lists:write`, `usage:read`, `broadcasts:send`, `templates:read`, `templates:write`, `segments:read` and `segments:write`. A key with no matching scope gets `missing_scope`. |
| Placeholder | A word in a template or a draft that is filled in for each email, written as a name in double braces, such as `{{firstName}}`, with an optional fallback after a bar (D-125). `firstName`, `lastName` and `email` are built in. Other names are custom fields of the contact. |
| Contact details | The first name, the last name and the custom fields (`attributes`) of a contact (D-124). Set on create, import or `PATCH /v1/contacts/{id}`. Personal data: never in a log. A field is a string of 1 to 500 characters, and a contact has at most 20. |
| Cursor | The place where one page of a list ended. A list answer gives it as `nextCursor`, and the customer sends it back as `cursor` to get the next page. It is a closed box: it holds a time and an ID, no address, and the customer never reads it (D-058). |
| Claim | A mark on a message (`sending_started_at`) that says one worker has started to send it. Only one worker can set it. After it is set, the queue job never sends that message again, even after a crash. |
| Sending domain | A domain that an account sends from. It is `pending` until its three DNS records are in place and SES accepts them, then `verified`. `failed` means SES gave up. `removed` means the owner removed it, with approval, and it never sends again. Only a `verified` domain can send. ID prefix `dom_`. |
| Send time | The time a broadcast draft is to go out (D-127), `scheduledFor`, a time with a zone. A person approves the draft with its time, a key arms it with `POST /v1/broadcasts/{id}/schedule`, and a timed job starts it. Any change to the draft ends the arming. A draft that is too late is not sent. |
| Account read | The three routes that say who the account is, which limits apply and whether it can send (D-128): `GET /v1/account`, `/v1/account/limits` and `/v1/account/sending`. One scope, `account:read`. They only read. |
| Words cleanup | The timed job that wipes the words of a marketing send that ended, after the retention time (D-128). It is off until `MARKETING_WORDS_RETENTION_DAYS` is set. A broadcast with an email still queued keeps its words. |
| Segment | A saved rule for who a broadcast reaches (D-126), such as "on this list, and the plan is pro". ID prefix `seg_`. A rule has 1 to 10 conditions, and a contact must meet all of them. A segment adds no consent and only makes the audience smaller. A broadcast draft keeps its own copy of the rule. |
| Sender identity | Who an email comes from: a from email on one of the account's domains, and a from name that people see in their inbox. ID prefix `snd_`. |
| Stream pause | A stored stop on one stream of one account, made by auto-pause. Each stream pauses on its own. Only a person who is an owner or an admin can lift it (D-052). The check counts only mail sent after the lift. ID prefix `pau_`. |
| Stream | A separate path for one kind of mail: transactional or marketing. Each has its own queue and its own auto-pause. |
| Template | A saved subject and words, with placeholders, to use again (D-125). ID prefix `tpl_`. A send or a draft copies its words. A change to a template never changes an email or a draft that was made from it before. |
| Suppression | A block on one address after an unsubscribe, bounce or complaint. Nothing re-adds a suppressed address. ID prefix `sup_`. Its scope says what it blocks (see Suppression scope). |
| Manual block | A suppression that a key made by hand, with `POST /v1/suppressions` (D-108). Its reason is `manual` and it blocks all mail. No route removes it. |
| Suppression scope | What a suppression blocks. `marketing` (from an unsubscribe) blocks marketing mail only. `all` (from a bounce, a complaint or a manual entry) blocks all mail. |
| Transactional | Mail a person triggers by an action, such as a password reset. Never held by billing limits or marketing safeguards. |

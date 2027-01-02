import type { ApiKeyScope } from "@altsend/core";
import type { ApiErrorCode } from "../errors.js";

// The words of the contract bundle. Customers read them on the docs site. Keep them plain, and never
// name a company or a part that the service runs on (D-120). The types make sure that a new error
// code or scope cannot be added without its words.

// [what it means, what to do]
export const ERROR_TEXT: Record<ApiErrorCode, readonly [string, string]> = {
  invalid_key: [
    "The API key is missing, wrong or revoked.",
    "Send a working key in the Authorization header.",
  ],
  missing_scope: [
    "The key does not have a scope that this action needs.",
    "Use a key that has the scope.",
  ],
  not_signed_in: [
    "No person is signed in, or the sign-in has ended.",
    "Sign in again. Agents use an API key, not a sign-in.",
  ],
  invalid_credentials: [
    "The email address or the password is not right.",
    "Check both and try again.",
  ],
  too_many_requests: ["There were too many tries in a short time.", "Wait a minute and try again."],
  sign_up_closed: [
    "Sign-up is by invite only, and this email address has no open invite.",
    "Ask the owner of the team for an invite, then sign up with the same address.",
  ],
  invalid_origin: [
    "A call that changes something came from a web address that is not trusted.",
    "Make the call from the dashboard.",
  ],
  missing_role: ["Your role may not do this.", "Ask an owner or an admin of the account."],
  invalid_request: ["The request is not in the right shape.", "Fix the part that `field` names."],
  request_too_large: ["The request body is too big.", "Send a smaller request."],
  invalid_email: ["An email address is not valid.", "Fix the address."],
  invalid_subject: ["The subject is not valid.", "Fix the subject."],
  invalid_reply_to: [
    "The reply-to is not a valid email address.",
    "Send one plain address, such as help@example.com.",
  ],
  invalid_tags: [
    "A tag is not valid, or there are more than 5 tags.",
    "Use at most 5 tags of 1 to 40 characters: letters, digits, `_`, `-` and `.`.",
  ],
  invalid_body: ["The text or HTML of the email is not valid.", "Send `text`, `html` or both."],
  invalid_sender: [
    "The sender is not given in a valid way.",
    "Give `from` or `senderId`, not both.",
  ],
  invalid_note: [
    "The consent note is missing or not valid.",
    "Say where the person agreed to get your mail.",
  ],
  invalid_name: [
    "The first or last name is not valid.",
    "Use 1 to 100 characters of plain text. To remove a name, send `null`.",
  ],
  invalid_attributes: [
    "A custom field of the contact is not valid.",
    "Use up to 20 fields. A name has lower case letters, digits and `_`. A value is 1 to 500 characters of plain text. To remove a field, send `null`.",
  ],
  invalid_template: [
    "The template is not valid.",
    "Check the name, the subject, the words and the placeholders. A placeholder looks like `{{firstName}}` or `{{firstName|there}}`.",
  ],
  invalid_template_values: [
    "The values for the template are not right.",
    "Send a value, or add a fallback to the template, for every placeholder. Use `templateId` alone, with no `subject`, `text` or `html`.",
  ],
  template_not_found: [
    "There is no such template in your account.",
    "Check the ID. List your templates to see them.",
  ],
  invalid_segment: [
    "The segment is not valid.",
    "Check the name and the rule. A rule has 1 to 10 conditions, and a contact must meet all of them.",
  ],
  segment_not_found: [
    "There is no such segment in your account.",
    "Check the ID. List your segments to see them.",
  ],
  invalid_event: ["The event is not valid.", "Fix the event."],
  invalid_from_name: [
    "The sender name is not valid.",
    "Use a shorter name with no `<`, `>` or `@`.",
  ],
  invalid_cursor: [
    "The cursor is not one that we gave you.",
    "Send the `nextCursor` of the last page, as it is.",
  ],
  invalid_limit: ["The page size is out of range.", "Use a limit in the allowed range."],
  invalid_window: [
    "The time range is not valid.",
    "Put `since` before `until` and use a shorter range.",
  ],
  invalid_month: ["The month is not valid.", "Write the month as `YYYY-MM`."],
  invalid_key_name: ["The key name is empty or too long.", "Use a shorter name that is not empty."],
  invalid_scopes: [
    "The list of scopes is not allowed.",
    "Give scopes that exist and that your own key has.",
  ],
  invalid_approval_mode: [
    "The approval mode is not allowed.",
    "Use a mode that your own key may give.",
  ],
  invalid_key_limit: [
    "The daily limit is not allowed.",
    "Use a number in range, no higher than your own.",
  ],
  key_paused: ["A person paused this key.", "Ask an owner to resume it, or use another key."],
  key_limit_reached: [
    "The key used all of its changes for today.",
    "Try again after midnight UTC.",
  ],
  invalid_list: ["The list name is not valid.", "Use a shorter name that is not empty."],
  list_not_found: ["No list with this ID in your account.", "Check the ID."],
  list_name_taken: ["Another list has this name.", "Use another name."],
  list_in_use: ["A broadcast still needs this list.", "Change or finish that broadcast first."],
  segment_in_use: [
    "A broadcast still needs this segment.",
    "Change or finish that broadcast first.",
  ],
  invalid_list_members: [
    "The list of contact IDs is empty or too long.",
    "Send fewer IDs, and at least one.",
  ],
  invalid_import: [
    "The number of entries is out of range.",
    "Send fewer entries, and at least one.",
  ],
  contact_has_history: [
    "This contact has history that must be kept.",
    "Keep the contact. Unsubscribe it if needed.",
  ],
  invalid_merge: [
    "A contact cannot be merged into itself.",
    "Send the ID of a different contact in `into`.",
  ],
  invalid_broadcast: ["A value of the broadcast is not valid.", "Fix the part that `field` names."],
  broadcast_not_found: ["No broadcast with this ID in your account.", "Check the ID."],
  broadcast_not_draft: ["The broadcast is not a draft any more.", "Copy it into a new draft."],
  broadcast_scheduled: [
    "The draft has a send time, so a call cannot send it now, or a person approved it and it waits for its time.",
    "Use the schedule route, or edit the draft, or take the time away with scheduledFor null.",
  ],
  broadcast_words_deleted: [
    "The words of this broadcast were deleted after the retention time, so it cannot be copied or previewed.",
    "Write a new draft.",
  ],
  broadcast_not_sending: ["The broadcast is not sending now.", "There is nothing to cancel."],
  broadcast_no_recipients: [
    "No contact can get this broadcast.",
    "Add contacts who agreed to get your mail.",
  ],
  invalid_approval: ["The approval request is not valid.", "Fix the request."],
  invalid_domain: ["The domain name is not valid.", "Send a domain that you own."],
  domain_taken: ["This domain is in use already.", "Use another domain."],
  domain_service_unavailable: ["We could not reach the domain checker.", "Try again in a moment."],
  approval_not_found: ["No approval request with this ID in your account.", "Check the ID."],
  approval_already_decided: [
    "The request was decided already.",
    "Nothing to do. Ask again if you still need it.",
  ],
  approval_required: ["A person must approve this action first.", "Ask a person to approve it."],
  sender_not_found: ["No sender with this ID in your account.", "Check the ID."],
  sender_domain_not_found: [
    "The domain of the sender is not in your account.",
    "Add the domain first.",
  ],
  message_not_found: ["No email with this ID in your account.", "Check the ID."],
  suppression_not_found: ["No suppressed address with this ID in your account.", "Check the ID."],
  activity_not_found: ["No log entry with this ID in your account.", "Check the ID."],
  event_not_found: ["No event with this ID in your account.", "Check the ID."],
  pause_not_found: ["No pause with this ID in your account.", "Check the ID."],
  member_not_found: ["No team member with this ID in your account.", "Check the ID."],
  invalid_role: [
    "The role is not one of the four roles.",
    "Use owner, admin, developer or marketer.",
  ],
  last_owner: ["The account would have no owner.", "Make another person an owner first."],
  invite_not_found: [
    "No invite with this ID in your account, or the token does not work.",
    "Check the ID, or ask for a new invite.",
  ],
  key_already_created: [
    "A key was already made with this Idempotency-Key, and its secret was shown once.",
    "Use the key that you got. If you lost it, make a new key with a new Idempotency-Key.",
  ],
  invite_already_used: [
    "The person has joined already.",
    "Take them out of the team on the team routes if needed.",
  ],
  already_member: [
    "The person is in your account already.",
    "Change their role on the team routes.",
  ],
  too_many_invites: [
    "Your account made too many invites in the last 24 hours.",
    "Try again tomorrow.",
  ],
  contact_not_found: ["No contact with this ID in your account.", "Check the ID."],
  domain_not_found: ["No domain with this ID in your account.", "Check the ID."],
  key_not_found: ["No API key with this ID in your account.", "Check the ID."],
  key_expired: ["The key was swapped and its time is over.", "Use the new key."],
  key_not_active: ["The key is revoked or expired already.", "Use a key that is active."],
  invalid_key_expiry: [
    "The stop time for the old key is not allowed.",
    "Give a time in the future, in range.",
  ],
  not_found: ["No such route.", "Check the URL."],
  method_not_allowed: [
    "The route does not take this method.",
    "Use a method from the `Allow` header.",
  ],
  sender_domain_not_allowed: [
    "You may not send from this domain.",
    "Send from a domain that you own.",
  ],
  sender_domain_not_verified: [
    "The domain is not verified yet.",
    "Add the DNS records and verify the domain.",
  ],
  sender_not_on_domain: [
    "The sender address is not on its domain.",
    "Use an address on that domain.",
  ],
  sender_exists: [
    "A sender with this address exists already.",
    "Use that sender, or change its name.",
  ],
  sender_in_use: ["A broadcast still needs this sender.", "Change or finish that broadcast first."],
  recipient_suppressed: ["This address gets no mail from you.", "Do not send to it."],
  stream_paused: [
    "The stream is paused to protect your sending.",
    "See the pauses of your streams.",
  ],
  queue_unavailable: [
    "The email was saved but not queued.",
    "Send the same request with the same Idempotency-Key.",
  ],
  server_misconfigured: ["The service is not set up right.", "Try again later."],
  internal_error: ["Something went wrong on our side.", "Try again in a moment."],
};

export const SCOPE_TEXT: Record<ApiKeyScope, string> = {
  "emails:send": "Send transactional email.",
  "emails:read": "Read emails, events, streams and counts.",
  "contacts:read": "Read contacts, consent records and suppressed addresses.",
  "domains:read": "Read sending domains, their DNS records and senders.",
  "activity:read": "Read the activity log.",
  "keys:read": "Read the API keys of the account.",
  "contacts:write": "Add, import, unsubscribe and block addresses.",
  "contacts:subscribe": "Record that a person agreed to get marketing mail.",
  "approvals:read": "Read approval requests, and take back its own.",
  "domains:write": "Add, verify and remove sending domains and senders.",
  "keys:write": "Make, swap, pause and revoke API keys.",
  "broadcasts:read": "Read broadcasts, previews and results.",
  "broadcasts:write": "Prepare broadcasts and ask for approval. It sends nothing.",
  "contacts:delete": "Ask to delete a contact.",
  "lists:read": "Read lists and who is on them.",
  "lists:write": "Make and change lists.",
  "usage:read": "Read how many active contacts and emails the account has.",
  "broadcasts:send": "Send a broadcast that a person approved.",
  "templates:read": "Read templates.",
  "templates:write": "Save and change templates.",
  "segments:read": "Read segments and count who is in them.",
  "segments:write": "Save and change segments.",
  "account:read": "Read your account, its limits and its sending status.",
};

// The terms a customer needs. Each one is a term of docs/GLOSSARY.md, told without the parts of the
// glossary that are about how the service is built.
export const TERMS: readonly (readonly [string, string])[] = [
  ["Account", "Your workspace. Your data is kept apart from the data of other accounts."],
  [
    "Active contact",
    "An address that you emailed in the calendar month. Stored contacts are free.",
  ],
  ["Agent", "An AI that prepares work. It never sends a broadcast or releases a held send."],
  [
    "Agent key",
    "An API key for an agent. It has scopes, limits, an approval mode and a kill switch.",
  ],
  ["API key", "A secret that lets a program use the API for one account. It is shown once."],
  ["Approval request", "A question that asks a person to approve one action. It is used once."],
  ["Auto-pause", "An automatic stop of one stream when its bounce or complaint rate is too high."],
  ["Broadcast", "One marketing email sent to many contacts. A person approves it."],
  ["Cursor", "Where one page of a list ended. Send it back to get the next page."],
  ["List", "A name for a group of contacts. Being on a list is not consent."],
  ["Message", "One email to one address."],
  ["Scope", "One thing that an API key may do."],
  ["Sender identity", "Who an email comes from: an address on your domain and a name."],
  ["Sending domain", "A domain that you send from. It must be verified before you send."],
  ["Stream", "A separate path for one kind of mail: transactional or marketing."],
  ["Stream pause", "A stop on one stream. Only an owner or an admin can lift it."],
  ["Suppression", "A block on one address after an unsubscribe, a bounce or a complaint."],
  ["Transactional", "Mail that a person's own action starts, such as a password reset."],
  [
    "Marketing ceiling",
    "The cap on marketing emails for each contact. It never applies to transactional mail.",
  ],
];

import type { ServiceError } from "@altsend/core";

// One error shape for every answer: { "error": { "code", "message", "field" } }. The codes are
// stable (CLAUDE.md, rule 8). A code is added, never renamed or removed.
export type ApiErrorCode =
  | ServiceError["code"]
  | "invalid_request"
  | "request_too_large"
  | "queue_unavailable"
  | "internal_error"
  | "server_misconfigured"
  | "not_found"
  | "method_not_allowed"
  // For a person who is not signed in, and for a call from a web address that is not trusted (D-139).
  | "not_signed_in"
  | "invalid_origin"
  | "invalid_credentials"
  | "too_many_requests"
  // Sign-up is by invite only, and the address has no open invite (D-154).
  | "sign_up_closed";

export type ApiError = { code: ApiErrorCode; message: string; field?: string | undefined };

// The HTTP status for each code. The type forces a decision for every new code.
// Another account's resource is 404, never 403 (CLAUDE.md, tenant isolation).
const STATUS: Record<ApiErrorCode, number> = {
  invalid_key: 401,
  missing_scope: 403,
  missing_role: 403,
  invalid_request: 400,
  request_too_large: 413,
  invalid_email: 400,
  invalid_subject: 400,
  invalid_reply_to: 400,
  invalid_tags: 400,
  invalid_body: 400,
  invalid_sender: 400,
  invalid_note: 400,
  invalid_name: 400,
  invalid_attributes: 400,
  invalid_event: 400,
  invalid_template: 400,
  invalid_template_values: 400,
  template_not_found: 404,
  invalid_segment: 400,
  segment_not_found: 404,
  invalid_from_name: 400,
  invalid_cursor: 400,
  invalid_limit: 400,
  invalid_window: 400,
  invalid_month: 400,
  invalid_key_name: 400,
  invalid_scopes: 400,
  invalid_approval_mode: 400,
  invalid_key_limit: 400,
  key_paused: 403,
  key_limit_reached: 429,
  invalid_list: 400,
  list_not_found: 404,
  list_name_taken: 409,
  list_in_use: 409,
  segment_in_use: 409,
  invalid_list_members: 400,
  invalid_import: 400,
  contact_has_history: 409,
  invalid_merge: 400,
  invalid_broadcast: 400,
  broadcast_not_found: 404,
  broadcast_not_draft: 409,
  broadcast_scheduled: 409,
  broadcast_words_deleted: 409,
  broadcast_not_sending: 409,
  broadcast_no_recipients: 409,
  invalid_approval: 400,
  invalid_domain: 400,
  domain_taken: 409,
  domain_service_unavailable: 503,
  approval_not_found: 404,
  approval_already_decided: 409,
  approval_required: 409,
  sender_not_found: 404,
  sender_domain_not_found: 404,
  message_not_found: 404,
  suppression_not_found: 404,
  activity_not_found: 404,
  event_not_found: 404,
  pause_not_found: 404,
  member_not_found: 404,
  invalid_role: 400,
  last_owner: 409,
  invite_not_found: 404,
  invite_already_used: 409,
  already_member: 409,
  too_many_invites: 429,
  key_already_created: 409,
  contact_not_found: 404,
  domain_not_found: 404,
  key_not_found: 404,
  key_expired: 401,
  key_not_active: 409,
  invalid_key_expiry: 400,
  not_found: 404,
  method_not_allowed: 405,
  not_signed_in: 401,
  invalid_origin: 403,
  invalid_credentials: 401,
  too_many_requests: 429,
  sign_up_closed: 403,
  sender_domain_not_allowed: 403,
  sender_domain_not_verified: 403,
  sender_not_on_domain: 422,
  sender_exists: 409,
  sender_in_use: 409,
  recipient_suppressed: 422,
  stream_paused: 409,
  queue_unavailable: 503,
  server_misconfigured: 500,
  internal_error: 500,
};

export function statusFor(code: ApiErrorCode): number {
  return STATUS[code];
}

export function errorBody(error: ApiError) {
  return {
    error:
      error.field === undefined
        ? { code: error.code, message: error.message }
        : { code: error.code, message: error.message, field: error.field },
  };
}

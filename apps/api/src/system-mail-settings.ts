import { normalizeEmail, type SystemMailConfig } from "@altsend/core";

// The settings of system mail (D-152): the account of ours that sends the emails of sign-in, and
// the address they come from. Both are optional. With neither set, there is no reset by email and
// no email check, and sign-in works as before. With one of the two, the setup is wrong and the
// answer says which.
export type SystemMailSettings = {
  // The ID of the account that sends, for example `acc_...`. It is an ordinary account with a
  // verified sending domain.
  SYSTEM_MAIL_ACCOUNT_ID?: string | undefined;
  // A plain address on a verified domain of that account.
  SYSTEM_MAIL_FROM?: string | undefined;
};

export type ReadSystemMailResult =
  { ok: true; config: SystemMailConfig | null } | { ok: false; reason: string };

const ACCOUNT_ID = /^acc_[0-9A-Za-z]{24}$/;
const PLAIN_ADDRESS = /^[^\s<>()[\],;:"\\@]+@[^\s<>()[\],;:"\\@]+\.[^\s<>()[\],;:"\\@]+$/;

// A reason names a setting and never shows a value, so it is safe to log.
export function readSystemMailSettings(settings: SystemMailSettings): ReadSystemMailResult {
  const accountId = settings.SYSTEM_MAIL_ACCOUNT_ID?.trim() ?? "";
  const from = settings.SYSTEM_MAIL_FROM?.trim() ?? "";
  if (accountId === "" && from === "") return { ok: true, config: null };
  if (accountId === "" || from === "") {
    return {
      ok: false,
      reason:
        "System mail needs both SYSTEM_MAIL_ACCOUNT_ID and SYSTEM_MAIL_FROM. Set both, or remove both.",
    };
  }
  if (!ACCOUNT_ID.test(accountId)) {
    return { ok: false, reason: "The setting SYSTEM_MAIL_ACCOUNT_ID is not an account ID." };
  }
  if (!PLAIN_ADDRESS.test(from) || normalizeEmail(from) === null) {
    return {
      ok: false,
      reason:
        "The setting SYSTEM_MAIL_FROM must be one plain email address, such as no-reply@example.com.",
    };
  }
  return { ok: true, config: { accountId, from } };
}

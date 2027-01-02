import type { Db } from "@altsend/db";
import {
  type SendTransactionalDeps,
  type ServiceError,
  sendTransactional,
} from "./send-transactional.js";

// Mail that the product sends to a person about their own sign-in: a link to reset a password, a
// link to check an address (D-152). It is sent as transactional mail from one account of ours, the
// system account, so it goes through the same checks, the same queue and the same send limiter as
// every other email. Nothing here is special: a suppressed address, an unverified domain and a
// paused stream stop it like any other transactional email, and nothing else does (CLAUDE.md,
// rule 3).
//
// The system account is an ordinary account that a person of ours makes. It needs a verified
// domain. Its ID and the from address are settings, not code (CLAUDE.md, rule 9).
export type SystemMailConfig = {
  // The account that sends. Not the account of the person who gets the mail.
  accountId: string;
  // A plain address on a verified domain of that account.
  from: string;
};

export type SystemMailInput = {
  to: string;
  subject: string;
  text: string;
};

export type SystemMailResult = { ok: true; messageId: string } | { ok: false; error: ServiceError };

// Saves one system email as queued, in the system account, and gives its ID. It does not queue the
// job and it never calls SES: the door puts the ID on the transactional queue, as for every send.
// The actor is the system. The activity log of the system account names the message by ID and
// holds no address (CLAUDE.md, rule 6).
//
// It never takes words from a person. The door builds the subject and the text from fixed words and
// one link, and that is all a person can influence (D-152).
export async function sendSystemMail(
  db: Db,
  config: SystemMailConfig,
  input: SystemMailInput,
  deps: SendTransactionalDeps,
): Promise<SystemMailResult> {
  const result = await sendTransactional(
    db,
    {
      accountId: config.accountId,
      actor: { type: "system" },
      from: config.from,
      to: input.to,
      subject: input.subject,
      text: input.text,
    },
    deps,
  );
  return result.ok ? { ok: true, messageId: result.messageId } : result;
}

export type SystemMailText = { subject: string; text: string };

// The words of the two emails that sign-in sends (D-152). They are fixed here. The only thing that
// comes from outside is the link, and the link is made by the sign-in library, not by a person.
export function passwordResetMail(link: string): SystemMailText {
  return {
    subject: "Reset your password",
    text: [
      "Someone asked to reset the password of your account.",
      "",
      "To choose a new password, open this link. It works for one hour:",
      link,
      "",
      "If you did not ask for this, ignore this email. Your password stays as it is.",
    ].join("\n"),
  };
}

export function emailCheckMail(link: string): SystemMailText {
  return {
    subject: "Confirm your email address",
    text: [
      "To finish your sign-up, confirm that this email address is yours. Open this link. It works for one hour:",
      link,
      "",
      "If you did not sign up, ignore this email.",
    ].join("\n"),
  };
}

// The invite email (D-153). The words are fixed. Nothing from the account or the person who
// invites goes in, because an account name or a person's name is text that anyone can choose, and
// it would come from our own address. The person learns who invited them in the dashboard.
export function teamInviteMail(link: string): SystemMailText {
  return {
    subject: "You are invited to join a team",
    text: [
      "You are invited to join a team.",
      "",
      "To accept, sign in with this email address (or sign up with it), then open this link. It works for 7 days:",
      link,
      "",
      "If you did not expect this, ignore this email.",
    ].join("\n"),
  };
}

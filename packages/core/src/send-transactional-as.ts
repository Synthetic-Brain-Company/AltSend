import type { Db } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import { normalizeEmail } from "./email.js";
import { loadTemplate } from "./load-template.js";
import {
  type SendTransactionalDeps,
  type SendTransactionalInput,
  type SendTransactionalResult,
  sendTransactional,
} from "./send-transactional.js";
import { fillTemplateForSend } from "./templates.js";

// What a door may give. There is no account and no actor: both come from the caller. The subject
// and the words come either from the caller, or from a template with values (D-125). Not both.
export type SendAsInput = Omit<SendTransactionalInput, "accountId" | "actor" | "subject"> & {
  subject?: string | undefined;
  // A template of the account. It gives the subject and the words, with `values` filled in.
  templateId?: string | undefined;
  values?: Record<string, string> | undefined;
};

// The send that doors call (D-034). It checks the caller's scope, takes the account from the
// caller, and writes the key as the actor. A door never passes an account of its own, so a key
// cannot send for another account. It does the same as `sendTransactional` after that.
//
// With a template, it fills the template first (D-125). That is the only difference. A template
// never changes what a send is allowed to do: the same checks, the same stream, the same queue.
export async function sendTransactionalAs(
  db: Db,
  caller: KeyCaller,
  input: SendAsInput,
  deps: SendTransactionalDeps,
): Promise<SendTransactionalResult> {
  if (!caller.scopes.includes("emails:send")) {
    return {
      ok: false,
      error: {
        code: "missing_scope",
        message: "This API key cannot send email. Use a key with the emails:send scope.",
      },
    };
  }
  const { templateId, values, subject, ...rest } = input;
  const actor = { type: "key" as const, id: caller.keyId };

  if (templateId === undefined) {
    if (values !== undefined) {
      return {
        ok: false,
        error: {
          code: "invalid_template_values",
          message: "Values are for a template. Send a templateId too, or leave values out.",
          field: "values",
        },
      };
    }
    if (subject === undefined) {
      return {
        ok: false,
        error: {
          code: "invalid_subject",
          message: "The subject is empty. Add a subject and try again.",
          field: "subject",
        },
      };
    }
    return sendTransactional(db, { ...rest, subject, accountId: caller.accountId, actor }, deps);
  }

  if (subject !== undefined || rest.text !== undefined || rest.html !== undefined) {
    return {
      ok: false,
      error: {
        code: "invalid_template_values",
        message:
          "An email with a templateId takes its subject and words from the template. Leave out subject, text and html, or leave out templateId.",
        field: "templateId",
      },
    };
  }
  const template = await loadTemplate(db, caller.accountId, templateId);
  if (!template) {
    return {
      ok: false,
      error: {
        code: "template_not_found",
        message: "No template with this ID. Check the ID and try again.",
        field: "templateId",
      },
    };
  }
  // The address that the email goes to is a value that every template can use: {{email}}.
  const to = normalizeEmail(rest.to);
  const filled = fillTemplateForSend(template, values ?? {}, to === null ? {} : { email: to });
  if (!filled.ok) return filled;
  return sendTransactional(
    db,
    {
      ...rest,
      subject: filled.filled.subject,
      text: filled.filled.text,
      ...(filled.filled.html === null ? {} : { html: filled.filled.html }),
      accountId: caller.accountId,
      actor,
    },
    deps,
  );
}

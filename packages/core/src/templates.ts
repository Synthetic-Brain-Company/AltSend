import { activityLogEntries, and, type Db, desc, eq, sql, templates } from "@altsend/db";
import { fillPlaceholders, MAX_PLACEHOLDER_NAME_LENGTH, readPlaceholders } from "@altsend/email";
import { asPerson, type KeyCaller } from "./api-keys.js";
import {
  MAX_BROADCAST_HTML_LENGTH,
  MAX_BROADCAST_NAME_LENGTH,
  MAX_BROADCAST_SUBJECT_LENGTH,
  MAX_BROADCAST_TEXT_LENGTH,
  REFUSED_IN_BODY,
  REFUSED_IN_LINE,
} from "./broadcasts.js";
import { encodeCursor, readPage, timeText } from "./cursor.js";
import { checkWriteLimit } from "./key-control.js";
import {
  loadTemplate,
  readColumns,
  summaryColumns,
  type TemplateRead,
  type TemplateSummary,
} from "./load-template.js";
import { type PlaceholderPlace, placeholderMessage } from "./placeholders.js";
import type { ServiceError } from "./send-transactional.js";

// Templates (D-125). A template is an email that is saved once, with placeholders such as
// `{{firstName|there}}`, and used many times: for one send with values, or as the start of a
// broadcast draft. This file saves, changes and reads templates, and fills one for a send. It
// sends nothing and asks for no approval: a template is words, and a send or a broadcast keeps
// its own rules. The words are copied when a template is used, so a change to a template never
// changes a draft or an email that was made from it before.
//
// A template has to fit in a broadcast draft, so it has the same limits.

export const MAX_TEMPLATE_NAME_LENGTH = MAX_BROADCAST_NAME_LENGTH;
export const MAX_TEMPLATE_SUBJECT_LENGTH = MAX_BROADCAST_SUBJECT_LENGTH;
export const MAX_TEMPLATE_TEXT_LENGTH = MAX_BROADCAST_TEXT_LENGTH;
export const MAX_TEMPLATE_HTML_LENGTH = MAX_BROADCAST_HTML_LENGTH;
// The most values that one send can give, and the longest value.
export const MAX_TEMPLATE_VALUES = 20;
export const MAX_TEMPLATE_VALUE_LENGTH = 500;

const TEMPLATE_ID = /^tpl_[0-9A-Za-z]{24}$/;
const VALUE_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

type Failure = { ok: false; error: ServiceError };

function fail(code: ServiceError["code"], message: string, field?: string): Failure {
  return { ok: false, error: field === undefined ? { code, message } : { code, message, field } };
}

const writeScope = () =>
  fail(
    "missing_scope",
    "This API key cannot change templates. Use a key with the templates:write scope.",
  );
const readScope = () =>
  fail(
    "missing_scope",
    "This API key cannot read templates. Use a key with the templates:read scope.",
  );

export { loadTemplate, type TemplateRead, type TemplateSummary };

export const templateNotFound = (field = "id") =>
  fail("template_not_found", "No template with this ID. Check the ID and try again.", field);

function checkName(value: string): { ok: true; name: string } | Failure {
  const name = value.trim();
  if (name.length === 0 || name.length > MAX_TEMPLATE_NAME_LENGTH) {
    return fail(
      "invalid_template",
      `The name must be 1 to ${MAX_TEMPLATE_NAME_LENGTH} characters. Change it and try again.`,
      "name",
    );
  }
  if (REFUSED_IN_LINE.test(name)) {
    return fail(
      "invalid_template",
      "The name cannot have line breaks, control characters or characters that change the text direction. Remove them and try again.",
      "name",
    );
  }
  return { ok: true, name };
}

function checkSubject(value: string): { ok: true; subject: string } | Failure {
  const subject = value.trim();
  if (subject.length === 0 || subject.length > MAX_TEMPLATE_SUBJECT_LENGTH) {
    return fail(
      "invalid_template",
      `The subject must be 1 to ${MAX_TEMPLATE_SUBJECT_LENGTH} characters. Change it and try again.`,
      "subject",
    );
  }
  if (REFUSED_IN_LINE.test(subject)) {
    return fail(
      "invalid_template",
      "The subject cannot have line breaks, control characters or characters that change the text direction. Remove them and try again.",
      "subject",
    );
  }
  const problem = placeholderMessage(subject, "subject", false);
  if (problem !== null) return fail("invalid_template", problem, "subject");
  return { ok: true, subject };
}

function checkBody(
  value: string,
  max: number,
  field: "bodyText" | "bodyHtml",
  place: PlaceholderPlace,
): { ok: true; body: string } | Failure {
  const label = field === "bodyText" ? "text" : "HTML";
  if (value.trim().length === 0 || value.length > max) {
    return fail(
      "invalid_template",
      `The ${label} must be 1 to ${max} characters${field === "bodyHtml" ? ", or null" : ""}. Change it and try again.`,
      field,
    );
  }
  if (REFUSED_IN_BODY.test(value)) {
    return fail(
      "invalid_template",
      `The ${label} cannot have control characters. Only line breaks and tabs are allowed. Remove them and try again.`,
      field,
    );
  }
  const problem = placeholderMessage(value, place, false);
  if (problem !== null) return fail("invalid_template", problem, field);
  return { ok: true, body: value };
}

const checkText = (value: string) => checkBody(value, MAX_TEMPLATE_TEXT_LENGTH, "bodyText", "text");
const checkHtml = (value: string) => checkBody(value, MAX_TEMPLATE_HTML_LENGTH, "bodyHtml", "HTML");

export type CreateTemplateInput = {
  name: string;
  subject: string;
  bodyText: string;
  bodyHtml?: string | null | undefined;
  // A repeat of the same key in the same account gives the first template.
  idempotencyKey?: string | undefined;
};

export type CreateTemplateResult =
  // `created` is false when the same Idempotency-Key already made this template.
  { ok: true; created: boolean; template: TemplateRead } | Failure;

const IDEMPOTENCY_CONSTRAINT = "templates_account_id_idempotency_key_key";

function uniqueViolation(error: unknown): string | null {
  const cause = (error as { cause?: unknown } | null)?.cause ?? error;
  const pg = cause as { code?: unknown; constraint_name?: unknown } | null;
  return pg?.code === "23505" && typeof pg.constraint_name === "string" ? pg.constraint_name : null;
}

// Saves a template. It needs `templates:write`. All checks come first, so a refused call saves
// nothing. The log gets `template.created` with the ID, never a word of the template.
export async function createTemplateAs(
  db: Db,
  caller: KeyCaller,
  input: CreateTemplateInput,
): Promise<CreateTemplateResult> {
  if (!caller.scopes.includes("templates:write")) return writeScope();
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };

  const name = checkName(input.name);
  if (!name.ok) return name;
  const subject = checkSubject(input.subject);
  if (!subject.ok) return subject;
  const text = checkText(input.bodyText);
  if (!text.ok) return text;
  let html: string | null = null;
  if (input.bodyHtml !== undefined && input.bodyHtml !== null) {
    const checked = checkHtml(input.bodyHtml);
    if (!checked.ok) return checked;
    html = checked.body;
  }

  const { accountId } = caller;
  const key = input.idempotencyKey;
  const findByKey = async () => {
    if (key === undefined) return undefined;
    const [row] = await db
      .select(readColumns)
      .from(templates)
      .where(and(eq(templates.accountId, accountId), eq(templates.idempotencyKey, key)));
    return row;
  };
  const earlier = await findByKey();
  if (earlier) return { ok: true, created: false, template: earlier };

  try {
    const row = await db.transaction(async (tx) => {
      const [made] = await tx
        .insert(templates)
        .values({
          accountId,
          name: name.name,
          subject: subject.subject,
          bodyText: text.body,
          bodyHtml: html,
          ...(key === undefined ? {} : { idempotencyKey: key }),
        })
        .returning(readColumns);
      if (!made) throw new Error("The template was not saved.");
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: "key",
        ...asPerson(caller),
        actorId: caller.keyId,
        action: "template.created",
        targetType: "template",
        targetId: made.id,
      });
      return made;
    });
    return { ok: true, created: true, template: row };
  } catch (error) {
    // Two calls with the same key at the same moment: the second gets the first template.
    if (uniqueViolation(error) === IDEMPOTENCY_CONSTRAINT) {
      const existing = await findByKey();
      if (existing) return { ok: true, created: false, template: existing };
    }
    throw error;
  }
}

export type ListTemplatesResult =
  { ok: true; templates: TemplateSummary[]; nextCursor: string | null } | Failure;

// Lists the templates of the caller's account, newest first, one page at a time. It needs
// `templates:read`. The list shows no body: read one template to see its words. Reading is not
// written to the activity log (D-054).
export async function listTemplatesAs(
  db: Db,
  caller: KeyCaller,
  input: { limit?: number | undefined; cursor?: string | undefined },
): Promise<ListTemplatesResult> {
  if (!caller.scopes.includes("templates:read")) return readScope();
  const request = readPage(input, TEMPLATE_ID);
  if (!request.ok) return request;
  const { limit, after } = request;

  const rows = await db
    .select({ ...summaryColumns, createdAtText: timeText(templates.createdAt) })
    .from(templates)
    .where(
      and(
        eq(templates.accountId, caller.accountId),
        after === null
          ? undefined
          : sql`(${templates.createdAt}, ${templates.id}) < (${after.time}::timestamptz, ${after.id})`,
      ),
    )
    // The ID only breaks a tie between two templates made in the same microsecond.
    .orderBy(desc(templates.createdAt), desc(templates.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last !== undefined ? encodeCursor(last.createdAtText, last.id) : null;
  return {
    ok: true,
    templates: page.map(({ createdAtText: _time, ...template }) => template),
    nextCursor,
  };
}

export type GetTemplateResult = { ok: true; template: TemplateRead } | Failure;

// Reads one template of the caller's account, with its words. It needs `templates:read`. A
// template of another account gets the same answer as one that does not exist.
export async function getTemplateAs(
  db: Db,
  caller: KeyCaller,
  input: { templateId: string },
): Promise<GetTemplateResult> {
  if (!caller.scopes.includes("templates:read")) return readScope();
  const row = await loadTemplate(db, caller.accountId, input.templateId);
  if (!row) return templateNotFound();
  return { ok: true, template: row };
}

export type TemplatePreview = { id: string } & FilledTemplate;

export type PreviewTemplateResult = { ok: true; preview: TemplatePreview } | Failure;

// Shows how a template reads with the values that the caller gives (D-137). It needs
// `templates:read`. It fills the words in the same way as a send does, with the same checks on the
// values and the same refusal for a name that has no value and no fallback, so the preview is the
// email that a send would make. It sends nothing, saves nothing and is not written to the activity
// log. A template of another account gets the same answer as one that does not exist.
export async function previewTemplateAs(
  db: Db,
  caller: KeyCaller,
  input: { templateId: string; values?: Readonly<Record<string, string>> },
): Promise<PreviewTemplateResult> {
  if (!caller.scopes.includes("templates:read")) return readScope();
  const template = await loadTemplate(db, caller.accountId, input.templateId);
  if (!template) return templateNotFound();
  const filled = fillTemplateForSend(template, input.values ?? {});
  if (!filled.ok) return filled;
  return { ok: true, preview: { id: template.id, ...filled.filled } };
}

export type UpdateTemplateInput = {
  templateId: string;
  name?: string | undefined;
  subject?: string | undefined;
  bodyText?: string | undefined;
  // `null` takes the HTML away. Leave it out to keep it.
  bodyHtml?: string | null | undefined;
};

export type ChangeTemplateResult =
  // `changed` is false when nothing was different. Nothing was written or logged then.
  { ok: true; changed: boolean; template: TemplateRead } | Failure;

// Changes a template. It needs `templates:write`. Only the fields that are given change. Safe to
// repeat: a call that changes nothing writes and logs nothing.
export async function updateTemplateAs(
  db: Db,
  caller: KeyCaller,
  input: UpdateTemplateInput,
): Promise<ChangeTemplateResult> {
  if (!caller.scopes.includes("templates:write")) return writeScope();
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (!TEMPLATE_ID.test(input.templateId)) return templateNotFound();

  const changes: Partial<{
    name: string;
    subject: string;
    bodyText: string;
    bodyHtml: string | null;
  }> = {};
  if (input.name !== undefined) {
    const checked = checkName(input.name);
    if (!checked.ok) return checked;
    changes.name = checked.name;
  }
  if (input.subject !== undefined) {
    const checked = checkSubject(input.subject);
    if (!checked.ok) return checked;
    changes.subject = checked.subject;
  }
  if (input.bodyText !== undefined) {
    const checked = checkText(input.bodyText);
    if (!checked.ok) return checked;
    changes.bodyText = checked.body;
  }
  if (input.bodyHtml !== undefined) {
    if (input.bodyHtml === null) changes.bodyHtml = null;
    else {
      const checked = checkHtml(input.bodyHtml);
      if (!checked.ok) return checked;
      changes.bodyHtml = checked.body;
    }
  }
  if (Object.keys(changes).length === 0) {
    return fail(
      "invalid_template",
      "Send at least one field to change: name, subject, bodyText or bodyHtml.",
    );
  }

  const { accountId } = caller;
  return db.transaction(async (tx): Promise<ChangeTemplateResult> => {
    const [before] = await tx
      .select(readColumns)
      .from(templates)
      .where(and(eq(templates.accountId, accountId), eq(templates.id, input.templateId)))
      .for("update");
    if (!before) return templateNotFound();

    const different =
      (changes.name !== undefined && changes.name !== before.name) ||
      (changes.subject !== undefined && changes.subject !== before.subject) ||
      (changes.bodyText !== undefined && changes.bodyText !== before.bodyText) ||
      (changes.bodyHtml !== undefined && changes.bodyHtml !== before.bodyHtml);
    if (!different) return { ok: true, changed: false, template: before };

    const [after] = await tx
      .update(templates)
      .set({ ...changes, updatedAt: new Date() })
      .where(and(eq(templates.accountId, accountId), eq(templates.id, input.templateId)))
      .returning(readColumns);
    if (!after) return templateNotFound();
    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: "key",
      ...asPerson(caller),
      actorId: caller.keyId,
      action: "template.updated",
      targetType: "template",
      targetId: after.id,
    });
    return { ok: true, changed: true, template: after };
  });
}

export type FilledTemplate = { subject: string; text: string; html: string | null };

// Fills a template for one send. `values` are the words that the caller gave for the names.
// `builtIn` are the values that we know ourselves, such as the address that the email goes to. A
// value that the caller gave wins. A name with no value and no fallback is an error that names it,
// so an email never goes out with a hole in it. Nothing here echoes a value.
export function fillTemplateForSend(
  template: TemplateRead,
  values: Readonly<Record<string, string>>,
  builtIn: Readonly<Record<string, string>> = {},
): { ok: true; filled: FilledTemplate } | Failure {
  const entries = Object.entries(values);
  if (entries.length > MAX_TEMPLATE_VALUES) {
    return fail(
      "invalid_template_values",
      `A send can have at most ${MAX_TEMPLATE_VALUES} values. Send fewer.`,
      "values",
    );
  }
  for (const [name, value] of entries) {
    if (name.length > MAX_PLACEHOLDER_NAME_LENGTH || !VALUE_NAME.test(name)) {
      return fail(
        "invalid_template_values",
        `A name in values must be 1 to ${MAX_PLACEHOLDER_NAME_LENGTH} characters: letters, digits and "_", starting with a letter.`,
        "values",
      );
    }
    if (
      value.length === 0 ||
      value.length > MAX_TEMPLATE_VALUE_LENGTH ||
      REFUSED_IN_LINE.test(value)
    ) {
      return fail(
        "invalid_template_values",
        `A value must be 1 to ${MAX_TEMPLATE_VALUE_LENGTH} characters of plain text, with no line breaks or control characters.`,
        `values.${name}`,
      );
    }
  }

  const all = { ...builtIn, ...values };
  // Every name that has neither a value nor a fallback.
  const missing = new Set<string>();
  for (const text of [template.subject, template.bodyText, template.bodyHtml ?? ""]) {
    const read = readPlaceholders(text);
    if (!read.ok) continue;
    for (const one of read.placeholders) {
      if (one.fallback === null && !Object.hasOwn(all, one.name)) missing.add(one.name);
    }
  }
  if (missing.size > 0) {
    return fail(
      "invalid_template_values",
      `This template needs a value for: ${[...missing].slice(0, 10).join(", ")}. Send them in values, or add a fallback to the template.`,
      "values",
    );
  }

  return {
    ok: true,
    filled: {
      subject: fillPlaceholders(template.subject, all, "line"),
      text: fillPlaceholders(template.bodyText, all, "text"),
      html: template.bodyHtml === null ? null : fillPlaceholders(template.bodyHtml, all, "html"),
    },
  };
}

import { and, type Db, eq, templates } from "@altsend/db";

// Reads a template (D-125). It is in its own file, so the broadcast drafts and the send can read a
// template without a cycle of imports with `templates.ts`.

const TEMPLATE_ID = /^tpl_[0-9A-Za-z]{24}$/;

export type TemplateSummary = {
  id: string;
  name: string;
  subject: string;
  createdAt: Date;
  updatedAt: Date;
};

export type TemplateRead = TemplateSummary & { bodyText: string; bodyHtml: string | null };

export const summaryColumns = {
  id: templates.id,
  name: templates.name,
  subject: templates.subject,
  createdAt: templates.createdAt,
  updatedAt: templates.updatedAt,
};
export const readColumns = {
  ...summaryColumns,
  bodyText: templates.bodyText,
  bodyHtml: templates.bodyHtml,
};

// Reads one template of an account, with its words. Used by the send and the broadcast draft, and
// by the read route. A template of another account is not found.
export async function loadTemplate(
  db: Pick<Db, "select">,
  accountId: string,
  templateId: string,
): Promise<TemplateRead | null> {
  if (!TEMPLATE_ID.test(templateId)) return null;
  const [row] = await db
    .select(readColumns)
    .from(templates)
    .where(and(eq(templates.accountId, accountId), eq(templates.id, templateId)));
  return row ?? null;
}

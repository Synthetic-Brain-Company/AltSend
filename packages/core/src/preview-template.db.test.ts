import {
  accounts,
  activityLogEntries,
  apiKeys,
  contacts,
  createDb,
  emailEvents,
  inArray,
  messages,
  templates,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type ApiKeyScope, authenticateApiKey, createApiKey, type KeyCaller } from "./api-keys.js";
import {
  createTemplateAs,
  MAX_TEMPLATE_VALUE_LENGTH,
  MAX_TEMPLATE_VALUES,
  previewTemplateAs,
  type TemplateRead,
} from "./templates.js";

// Template previews (D-137). Needs a migrated Postgres. Run `pnpm db:migrate:local`, then
// `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("previewTemplateAs", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeKey(accountId: string, scopes: ApiKeyScope[]): Promise<KeyCaller> {
    const made = await createApiKey(db, {
      accountId,
      actor: { type: "person", id: "usr_exampleuser" },
      name: "Example key",
      scopes,
    });
    if (!made.ok) throw new Error("Setup failed.");
    const auth = await authenticateApiKey(db, made.key.secret);
    if (!auth.ok) throw new Error("Setup failed.");
    return auth.caller;
  }

  async function setup(scopes: ApiKeyScope[] = ["templates:read", "templates:write"]) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Preview ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const writer = await makeKey(account.id, ["templates:write"]);
    const key = await makeKey(account.id, scopes);
    return { accountId: account.id, writer, key };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  async function save(
    s: Setup,
    words: { subject: string; bodyText: string; bodyHtml?: string | null },
  ): Promise<TemplateRead> {
    const made = await createTemplateAs(db, s.writer, { name: "Welcome", ...words });
    if (!made.ok) throw new Error(`Setup failed: ${made.error.code}`);
    return made.template;
  }

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(emailEvents).where(inArray(emailEvents.accountId, accountIds));
      await db.delete(messages).where(inArray(messages.accountId, accountIds));
      await db.delete(templates).where(inArray(templates.accountId, accountIds));
      await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
      await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
      await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    await close();
  });

  const count = async (s: Setup) => ({
    templates: (
      await db
        .select()
        .from(templates)
        .where(inArray(templates.accountId, [s.accountId]))
    ).length,
    messages: (
      await db
        .select()
        .from(messages)
        .where(inArray(messages.accountId, [s.accountId]))
    ).length,
    log: (
      await db
        .select()
        .from(activityLogEntries)
        .where(inArray(activityLogEntries.accountId, [s.accountId]))
    ).length,
  });

  it("fills the subject, the text and the HTML with the values", async () => {
    const s = await setup();
    const t = await save(s, {
      subject: "Welcome, {{firstName}}",
      bodyText: "Hello {{firstName}}. Your plan is {{plan|free}}.",
      bodyHtml: "<p>Hello {{firstName}}</p>",
    });
    const result = await previewTemplateAs(db, s.key, {
      templateId: t.id,
      values: { firstName: "Asha", plan: "pro" },
    });
    expect(result).toEqual({
      ok: true,
      preview: {
        id: t.id,
        subject: "Welcome, Asha",
        text: "Hello Asha. Your plan is pro.",
        html: "<p>Hello Asha</p>",
      },
    });
  });

  it("gives html null for a template with no HTML", async () => {
    const s = await setup();
    const t = await save(s, { subject: "Hi", bodyText: "Hello" });
    const result = await previewTemplateAs(db, s.key, { templateId: t.id });
    expect(result).toMatchObject({
      ok: true,
      preview: { html: null, subject: "Hi", text: "Hello" },
    });
  });

  it("uses the fallback when there is no value, and the value when there is one", async () => {
    const s = await setup();
    const t = await save(s, { subject: "Hi {{name|friend}}", bodyText: "Hi {{name|friend}}" });
    const none = await previewTemplateAs(db, s.key, { templateId: t.id });
    const some = await previewTemplateAs(db, s.key, { templateId: t.id, values: { name: "Asha" } });
    expect(none).toMatchObject({ ok: true, preview: { subject: "Hi friend" } });
    expect(some).toMatchObject({ ok: true, preview: { subject: "Hi Asha" } });
  });

  it("escapes a value in the HTML, and not in the text", async () => {
    const s = await setup();
    const t = await save(s, {
      subject: "Hi",
      bodyText: "Hi {{name}}",
      bodyHtml: "<p>Hi {{name}}</p>",
    });
    const result = await previewTemplateAs(db, s.key, {
      templateId: t.id,
      values: { name: "<b>A&B</b>" },
    });
    expect(result).toMatchObject({
      ok: true,
      preview: { text: "Hi <b>A&B</b>", html: "<p>Hi &lt;b&gt;A&amp;B&lt;/b&gt;</p>" },
    });
  });

  it("never fills a placeholder that is inside a value", async () => {
    const s = await setup();
    const t = await save(s, { subject: "Hi", bodyText: "{{a}} {{b}}" });
    const result = await previewTemplateAs(db, s.key, {
      templateId: t.id,
      values: { a: "{{b}}", b: "two" },
    });
    expect(result).toMatchObject({ ok: true, preview: { text: "{{b}} two" } });
  });

  it("is the same words that a send would use: the same refusal for a name with no value", async () => {
    const s = await setup();
    const t = await save(s, { subject: "Hi {{firstName}}", bodyText: "Plan {{plan}}" });
    const result = await previewTemplateAs(db, s.key, { templateId: t.id });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_template_values", field: "values" },
    });
    if (!result.ok) {
      expect(result.error.message).toContain("firstName");
      expect(result.error.message).toContain("plan");
    }
  });

  it("refuses too many values, a bad name and a bad value, in the same way as a send", async () => {
    const s = await setup();
    const t = await save(s, { subject: "Hi", bodyText: "Hello" });
    const many = Object.fromEntries(
      Array.from({ length: MAX_TEMPLATE_VALUES + 1 }, (_, i) => [`n${i}`, "x"]),
    );
    expect(await previewTemplateAs(db, s.key, { templateId: t.id, values: many })).toMatchObject({
      ok: false,
      error: { code: "invalid_template_values", field: "values" },
    });
    for (const values of [{ "1bad": "x" }, { "has space": "x" }, { "": "x" }]) {
      expect(await previewTemplateAs(db, s.key, { templateId: t.id, values })).toMatchObject({
        ok: false,
        error: { code: "invalid_template_values", field: "values" },
      });
    }
    for (const value of ["", "a\nb", "x".repeat(MAX_TEMPLATE_VALUE_LENGTH + 1)]) {
      expect(
        await previewTemplateAs(db, s.key, { templateId: t.id, values: { name: value } }),
      ).toMatchObject({
        ok: false,
        error: { code: "invalid_template_values", field: "values.name" },
      });
    }
    // The longest value is fine.
    expect(
      await previewTemplateAs(db, s.key, {
        templateId: t.id,
        values: { name: "x".repeat(MAX_TEMPLATE_VALUE_LENGTH) },
      }),
    ).toMatchObject({ ok: true });
  });

  it("never repeats a value in an error", async () => {
    const s = await setup();
    const t = await save(s, { subject: "Hi", bodyText: "Hello" });
    const result = await previewTemplateAs(db, s.key, {
      templateId: t.id,
      values: { name: "secret-value\nsecond" },
    });
    expect(JSON.stringify(result)).not.toContain("secret-value");
  });

  it("needs the templates:read scope, and a key that only writes is refused before the ID is read", async () => {
    const s = await setup(["templates:write", "emails:send"]);
    const t = await save(s, { subject: "Hi", bodyText: "Hello" });
    for (const templateId of [t.id, "tpl_doesnotexistdoesnotex", "nonsense"]) {
      expect(await previewTemplateAs(db, s.key, { templateId })).toEqual({
        ok: false,
        error: {
          code: "missing_scope",
          message: "This API key cannot read templates. Use a key with the templates:read scope.",
        },
      });
    }
  });

  it("gives template_not_found for an ID that is not there, is not an ID, or is in another account", async () => {
    const a = await setup();
    const b = await setup();
    const theirs = await save(b, { subject: "Hi", bodyText: "Hello" });
    const missing = await previewTemplateAs(db, a.key, { templateId: "tpl_doesnotexistdoesnotex" });
    const foreign = await previewTemplateAs(db, a.key, { templateId: theirs.id });
    const nonsense = await previewTemplateAs(db, a.key, { templateId: "nonsense" });
    expect(missing).toMatchObject({
      ok: false,
      error: { code: "template_not_found", field: "id" },
    });
    // The same answer for another account's template, so a key cannot find out if an ID exists.
    expect(foreign).toEqual(missing);
    expect(nonsense).toEqual(missing);
  });

  it("never shows another account's words, even with the right ID", async () => {
    const a = await setup();
    const b = await setup();
    const theirs = await save(b, { subject: "Secret subject", bodyText: "Secret words" });
    const result = await previewTemplateAs(db, a.key, { templateId: theirs.id });
    expect(JSON.stringify(result)).not.toContain("Secret");
  });

  it("sends nothing, saves nothing and writes no log entry", async () => {
    const s = await setup();
    const t = await save(s, { subject: "Hi {{name}}", bodyText: "Hello {{name}}" });
    const before = await count(s);
    await previewTemplateAs(db, s.key, { templateId: t.id, values: { name: "Asha" } });
    await previewTemplateAs(db, s.key, { templateId: t.id });
    await previewTemplateAs(db, s.key, { templateId: "tpl_doesnotexistdoesnotex" });
    expect(await count(s)).toEqual(before);
    // The template itself is as it was.
    const [row] = await db
      .select()
      .from(templates)
      .where(inArray(templates.id, [t.id]));
    expect(row?.subject).toBe("Hi {{name}}");
    expect(row?.updatedAt).toEqual(t.updatedAt);
  });

  it("does not fill the built-in name email by itself, so a preview needs it in values", async () => {
    const s = await setup();
    const t = await save(s, { subject: "Hi", bodyText: "Mail to {{email}}" });
    expect(await previewTemplateAs(db, s.key, { templateId: t.id })).toMatchObject({
      ok: false,
      error: { code: "invalid_template_values" },
    });
    expect(
      await previewTemplateAs(db, s.key, { templateId: t.id, values: { email: "a@example.org" } }),
    ).toMatchObject({ ok: true, preview: { text: "Mail to a@example.org" } });
  });
});

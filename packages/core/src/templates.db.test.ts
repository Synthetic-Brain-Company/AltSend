import {
  accounts,
  activityLogEntries,
  apiKeys,
  broadcasts,
  contacts,
  createDb,
  domains,
  eq,
  inArray,
  messages,
  senderIdentities,
  templates,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type ApiKeyScope, authenticateApiKey, createApiKey, type KeyCaller } from "./api-keys.js";
import { bodyKey } from "./body-store.js";
import { previewBroadcastAs } from "./broadcast-tools.js";
import { createBroadcastDraftAs, getBroadcastAs, updateBroadcastDraftAs } from "./broadcasts.js";
import { sendTransactionalAs } from "./send-transactional-as.js";
import {
  createTemplateAs,
  getTemplateAs,
  listTemplatesAs,
  MAX_TEMPLATE_HTML_LENGTH,
  MAX_TEMPLATE_NAME_LENGTH,
  MAX_TEMPLATE_SUBJECT_LENGTH,
  MAX_TEMPLATE_TEXT_LENGTH,
  MAX_TEMPLATE_VALUES,
  updateTemplateAs,
} from "./templates.js";
import { makeMemoryBodyStore } from "./test-support.js";

// Templates (D-125): saved, read, changed, used for one send and used for a broadcast draft. Needs
// a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const ALL: ApiKeyScope[] = [
  "templates:read",
  "templates:write",
  "emails:send",
  "broadcasts:write",
  "broadcasts:read",
];

describe("templates", () => {
  const { db, close } = createDb(connectionString);
  const memory = makeMemoryBodyStore();
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let counter = 0;

  async function makeKey(
    accountId: string,
    scopes: ApiKeyScope[],
    controls: Record<string, unknown> = {},
  ): Promise<KeyCaller> {
    const made = await createApiKey(db, {
      accountId,
      actor: { type: "person", id: "usr_exampleuser" },
      name: "Example key",
      scopes,
      ...controls,
    });
    if (!made.ok) throw new Error("Setup failed.");
    const auth = await authenticateApiKey(db, made.key.secret);
    if (!auth.ok) throw new Error("Setup failed.");
    return auth.caller;
  }

  // An account with a verified domain and a sender on it, and a key with the scopes.
  async function setup(scopes: ApiKeyScope[] = ALL, controls: Record<string, unknown> = {}) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Templates ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `tp${counter}-${run}.example.com`,
        status: "verified",
      })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId: account.id,
        domainId: domain.id,
        fromEmail: `news@${domain.name}`,
        fromName: "Example News",
      })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    const key = await makeKey(account.id, scopes, controls);
    return { accountId: account.id, domain, sender, key };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  const good = (extra: Record<string, unknown> = {}) => ({
    name: "Welcome",
    subject: "Welcome, {{firstName|friend}}",
    bodyText: "Hello {{firstName|friend}}.\nYour address is {{email}}.",
    ...extra,
  });
  async function make(s: Setup, extra: Record<string, unknown> = {}) {
    const result = await createTemplateAs(db, s.key, good(extra));
    if (!result.ok) throw new Error(`Setup failed: ${result.error.code}.`);
    return result.template;
  }
  const logOf = async (accountId: string) =>
    (await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId)))
      .filter((entry) => entry.action.startsWith("template."))
      .map((entry) => entry.action);
  const rowOf = async (id: string) => {
    const [row] = await db.select().from(templates).where(eq(templates.id, id));
    return row;
  };

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(messages).where(inArray(messages.accountId, accountIds));
      await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
      await db.delete(templates).where(inArray(templates.accountId, accountIds));
      await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
      await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
      await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
      await db.delete(domains).where(inArray(domains.accountId, accountIds));
      await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    await close();
  });

  describe("createTemplateAs", () => {
    it("saves a template, logs it by ID only, and trims the name and the subject", async () => {
      const s = await setup();
      const result = await createTemplateAs(db, s.key, good({ name: "  Welcome  " }));
      if (!result.ok) throw new Error("This should work.");
      expect(result.created).toBe(true);
      expect(result.template).toMatchObject({
        name: "Welcome",
        subject: "Welcome, {{firstName|friend}}",
        bodyHtml: null,
      });
      expect(result.template.id).toMatch(/^tpl_[0-9A-Za-z]{24}$/);
      expect(await logOf(s.accountId)).toEqual(["template.created"]);
      const entries = await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, s.accountId));
      const entry = entries.find((one) => one.action === "template.created");
      expect(entry).toMatchObject({
        actorType: "key",
        actorId: s.key.keyId,
        targetType: "template",
        targetId: result.template.id,
      });
      // No word of the template is in the log.
      expect(JSON.stringify(entry)).not.toContain("Welcome");
    });

    it("keeps the HTML when it is given", async () => {
      const s = await setup();
      const template = await make(s, { bodyHtml: "<p>Hello {{firstName|friend}}</p>" });
      expect(template.bodyHtml).toBe("<p>Hello {{firstName|friend}}</p>");
    });

    it("refuses a key without templates:write, and saves nothing", async () => {
      const s = await setup(["templates:read"]);
      const result = await createTemplateAs(db, s.key, good());
      expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
      expect(await db.select().from(templates).where(eq(templates.accountId, s.accountId))).toEqual(
        [],
      );
    });

    it.each([
      ["an empty name", { name: " " }, "name"],
      ["a long name", { name: "x".repeat(MAX_TEMPLATE_NAME_LENGTH + 1) }, "name"],
      ["a name with a line break", { name: "a\nb" }, "name"],
      ["an empty subject", { subject: " " }, "subject"],
      ["a long subject", { subject: "x".repeat(MAX_TEMPLATE_SUBJECT_LENGTH + 1) }, "subject"],
      ["a subject with a line break", { subject: "a\r\nBcc: x@example.org" }, "subject"],
      ["a subject with an open placeholder", { subject: "Hi {{firstName" }, "subject"],
      ["an empty text", { bodyText: " " }, "bodyText"],
      ["a long text", { bodyText: "x".repeat(MAX_TEMPLATE_TEXT_LENGTH + 1) }, "bodyText"],
      ["a text with a control character", { bodyText: "a\u0007b" }, "bodyText"],
      ["a text with a bad placeholder name", { bodyText: "Hi {{1st}}" }, "bodyText"],
      ["a text with a placeholder that has no end", { bodyText: "Hi {{name" }, "bodyText"],
      ["a long HTML", { bodyHtml: "x".repeat(MAX_TEMPLATE_HTML_LENGTH + 1) }, "bodyHtml"],
      ["an HTML with a bad fallback", { bodyHtml: "<p>{{a|b|c}}</p>" }, "bodyHtml"],
    ])("refuses %s, names the field and saves nothing", async (_label, extra, field) => {
      const s = await setup();
      const result = await createTemplateAs(db, s.key, good(extra));
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_template", field } });
      expect(await db.select().from(templates).where(eq(templates.accountId, s.accountId))).toEqual(
        [],
      );
      expect(await logOf(s.accountId)).toEqual([]);
    });

    it("gives the first template again for the same Idempotency-Key, and logs once", async () => {
      const s = await setup();
      const first = await createTemplateAs(db, s.key, good({ idempotencyKey: "tpl-key-1" }));
      const second = await createTemplateAs(
        db,
        s.key,
        good({ name: "Other", idempotencyKey: "tpl-key-1" }),
      );
      if (!first.ok || !second.ok) throw new Error("This should work.");
      expect(first.created).toBe(true);
      expect(second.created).toBe(false);
      expect(second.template.id).toBe(first.template.id);
      expect(second.template.name).toBe("Welcome");
      expect(await logOf(s.accountId)).toEqual(["template.created"]);
    });

    it("lets two accounts use the same Idempotency-Key", async () => {
      const a = await setup();
      const b = await setup();
      const first = await createTemplateAs(db, a.key, good({ idempotencyKey: "tpl-key-2" }));
      const second = await createTemplateAs(db, b.key, good({ idempotencyKey: "tpl-key-2" }));
      if (!first.ok || !second.ok) throw new Error("This should work.");
      expect(second.created).toBe(true);
      expect(second.template.id).not.toBe(first.template.id);
    });

    it("gives one template for two calls with the same key at the same moment", async () => {
      const s = await setup();
      const both = await Promise.all([
        createTemplateAs(db, s.key, good({ idempotencyKey: "tpl-key-3" })),
        createTemplateAs(db, s.key, good({ idempotencyKey: "tpl-key-3" })),
      ]);
      if (!both[0]?.ok || !both[1]?.ok) throw new Error("This should work.");
      expect(both[0].template.id).toBe(both[1].template.id);
      expect([both[0].created, both[1].created].sort()).toEqual([false, true]);
      expect(
        await db.select().from(templates).where(eq(templates.accountId, s.accountId)),
      ).toHaveLength(1);
    });

    it("stops at the daily limit of the key", async () => {
      const s = await setup(ALL, { dailyWriteLimit: 1 });
      expect((await createTemplateAs(db, s.key, good())).ok).toBe(true);
      const result = await createTemplateAs(db, s.key, good());
      expect(result).toMatchObject({ ok: false, error: { code: "key_limit_reached" } });
      expect(
        await db.select().from(templates).where(eq(templates.accountId, s.accountId)),
      ).toHaveLength(1);
    });
  });

  describe("reading templates", () => {
    it("reads one template with its words, and lists the newest first without the words", async () => {
      const s = await setup();
      const first = await make(s, { name: "First" });
      const second = await make(s, { name: "Second" });
      const one = await getTemplateAs(db, s.key, { templateId: first.id });
      expect(one).toMatchObject({
        ok: true,
        template: { id: first.id, bodyText: first.bodyText, bodyHtml: null },
      });
      const page = await listTemplatesAs(db, s.key, {});
      if (!page.ok) throw new Error("This should work.");
      expect(page.templates.map((one) => one.id)).toEqual([second.id, first.id]);
      expect(page.nextCursor).toBeNull();
      expect(Object.keys(page.templates[0] ?? {}).sort()).toEqual([
        "createdAt",
        "id",
        "name",
        "subject",
        "updatedAt",
      ]);
    });

    it("pages with a cursor, and refuses a bad one", async () => {
      const s = await setup();
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) ids.push((await make(s, { name: `T${i}` })).id);
      const one = await listTemplatesAs(db, s.key, { limit: 2 });
      if (!one.ok || one.nextCursor === null) throw new Error("This should page.");
      expect(one.templates.map((t) => t.id)).toEqual([ids[2], ids[1]]);
      const two = await listTemplatesAs(db, s.key, { limit: 2, cursor: one.nextCursor });
      if (!two.ok) throw new Error("This should work.");
      expect(two.templates.map((t) => t.id)).toEqual([ids[0]]);
      expect(two.nextCursor).toBeNull();
      const bad = await listTemplatesAs(db, s.key, { cursor: "nonsense" });
      expect(bad).toMatchObject({ ok: false });
    });

    it("says not found for a template of another account, a missing one and a bad ID, alike", async () => {
      const a = await setup();
      const b = await setup();
      const theirs = await make(b);
      const expected = { ok: false, error: { code: "template_not_found", field: "id" } };
      expect(await getTemplateAs(db, a.key, { templateId: theirs.id })).toMatchObject(expected);
      expect(await getTemplateAs(db, a.key, { templateId: "tpl_missing" })).toMatchObject(expected);
      expect(await getTemplateAs(db, a.key, { templateId: `tpl_${"0".repeat(24)}` })).toMatchObject(
        expected,
      );
      const list = await listTemplatesAs(db, a.key, {});
      expect(list).toMatchObject({ ok: true, templates: [] });
    });

    it("refuses a key without templates:read", async () => {
      const s = await setup(["templates:write"]);
      const made = await make(s);
      expect(await getTemplateAs(db, s.key, { templateId: made.id })).toMatchObject({
        ok: false,
        error: { code: "missing_scope" },
      });
      expect(await listTemplatesAs(db, s.key, {})).toMatchObject({
        ok: false,
        error: { code: "missing_scope" },
      });
    });

    it("does not log a read", async () => {
      const s = await setup();
      const made = await make(s);
      await getTemplateAs(db, s.key, { templateId: made.id });
      await listTemplatesAs(db, s.key, {});
      expect(await logOf(s.accountId)).toEqual(["template.created"]);
    });
  });

  describe("updateTemplateAs", () => {
    it("changes only the fields that are given, and logs it by ID only", async () => {
      const s = await setup();
      const made = await make(s, { bodyHtml: "<p>Hi</p>" });
      const result = await updateTemplateAs(db, s.key, { templateId: made.id, name: "Renamed" });
      if (!result.ok) throw new Error("This should work.");
      expect(result.changed).toBe(true);
      expect(result.template).toMatchObject({
        name: "Renamed",
        subject: made.subject,
        bodyText: made.bodyText,
        bodyHtml: "<p>Hi</p>",
      });
      expect(result.template.updatedAt.getTime()).toBeGreaterThanOrEqual(made.updatedAt.getTime());
      expect(await logOf(s.accountId)).toEqual(["template.created", "template.updated"]);
    });

    it("takes the HTML away with null", async () => {
      const s = await setup();
      const made = await make(s, { bodyHtml: "<p>Hi</p>" });
      const result = await updateTemplateAs(db, s.key, { templateId: made.id, bodyHtml: null });
      expect(result).toMatchObject({ ok: true, changed: true, template: { bodyHtml: null } });
    });

    it("writes and logs nothing when nothing is different", async () => {
      const s = await setup();
      const made = await make(s);
      const result = await updateTemplateAs(db, s.key, {
        templateId: made.id,
        name: made.name,
        subject: made.subject,
        bodyHtml: null,
      });
      expect(result).toMatchObject({ ok: true, changed: false });
      expect(await logOf(s.accountId)).toEqual(["template.created"]);
      expect((await rowOf(made.id))?.updatedAt).toEqual(made.updatedAt);
    });

    it("refuses a call with no field, a bad field, and a bad placeholder", async () => {
      const s = await setup();
      const made = await make(s);
      expect(await updateTemplateAs(db, s.key, { templateId: made.id })).toMatchObject({
        ok: false,
        error: { code: "invalid_template" },
      });
      expect(
        await updateTemplateAs(db, s.key, { templateId: made.id, subject: "Hi {{x" }),
      ).toMatchObject({ ok: false, error: { code: "invalid_template", field: "subject" } });
      expect(
        await updateTemplateAs(db, s.key, { templateId: made.id, name: "\u202eevil" }),
      ).toMatchObject({ ok: false, error: { code: "invalid_template", field: "name" } });
      expect((await rowOf(made.id))?.subject).toBe(made.subject);
    });

    it("says not found for a template of another account, and leaves it as it was", async () => {
      const a = await setup();
      const b = await setup();
      const theirs = await make(b);
      const result = await updateTemplateAs(db, a.key, { templateId: theirs.id, name: "Mine" });
      expect(result).toMatchObject({ ok: false, error: { code: "template_not_found" } });
      expect((await rowOf(theirs.id))?.name).toBe("Welcome");
      expect(await logOf(a.accountId)).toEqual([]);
    });

    it("refuses a key without templates:write", async () => {
      const s = await setup(["templates:read"]);
      const result = await updateTemplateAs(db, s.key, {
        templateId: `tpl_${"0".repeat(24)}`,
        name: "x",
      });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
    });

    it("does not change a draft that was made from the template before", async () => {
      const s = await setup();
      const made = await make(s);
      const draft = await createBroadcastDraftAs(db, s.key, {
        name: "From template",
        senderId: s.sender.id,
        templateId: made.id,
      });
      if (!draft.ok) throw new Error("This should work.");
      await updateTemplateAs(db, s.key, { templateId: made.id, bodyText: "Changed words." });
      const read = await getBroadcastAs(db, s.key, { broadcastId: draft.broadcast.id });
      expect(read).toMatchObject({ ok: true, broadcast: { bodyText: made.bodyText } });
    });
  });

  describe("an email from a template", () => {
    const mail = (s: Setup, extra: Record<string, unknown> = {}) => ({
      from: `hello@${s.domain.name}`,
      to: `person${Math.random().toString(36).slice(2, 8)}@example.org`,
      ...extra,
    });
    const bodyOf = (messageId: string, s: Setup) =>
      memory.saved.get(bodyKey({ accountId: s.accountId, messageId }));
    const subjectOf = async (messageId: string) =>
      (await db.select().from(messages).where(eq(messages.id, messageId)))[0]?.subject;

    it("fills the subject, the text and the HTML with the values, and sends on the transactional stream", async () => {
      const s = await setup();
      const made = await make(s, {
        bodyHtml: "<p>Hello {{firstName}}, you are in {{city|town}}.</p>",
        subject: "Hi {{firstName}}",
        bodyText: "Hello {{firstName}}, you are in {{city|town}}.",
      });
      const to = `ann-${run}@example.org`;
      const result = await sendTransactionalAs(
        db,
        s.key,
        mail(s, { to, templateId: made.id, values: { firstName: "Ann" } }),
        { bodies: memory },
      );
      if (!result.ok) throw new Error(`This should work: ${result.error.code}.`);
      expect(await subjectOf(result.messageId)).toBe("Hi Ann");
      expect(bodyOf(result.messageId, s)).toEqual({
        text: "Hello Ann, you are in town.",
        html: "<p>Hello Ann, you are in town.</p>",
      });
      const [row] = await db.select().from(messages).where(eq(messages.id, result.messageId));
      expect(row).toMatchObject({ stream: "transactional", status: "queued" });
    });

    it("gives the address as {{email}} without a value", async () => {
      const s = await setup();
      const made = await make(s);
      const to = `Bob-${run}@Example.org`;
      const result = await sendTransactionalAs(
        db,
        s.key,
        mail(s, { to, templateId: made.id, values: { firstName: "Bob" } }),
        { bodies: memory },
      );
      if (!result.ok) throw new Error("This should work.");
      expect(bodyOf(result.messageId, s)?.text).toBe(
        `Hello Bob.\nYour address is ${to.toLowerCase()}.`,
      );
    });

    it("lets a value that the caller gave win over the address", async () => {
      const s = await setup();
      const made = await make(s);
      const result = await sendTransactionalAs(
        db,
        s.key,
        mail(s, { templateId: made.id, values: { email: "other@example.org" } }),
        { bodies: memory },
      );
      if (!result.ok) throw new Error("This should work.");
      expect(bodyOf(result.messageId, s)?.text).toContain("other@example.org");
    });

    it("uses the fallbacks when there are no values", async () => {
      const s = await setup();
      const made = await make(s);
      const result = await sendTransactionalAs(db, s.key, mail(s, { templateId: made.id }), {
        bodies: memory,
      });
      if (!result.ok) throw new Error("This should work.");
      expect(await subjectOf(result.messageId)).toBe("Welcome, friend");
    });

    it("names the placeholders that have no value and no fallback, and sends nothing", async () => {
      const s = await setup();
      const made = await make(s, { bodyText: "Code {{code}} for {{who}}." });
      const before = (await db.select().from(messages).where(eq(messages.accountId, s.accountId)))
        .length;
      const result = await sendTransactionalAs(db, s.key, mail(s, { templateId: made.id }), {
        bodies: memory,
      });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_template_values", field: "values" },
      });
      if (result.ok) throw new Error("This should fail.");
      expect(result.error.message).toContain("code, who");
      expect(
        (await db.select().from(messages).where(eq(messages.accountId, s.accountId))).length,
      ).toBe(before);
    });

    it("escapes a value in the HTML, and does not fill a value again", async () => {
      const s = await setup();
      const made = await make(s, {
        subject: "Note",
        bodyText: "Name: {{name}}",
        bodyHtml: "<p>Name: {{name}}</p>",
      });
      const result = await sendTransactionalAs(
        db,
        s.key,
        mail(s, { templateId: made.id, values: { name: "<b>Ann</b> {{email}}" } }),
        { bodies: memory },
      );
      if (!result.ok) throw new Error("This should work.");
      expect(bodyOf(result.messageId, s)).toEqual({
        text: "Name: <b>Ann</b> {{email}}",
        html: "<p>Name: &lt;b&gt;Ann&lt;/b&gt; {{email}}</p>",
      });
    });

    it("refuses a value with a line break, so a value cannot add a header to the subject", async () => {
      const s = await setup();
      const made = await make(s);
      const result = await sendTransactionalAs(
        db,
        s.key,
        mail(s, {
          templateId: made.id,
          values: { firstName: "Ann\r\nBcc: someone@example.org" },
        }),
        { bodies: memory },
      );
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_template_values", field: "values.firstName" },
      });
    });

    it.each([
      ["a name that starts with a digit", { "1a": "x" }],
      ["a name with a dash", { "a-b": "x" }],
      ["an empty value", { a: "" }],
      ["a long value", { a: "x".repeat(501) }],
      [
        "too many values",
        Object.fromEntries(
          Array.from({ length: MAX_TEMPLATE_VALUES + 1 }, (_, i) => [`v${i}`, "x"]),
        ),
      ],
    ])("refuses %s", async (_label, values) => {
      const s = await setup();
      const made = await make(s);
      const result = await sendTransactionalAs(
        db,
        s.key,
        mail(s, { templateId: made.id, values }),
        { bodies: memory },
      );
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_template_values" } });
    });

    it("refuses a subject, a text or an HTML together with a template", async () => {
      const s = await setup();
      const made = await make(s);
      for (const extra of [{ subject: "x" }, { text: "x" }, { html: "<p>x</p>" }]) {
        const result = await sendTransactionalAs(
          db,
          s.key,
          mail(s, { templateId: made.id, ...extra }),
          { bodies: memory },
        );
        expect(result).toMatchObject({
          ok: false,
          error: { code: "invalid_template_values", field: "templateId" },
        });
      }
    });

    it("refuses values without a template, and a missing subject without a template", async () => {
      const s = await setup();
      expect(
        await sendTransactionalAs(
          db,
          s.key,
          mail(s, { subject: "x", text: "x", values: { a: "b" } }),
          {
            bodies: memory,
          },
        ),
      ).toMatchObject({ ok: false, error: { code: "invalid_template_values", field: "values" } });
      expect(
        await sendTransactionalAs(db, s.key, mail(s, { text: "x" }), { bodies: memory }),
      ).toMatchObject({ ok: false, error: { code: "invalid_subject", field: "subject" } });
    });

    it("says template_not_found for a template of another account, and sends nothing", async () => {
      const a = await setup();
      const b = await setup();
      const theirs = await make(b);
      const result = await sendTransactionalAs(db, a.key, mail(a, { templateId: theirs.id }), {
        bodies: memory,
      });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "template_not_found", field: "templateId" },
      });
      expect(await db.select().from(messages).where(eq(messages.accountId, a.accountId))).toEqual(
        [],
      );
    });

    it("needs no scope beyond emails:send to use a template", async () => {
      const s = await setup();
      const made = await make(s);
      // A second key of the same account, with only emails:send. It cannot read the template, and
      // it can still send with it. This is the rule of D-125.
      const sender = await makeKey(s.accountId, ["emails:send"]);
      expect(await getTemplateAs(db, sender, { templateId: made.id })).toMatchObject({
        ok: false,
        error: { code: "missing_scope" },
      });
      const result = await sendTransactionalAs(db, sender, mail(s, { templateId: made.id }), {
        bodies: memory,
      });
      expect(result.ok).toBe(true);
    });
  });

  describe("a broadcast draft from a template", () => {
    it("copies the subject and the words of the template", async () => {
      const s = await setup();
      const made = await make(s, { bodyHtml: "<p>Hi {{firstName|friend}}</p>" });
      const result = await createBroadcastDraftAs(db, s.key, {
        name: "From template",
        senderId: s.sender.id,
        templateId: made.id,
      });
      if (!result.ok) throw new Error(`This should work: ${result.error.code}.`);
      expect(result.broadcast).toMatchObject({
        subject: made.subject,
        bodyText: made.bodyText,
        bodyHtml: "<p>Hi {{firstName|friend}}</p>",
      });
    });

    it("lets the call replace the subject, the text or the HTML of the template", async () => {
      const s = await setup();
      const made = await make(s, { bodyHtml: "<p>Hi</p>" });
      const result = await createBroadcastDraftAs(db, s.key, {
        name: "Changed",
        senderId: s.sender.id,
        templateId: made.id,
        subject: "Own subject",
        bodyHtml: null,
      });
      if (!result.ok) throw new Error("This should work.");
      expect(result.broadcast).toMatchObject({
        subject: "Own subject",
        bodyText: made.bodyText,
        bodyHtml: null,
      });
    });

    it("says template_not_found for a template of another account", async () => {
      const a = await setup();
      const b = await setup();
      const theirs = await make(b);
      const result = await createBroadcastDraftAs(db, a.key, {
        name: "Theirs",
        senderId: a.sender.id,
        templateId: theirs.id,
      });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "template_not_found", field: "templateId" },
      });
      expect(
        await db.select().from(broadcasts).where(eq(broadcasts.accountId, a.accountId)),
      ).toEqual([]);
    });

    it("needs a subject and a text from the call or from a template", async () => {
      const s = await setup();
      expect(
        await createBroadcastDraftAs(db, s.key, {
          name: "No words",
          senderId: s.sender.id,
          bodyText: "x",
        }),
      ).toMatchObject({ ok: false, error: { code: "invalid_broadcast", field: "subject" } });
      expect(
        await createBroadcastDraftAs(db, s.key, {
          name: "No words",
          senderId: s.sender.id,
          subject: "x",
        }),
      ).toMatchObject({ ok: false, error: { code: "invalid_broadcast", field: "bodyText" } });
    });

    it("needs a fallback for every placeholder except {{email}}, in a draft", async () => {
      const s = await setup();
      const bad = await createBroadcastDraftAs(db, s.key, {
        name: "No fallback",
        senderId: s.sender.id,
        subject: "Hi {{firstName}}",
        bodyText: "Hello",
      });
      expect(bad).toMatchObject({
        ok: false,
        error: { code: "invalid_broadcast", field: "subject" },
      });
      const text = await createBroadcastDraftAs(db, s.key, {
        name: "No fallback",
        senderId: s.sender.id,
        subject: "Hi",
        bodyText: "Hello {{firstName}}",
      });
      expect(text).toMatchObject({
        ok: false,
        error: { code: "invalid_broadcast", field: "bodyText" },
      });
      const html = await createBroadcastDraftAs(db, s.key, {
        name: "No fallback",
        senderId: s.sender.id,
        subject: "Hi",
        bodyText: "Hello",
        bodyHtml: "<p>{{lastName}}</p>",
      });
      expect(html).toMatchObject({
        ok: false,
        error: { code: "invalid_broadcast", field: "bodyHtml" },
      });
      const fine = await createBroadcastDraftAs(db, s.key, {
        name: "Fine",
        senderId: s.sender.id,
        subject: "Hi {{firstName|friend}}",
        bodyText: "Hello {{email}}",
      });
      expect(fine.ok).toBe(true);
    });

    it("applies the same rule when a draft is changed", async () => {
      const s = await setup();
      const draft = await createBroadcastDraftAs(db, s.key, {
        name: "Plain",
        senderId: s.sender.id,
        subject: "Hi",
        bodyText: "Hello",
      });
      if (!draft.ok) throw new Error("This should work.");
      const result = await updateBroadcastDraftAs(db, s.key, {
        broadcastId: draft.broadcast.id,
        bodyText: "Hello {{firstName}}",
      });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_broadcast", field: "bodyText" },
      });
    });

    it("makes a draft from a template that was saved with no fallback only when the call fixes it", async () => {
      const s = await setup();
      const made = await make(s, { subject: "Hi {{firstName}}" });
      const direct = await createBroadcastDraftAs(db, s.key, {
        name: "Needs fix",
        senderId: s.sender.id,
        templateId: made.id,
      });
      expect(direct).toMatchObject({
        ok: false,
        error: { code: "invalid_broadcast", field: "subject" },
      });
      const fixed = await createBroadcastDraftAs(db, s.key, {
        name: "Fixed",
        senderId: s.sender.id,
        templateId: made.id,
        subject: "Hi there",
        bodyText: "Hello {{firstName|friend}}",
      });
      expect(fixed.ok).toBe(true);
    });
  });

  describe("previewing a draft with placeholders", () => {
    it("shows the fallbacks and a made-up address, and keeps the placeholders in the draft", async () => {
      const s = await setup();
      const made = await make(s, {
        subject: "Hi {{firstName|friend}}",
        bodyText: "Hello {{firstName|friend}}. Sent to {{email}}.",
        bodyHtml: "<p>Hello {{firstName|<b>friend</b>}}</p>",
      });
      const draft = await createBroadcastDraftAs(db, s.key, {
        name: "Preview",
        senderId: s.sender.id,
        templateId: made.id,
      });
      if (!draft.ok) throw new Error("This should work.");
      const preview = await previewBroadcastAs(db, s.key, { broadcastId: draft.broadcast.id });
      if (!preview.ok) throw new Error("This should work.");
      expect(preview.preview).toMatchObject({
        subject: "Hi friend",
        text: "Hello friend. Sent to reader@example.org.",
        html: "<p>Hello &lt;b&gt;friend&lt;/b&gt;</p>",
        problems: [],
      });
      const saved = await getBroadcastAs(db, s.key, { broadcastId: draft.broadcast.id });
      expect(saved).toMatchObject({
        ok: true,
        broadcast: { subject: "Hi {{firstName|friend}}" },
      });
    });
  });
});

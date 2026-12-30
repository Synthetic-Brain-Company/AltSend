import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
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
import worker from "./index.js";

// Templates (D-125) in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding. Needs a migrated Postgres: set DATABASE_URL.

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    MAX_REQUEST_BYTES: "100000",
    TRANSACTIONAL_QUEUE: { send: async () => {} },
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function call(method: string, path: string, secret: string, body?: unknown) {
  const ctx = {
    waitUntil: () => {},
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request(`https://api.example.test${path}`, {
      method,
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    makeEnv(),
    ctx,
  );
  return { status: response.status, body: JSON.parse(await response.text()) as unknown };
}

describe("templates in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let counter = 0;

  const SCOPES = [
    "templates:read",
    "templates:write",
    "emails:send",
    "broadcasts:write",
    "broadcasts:read",
  ];
  async function setupAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Templates Door ${run} ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `tw${counter}-${run}.example.com`,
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
    const made = await createApiKey(db, {
      accountId: account.id,
      actor: { type: "system" },
      name: "Example key",
      scopes: SCOPES,
    });
    if (!made.ok) throw new Error("Setup failed.");
    return { accountId: account.id, domain, sender, secret: made.key.secret };
  }

  afterAll(async () => {
    await db.delete(messages).where(inArray(messages.accountId, accountIds));
    await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
    await db.delete(templates).where(inArray(templates.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
    await db.delete(domains).where(inArray(domains.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("saves, reads, lists and changes a template", async () => {
    const s = await setupAccount();
    const created = await call("POST", "/v1/templates", s.secret, {
      name: "Welcome",
      subject: "Hi {{firstName|friend}}",
      bodyText: "Hello {{firstName|friend}}",
    });
    expect(created.status).toBe(201);
    const made = created.body as { id: string; created: boolean };
    expect(made).toMatchObject({ created: true, bodyHtml: null });
    expect(made.id).toMatch(/^tpl_[0-9A-Za-z]{24}$/);

    const read = await call("GET", `/v1/templates/${made.id}`, s.secret);
    expect(read.body).toMatchObject({ id: made.id, bodyText: "Hello {{firstName|friend}}" });

    const list = await call("GET", "/v1/templates", s.secret);
    expect(list.body).toMatchObject({ data: [{ id: made.id }], nextCursor: null });
    expect(JSON.stringify(list.body)).not.toContain("bodyText");

    const changed = await call("PATCH", `/v1/templates/${made.id}`, s.secret, { name: "Hello" });
    expect(changed.body).toMatchObject({ name: "Hello", changed: true });
    const same = await call("PATCH", `/v1/templates/${made.id}`, s.secret, { name: "Hello" });
    expect(same.body).toMatchObject({ changed: false });
  });

  it("says 400 for a bad placeholder and 404 for another account's template", async () => {
    const a = await setupAccount();
    const b = await setupAccount();
    const bad = await call("POST", "/v1/templates", a.secret, {
      name: "Bad",
      subject: "Hi {{",
      bodyText: "x",
    });
    expect(bad).toMatchObject({
      status: 400,
      body: { error: { code: "invalid_template", field: "subject" } },
    });
    const theirs = await call("POST", "/v1/templates", b.secret, {
      name: "Theirs",
      subject: "x",
      bodyText: "x",
    });
    const id = (theirs.body as { id: string }).id;
    for (const [method, body] of [
      ["GET", undefined],
      ["PATCH", { name: "Mine" }],
    ] as const) {
      const answer = await call(method, `/v1/templates/${id}`, a.secret, body);
      expect(answer).toMatchObject({
        status: 404,
        body: { error: { code: "template_not_found" } },
      });
    }
  });

  it("sends an email from a template, and makes a broadcast draft from one", async () => {
    const s = await setupAccount();
    const tpl = await call("POST", "/v1/templates", s.secret, {
      name: "Welcome",
      subject: "Hi {{firstName|friend}}",
      bodyText: "Hello {{firstName|friend}}, written to {{email}}.",
    });
    const id = (tpl.body as { id: string }).id;
    const sent = await call("POST", "/v1/emails", s.secret, {
      from: `hello@${s.domain.name}`,
      to: `ann-${run}@example.org`,
      templateId: id,
      values: { firstName: "Ann" },
    });
    expect(sent.status).toBe(202);
    const [row] = await db
      .select()
      .from(messages)
      .where(eq(messages.id, (sent.body as { id: string }).id));
    expect(row).toMatchObject({ subject: "Hi Ann", stream: "transactional", status: "queued" });

    const draft = await call("POST", "/v1/broadcasts", s.secret, {
      name: "News",
      senderId: s.sender.id,
      templateId: id,
    });
    expect(draft.status).toBe(201);
    expect(draft.body).toMatchObject({
      subject: "Hi {{firstName|friend}}",
      status: "draft",
    });

    const missing = await call("POST", "/v1/emails", s.secret, {
      from: `hello@${s.domain.name}`,
      to: `ann-${run}@example.org`,
      templateId: `tpl_${"0".repeat(24)}`,
    });
    expect(missing).toMatchObject({
      status: 404,
      body: { error: { code: "template_not_found", field: "templateId" } },
    });
  });
});

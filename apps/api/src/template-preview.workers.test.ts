import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  contacts,
  createDb,
  eq,
  inArray,
  messages,
  templates,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The template preview (D-137) in the real Cloudflare runtime: the Worker, Hono, core and a real
// Postgres through a Hyperdrive binding. Needs a migrated Postgres: set DATABASE_URL.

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

describe("the template preview in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let counter = 0;

  async function setupAccount(scopes = ["templates:read", "templates:write"]) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Template Preview ${run} ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const made = await createApiKey(db, {
      accountId: account.id,
      actor: { type: "system" },
      name: "Example key",
      scopes,
    });
    if (!made.ok) throw new Error("Setup failed.");
    return { accountId: account.id, secret: made.key.secret };
  }

  async function save(secret: string, body: object) {
    const created = await call("POST", "/v1/templates", secret, { name: "Welcome", ...body });
    expect(created.status).toBe(201);
    return (created.body as { id: string }).id;
  }

  afterAll(async () => {
    await db.delete(messages).where(inArray(messages.accountId, accountIds));
    await db.delete(templates).where(inArray(templates.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("fills a saved template with the values, and changes nothing", async () => {
    const s = await setupAccount();
    const id = await save(s.secret, {
      subject: "Hi {{firstName|friend}}",
      bodyText: "Hello {{firstName|friend}}. Plan: {{plan}}.",
      bodyHtml: "<p>Hello {{firstName|friend}}</p>",
    });
    const before = await db.select().from(templates).where(eq(templates.id, id));
    const logBefore = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, s.accountId));

    const shown = await call("POST", `/v1/templates/${id}/preview`, s.secret, {
      values: { firstName: "Asha", plan: "pro" },
    });
    expect(shown).toEqual({
      status: 200,
      body: {
        id,
        subject: "Hi Asha",
        text: "Hello Asha. Plan: pro.",
        html: "<p>Hello Asha</p>",
      },
    });
    expect(await db.select().from(templates).where(eq(templates.id, id))).toEqual(before);
    expect(
      await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, s.accountId)),
    ).toEqual(logBefore);
    expect(await db.select().from(messages).where(eq(messages.accountId, s.accountId))).toEqual([]);
  });

  it("names the values that are missing, and does not show a value", async () => {
    const s = await setupAccount();
    const id = await save(s.secret, { subject: "Hi {{firstName}}", bodyText: "Plan {{plan}}" });
    const shown = await call("POST", `/v1/templates/${id}/preview`, s.secret, {
      values: { other: "secret-value" },
    });
    expect(shown.status).toBe(400);
    expect(shown.body).toMatchObject({
      error: { code: "invalid_template_values", field: "values" },
    });
    const text = JSON.stringify(shown.body);
    expect(text).toContain("firstName");
    expect(text).toContain("plan");
    expect(text).not.toContain("secret-value");
  });

  it("answers 404 for another account's template, in the same way as for one that is not there", async () => {
    const a = await setupAccount();
    const b = await setupAccount();
    const theirs = await save(b.secret, { subject: "Secret subject", bodyText: "Secret words" });
    const foreign = await call("POST", `/v1/templates/${theirs}/preview`, a.secret, {});
    const missing = await call("POST", `/v1/templates/tpl_${"z".repeat(24)}/preview`, a.secret, {});
    expect(foreign.status).toBe(404);
    expect(foreign).toEqual(missing);
    expect(JSON.stringify(foreign.body)).not.toContain("Secret");
  });

  it("needs the templates:read scope", async () => {
    const s = await setupAccount(["templates:write"]);
    const id = await save(s.secret, { subject: "Hi", bodyText: "Hello" });
    const shown = await call("POST", `/v1/templates/${id}/preview`, s.secret, {});
    expect(shown.status).toBe(403);
    expect(shown.body).toMatchObject({ error: { code: "missing_scope" } });
  });

  it("answers 405 to GET with Allow: POST", async () => {
    const s = await setupAccount();
    const id = await save(s.secret, { subject: "Hi", bodyText: "Hello" });
    const ctx = {
      waitUntil: () => {},
      passThroughException: () => {},
    } as unknown as ExecutionContext;
    const response = await worker.fetch(
      new Request(`https://api.example.test/v1/templates/${id}/preview`, {
        headers: { authorization: `Bearer ${s.secret}` },
      }),
      makeEnv(),
      ctx,
    );
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  });
});

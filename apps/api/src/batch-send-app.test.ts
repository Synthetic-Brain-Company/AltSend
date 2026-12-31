import type { AuthenticateResult, KeyCaller, SendAsInput } from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp, MAX_BATCH_EMAILS } from "./app.js";

// POST /v1/emails/batch, with every other dependency left out (D-119). A route that calls one that
// is not listed here fails the test.
const SECRET = `sk_${"A".repeat(43)}`;
const SENDER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_sender",
  scopes: ["emails:send"],
};
const CONTACT = `ctc_${"z".repeat(24)}`;
const email = (n: number) => ({
  from: "hello@example.com",
  to: `person${n}@example.org`,
  subject: `Hello ${n}`,
  text: `Body ${n}`,
});

type SendResult = Awaited<ReturnType<AppDeps["send"]>>;

function makeApp(
  options: {
    caller?: KeyCaller;
    send?: (caller: KeyCaller, input: SendAsInput, index: number) => Promise<SendResult>;
    enqueue?: (job: { accountId: string; messageId: string }, index: number) => Promise<void>;
    maxRequestBytes?: number;
  } = {},
) {
  const sent: { caller: KeyCaller; input: SendAsInput }[] = [];
  const queued: { accountId: string; messageId: string }[] = [];
  let enqueueCalls = 0;
  const deps = {
    maxRequestBytes: options.maxRequestBytes ?? 100_000,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: options.caller ?? SENDER }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    send: async (caller: KeyCaller, input: SendAsInput): Promise<SendResult> => {
      const index = sent.length;
      sent.push({ caller, input });
      if (options.send) return options.send(caller, input, index);
      return {
        ok: true,
        messageId: `msg_${"a".repeat(23)}${index}`,
        contactId: CONTACT,
        duplicate: false,
      };
    },
    enqueue: async (job: { accountId: string; messageId: string }) => {
      const index = enqueueCalls++;
      if (options.enqueue) await options.enqueue(job, index);
      queued.push(job);
    },
  } as unknown as AppDeps;
  const app = createApp(deps);
  const call = (
    body: string | undefined,
    headers: Record<string, string> = {},
    auth: string | null = `Bearer ${SECRET}`,
    method = "POST",
  ) =>
    app.request("/v1/emails/batch", {
      method,
      headers: {
        ...(auth === null ? {} : { authorization: auth }),
        "content-type": "application/json",
        ...headers,
      },
      ...(body === undefined ? {} : { body }),
    });
  return { sent, queued, call };
}

type Answer = {
  results: {
    index: number;
    id?: string;
    status?: string;
    duplicate?: boolean;
    error?: { code: string; message: string; field?: string };
  }[];
  queued: number;
  failed: number;
};

const call2 = (app: ReturnType<typeof makeApp>, emails: unknown[]) =>
  app.call(JSON.stringify({ emails }));

describe("POST /v1/emails/batch", () => {
  it("answers 202 with one answer for each email, in the order sent, and queues each email", async () => {
    const { sent, queued, call } = makeApp();
    const response = await call(JSON.stringify({ emails: [email(0), email(1), email(2)] }));
    expect(response.status).toBe(202);
    const answer = (await response.json()) as Answer;
    expect(answer).toEqual({
      results: [0, 1, 2].map((index) => ({
        index,
        id: `msg_${"a".repeat(23)}${index}`,
        status: "queued",
        duplicate: false,
      })),
      queued: 3,
      failed: 0,
    });
    expect(sent.map((item) => item.input)).toEqual([email(0), email(1), email(2)]);
    expect(sent.every((item) => item.caller === SENDER)).toBe(true);
    expect(queued).toEqual(
      [0, 1, 2].map((index) => ({
        accountId: "acc_example",
        messageId: `msg_${"a".repeat(23)}${index}`,
      })),
    );
  });

  it("passes a reply-to and tags through as given, and checks them before the first save (D-134)", async () => {
    const { sent, call } = makeApp();
    const item = { ...email(0), replyTo: "help@example.com", tags: ["receipt"] };
    await call(JSON.stringify({ emails: [item] }));
    expect(sent.map((entry) => entry.input)).toEqual([item]);

    const second = makeApp();
    const bad = await call2(second, [email(0), { ...email(1), tags: "receipt" }]);
    expect(bad.status).toBe(400);
    expect(second.sent).toEqual([]);
  });

  it("passes senderId, html and text through as given", async () => {
    const { sent, call } = makeApp();
    const item = {
      senderId: `snd_${"b".repeat(24)}`,
      to: "person@example.org",
      subject: "Hi",
      html: "<p>Hi</p>",
      text: "Hi",
    };
    await call(JSON.stringify({ emails: [item] }));
    expect(sent.map((entry) => entry.input)).toEqual([item]);
  });

  it("sends one email at a time, in order, so the answers match the order", async () => {
    const order: string[] = [];
    const { call } = makeApp({
      send: async (_caller, _input, index) => {
        order.push(`start ${index}`);
        await new Promise((resolve) => setTimeout(resolve, index === 0 ? 20 : 0));
        order.push(`end ${index}`);
        return {
          ok: true,
          messageId: `msg_${"c".repeat(23)}${index}`,
          contactId: CONTACT,
          duplicate: false,
        };
      },
    });
    await call(JSON.stringify({ emails: [email(0), email(1)] }));
    expect(order).toEqual(["start 0", "end 0", "start 1", "end 1"]);
  });

  it("gives an error for an email that core refuses, and still sends the others", async () => {
    const { queued, call } = makeApp({
      send: async (_caller, input, index) =>
        input.to === "person1@example.org"
          ? {
              ok: false,
              error: {
                code: "recipient_suppressed",
                message: "This address is suppressed.",
                field: "to",
              },
            }
          : {
              ok: true,
              messageId: `msg_${"d".repeat(23)}${index}`,
              contactId: CONTACT,
              duplicate: false,
            },
    });
    const response = await call(JSON.stringify({ emails: [email(0), email(1), email(2)] }));
    expect(response.status).toBe(202);
    const answer = (await response.json()) as Answer;
    expect(answer.queued).toBe(2);
    expect(answer.failed).toBe(1);
    expect(answer.results[1]).toEqual({
      index: 1,
      error: { code: "recipient_suppressed", message: "This address is suppressed.", field: "to" },
    });
    expect(answer.results[0]?.status).toBe("queued");
    expect(answer.results[2]?.status).toBe("queued");
    // Only the two that were saved are queued.
    expect(queued.map((job) => job.messageId)).toEqual([
      `msg_${"d".repeat(23)}0`,
      `msg_${"d".repeat(23)}2`,
    ]);
  });

  it("says duplicate true for an email that was saved before", async () => {
    const { call } = makeApp({
      send: async (_caller, _input, index) => ({
        ok: true,
        messageId: `msg_${"e".repeat(23)}${index}`,
        contactId: CONTACT,
        duplicate: index === 1,
      }),
    });
    const answer = (await (
      await call(JSON.stringify({ emails: [email(0), email(1)] }))
    ).json()) as Answer;
    expect(answer.results.map((result) => result.duplicate)).toEqual([false, true]);
  });

  it("keeps the ID and gives queue_unavailable for an email that was saved but not queued", async () => {
    const { queued, call } = makeApp({
      enqueue: async (_job, index) => {
        if (index === 1) throw new Error("queue down for the address person1@example.org");
      },
    });
    const response = await call(JSON.stringify({ emails: [email(0), email(1), email(2)] }));
    expect(response.status).toBe(202);
    const text = await response.text();
    const answer = JSON.parse(text) as Answer;
    expect(answer.queued).toBe(2);
    expect(answer.failed).toBe(1);
    expect(answer.results[1]).toMatchObject({
      index: 1,
      id: `msg_${"a".repeat(23)}1`,
      error: { code: "queue_unavailable" },
    });
    expect(answer.results[1]?.status).toBeUndefined();
    // The error of the queue does not reach the answer.
    expect(text).not.toContain("queue down");
    expect(text).not.toContain("person1@example.org");
    expect(queued).toHaveLength(2);
  });

  it("gives internal_error for an email whose save throws, with no detail, and still sends the others", async () => {
    const { queued, call } = makeApp({
      send: async (_caller, _input, index) => {
        if (index === 0) throw new Error("connection to db-host-secret failed");
        return {
          ok: true,
          messageId: `msg_${"f".repeat(23)}${index}`,
          contactId: CONTACT,
          duplicate: false,
        };
      },
    });
    const response = await call(JSON.stringify({ emails: [email(0), email(1)] }));
    expect(response.status).toBe(202);
    const text = await response.text();
    const answer = JSON.parse(text) as Answer;
    expect(answer.results[0]).toMatchObject({ index: 0, error: { code: "internal_error" } });
    expect(answer.results[1]?.status).toBe("queued");
    expect(text).not.toContain("db-host-secret");
    expect(queued).toHaveLength(1);
  });

  it("accepts exactly the most emails, and refuses one more", async () => {
    const full = makeApp();
    const ok = await full.call(
      JSON.stringify({ emails: Array.from({ length: MAX_BATCH_EMAILS }, (_, n) => email(n)) }),
    );
    expect(ok.status).toBe(202);
    expect(full.sent).toHaveLength(MAX_BATCH_EMAILS);
    const over = makeApp();
    const refused = await over.call(
      JSON.stringify({ emails: Array.from({ length: MAX_BATCH_EMAILS + 1 }, (_, n) => email(n)) }),
    );
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({
      error: { code: "invalid_request", field: "emails" },
    });
    expect(over.sent).toEqual([]);
  });

  it("allows 100 emails", () => {
    expect(MAX_BATCH_EMAILS).toBe(100);
  });
});

describe("POST /v1/emails/batch: the body", () => {
  it("refuses a body that is not valid, and saves nothing, not even the emails that were fine", async () => {
    const { sent, queued, call } = makeApp();
    const cases: [string | undefined, string][] = [
      [undefined, ""],
      ["not json", ""],
      ["[]", ""],
      ["{}", "emails"],
      [JSON.stringify({ emails: [] }), "emails"],
      [JSON.stringify({ emails: "x" }), "emails"],
      [JSON.stringify({ emails: [email(0)], extra: 1 }), "extra"],
      [JSON.stringify({ emails: [email(0), { ...email(1), cc: "x@example.org" }] }), "emails.1.cc"],
      [JSON.stringify({ emails: [email(0), email(1), { subject: "No to" }] }), "emails.2.to"],
      [JSON.stringify({ emails: [email(0), { ...email(1), subject: 5 }] }), "emails.1.subject"],
      [JSON.stringify({ emails: [email(0), "text"] }), "emails.1"],
      [JSON.stringify(email(0)), "emails"],
    ];
    for (const [body, field] of cases) {
      const response = await call(body);
      expect(response.status, String(body)).toBe(400);
      const json = (await response.json()) as { error: { code: string; field?: string } };
      expect(json.error.code, String(body)).toBe("invalid_request");
      if (field !== "") expect(json.error.field, String(body)).toBe(field);
    }
    expect(sent).toEqual([]);
    expect(queued).toEqual([]);
  });

  it("answers 413 for a body that is too big, and saves nothing", async () => {
    const { sent, call } = makeApp({ maxRequestBytes: 200 });
    const response = await call(JSON.stringify({ emails: [email(0), email(1), email(2)] }));
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: { code: "request_too_large" } });
    expect(sent).toEqual([]);
  });
});

describe("POST /v1/emails/batch: the Idempotency-Key", () => {
  it("gives each email its own key: the key, a colon and the position", async () => {
    const { sent, call } = makeApp();
    await call(JSON.stringify({ emails: [email(0), email(1), email(2)] }), {
      "idempotency-key": "order-1001",
    });
    expect(sent.map((item) => item.input.idempotencyKey)).toEqual([
      "order-1001:0",
      "order-1001:1",
      "order-1001:2",
    ]);
  });

  it("gives no key to the emails when none is sent", async () => {
    const { sent, call } = makeApp();
    await call(JSON.stringify({ emails: [email(0)] }));
    expect(sent[0]?.input).not.toHaveProperty("idempotencyKey");
  });

  it("refuses a key that is empty, has a space, or is too long for a batch, and saves nothing", async () => {
    const { sent, call } = makeApp();
    for (const key of ["", "has space", "x".repeat(251), "tab\there"]) {
      const response = await call(JSON.stringify({ emails: [email(0)] }), {
        "idempotency-key": key,
      });
      expect(response.status, JSON.stringify(key)).toBe(400);
      expect(await response.json()).toMatchObject({
        error: { code: "invalid_request", field: "Idempotency-Key" },
      });
    }
    expect(sent).toEqual([]);
  });

  it("accepts a key of exactly 250 characters", async () => {
    const { sent, call } = makeApp();
    const response = await call(JSON.stringify({ emails: [email(0)] }), {
      "idempotency-key": "k".repeat(250),
    });
    expect(response.status).toBe(202);
    expect(sent[0]?.input.idempotencyKey).toBe(`${"k".repeat(250)}:0`);
  });
});

describe("POST /v1/emails/batch: who may call", () => {
  it("answers 401 for no key and a wrong key, and does not call core", async () => {
    const { sent, call } = makeApp();
    for (const auth of [null, "Bearer wrong", "Basic abc"]) {
      const response = await call(JSON.stringify({ emails: [email(0)] }), {}, auth);
      expect(response.status, String(auth)).toBe(401);
    }
    expect(sent).toEqual([]);
  });

  it("answers 403 for a key without emails:send, before it reads the body", async () => {
    const { sent, call } = makeApp({ caller: { ...SENDER, scopes: ["emails:read"] } });
    for (const body of [JSON.stringify({ emails: [email(0)] }), "not json", undefined]) {
      const response = await call(body);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: "missing_scope" } });
    }
    expect(sent).toEqual([]);
  });

  it("gives the caller of the key to core, so the account is the one of the key", async () => {
    const other: KeyCaller = { ...SENDER, accountId: "acc_other", keyId: "key_other" };
    const { sent, queued, call } = makeApp({ caller: other });
    await call(JSON.stringify({ emails: [email(0)] }));
    expect(sent[0]?.caller).toBe(other);
    expect(queued[0]?.accountId).toBe("acc_other");
  });

  it("is a route for POST only: GET, PUT and DELETE get 405 with Allow: POST", async () => {
    const { sent, call } = makeApp();
    for (const method of ["GET", "PUT", "DELETE", "PATCH"]) {
      const response = await call(undefined, {}, `Bearer ${SECRET}`, method);
      expect(response.status, method).toBe(405);
      expect(response.headers.get("allow"), method).toBe("POST");
      expect(await response.json()).toMatchObject({ error: { code: "method_not_allowed" } });
    }
    expect(sent).toEqual([]);
  });
});

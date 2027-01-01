import { env } from "cloudflare:workers";
import { storeInTestOutbox } from "@altsend/email";
import { describe, expect, it } from "vitest";
import worker from "./index.js";

// The test outbox in the real Cloudflare runtime (D-143): the read door is there only when ENV is
// exactly `test`. Everywhere else, the path is an unknown route like any other. The bucket is the
// real R2 test bucket of the runtime. No database is used.
const MIME = "From: a@example.com\r\nTo: b@example.org\r\nSubject: Example\r\n\r\nHello.";
const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

const ctx = {
  waitUntil: () => {},
  passThroughException: () => {},
} as unknown as ExecutionContext;

function makeEnv(ENV: string | undefined) {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    MAX_REQUEST_BYTES: "100000",
    ...(ENV === undefined ? {} : { ENV }),
  } as unknown as Parameters<typeof worker.fetch>[1];
}

const read = async (ENV: string | undefined, id: string) => {
  const response = await worker.fetch(
    new Request(`https://api.example.test/test/outbox/${id}`),
    makeEnv(ENV),
    ctx,
  );
  return { status: response.status, text: await response.text() };
};

describe("the test outbox door in the Worker", () => {
  const messageId = `msg_outbox${Math.random().toString(36).slice(2, 10)}`;

  it("gives back a saved email when ENV is test", async () => {
    const saved = await storeInTestOutbox(env.BODIES, { mime: MIME, messageId });
    expect(saved).toEqual({ ok: true, sesMessageId: `test-${messageId}` });
    expect(await read("test", messageId)).toEqual({ status: 200, text: MIME });
  });

  it("answers 404 message_not_found when ENV is test and there is no such email", async () => {
    const answer = await read("test", "msg_nothing");
    expect(answer.status).toBe(404);
    expect(JSON.parse(answer.text).error.code).toBe("message_not_found");
  });

  it("is an unknown route, the same as any other, for every ENV that is not exactly test", async () => {
    await storeInTestOutbox(env.BODIES, { mime: MIME, messageId });
    const unknown = await read(undefined, "../nothing/else");
    for (const ENV of [undefined, "", "Test", "TEST", "testing", "production", "development"]) {
      const answer = await read(ENV, messageId);
      expect(answer.status, String(ENV)).toBe(unknown.status);
      expect(answer.text, String(ENV)).not.toContain("Hello.");
      expect(answer.text, String(ENV)).not.toContain("example.org");
    }
  });
});

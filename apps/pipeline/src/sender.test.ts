import type { OutboxBucket } from "@altsend/email";
import { afterEach, describe, expect, it, vi } from "vitest";
import { senderFor } from "./sender.js";

const MIME = "From: a@example.com\r\nTo: b@example.org\r\nSubject: Example\r\n\r\nHello.";
const SES = {
  SES_REGION: "us-east-1",
  SES_ACCESS_KEY_ID: "example-access-key-id",
  SES_SECRET_ACCESS_KEY: "example-secret-access-key",
  SES_CONFIGURATION_SET: "example-events",
};

function makeBucket() {
  const puts: string[] = [];
  const bucket: OutboxBucket = {
    put: async (key) => {
      puts.push(key);
    },
    get: async () => null,
  };
  return { bucket, puts };
}

afterEach(() => vi.unstubAllGlobals());

describe("who sends the raw email", () => {
  it("saves the email in the test outbox when ENV is test, and needs no SES setting", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { bucket, puts } = makeBucket();
    const send = senderFor({ ENV: "test", BODIES: bucket });
    expect(await send({ mime: MIME, messageId: "msg_abc" })).toEqual({
      ok: true,
      sesMessageId: "test-msg_abc",
    });
    expect(puts).toEqual(["test-outbox/msg_abc.eml"]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("does not call SES even when the SES settings are there, when ENV is test", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { bucket, puts } = makeBucket();
    const send = senderFor({ ENV: "test", BODIES: bucket, ...SES });
    await send({ mime: MIME, messageId: "msg_abc" });
    expect(puts).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sends through SES, and never saves in the outbox, for any ENV that is not exactly test", async () => {
    for (const ENV of [
      undefined,
      "",
      "Test",
      "TEST",
      " test",
      "test ",
      "testing",
      "production",
      "development",
      "staging",
    ]) {
      const fetchSpy = vi.fn(async () => Response.json({ MessageId: "ses-1" }, { status: 200 }));
      vi.stubGlobal("fetch", fetchSpy);
      const { bucket, puts } = makeBucket();
      const send = senderFor({ ...(ENV === undefined ? {} : { ENV }), BODIES: bucket, ...SES });
      const result = await send({ mime: MIME, messageId: "msg_abc" });
      expect(result, String(ENV)).toEqual({ ok: true, sesMessageId: "ses-1" });
      expect(fetchSpy, String(ENV)).toHaveBeenCalledTimes(1);
      expect(puts, String(ENV)).toEqual([]);
    }
  });

  it("throws, before anything is sent, when SES is not set up and ENV is not test", () => {
    const { bucket, puts } = makeBucket();
    for (const ENV of [undefined, "", "production", "Test"]) {
      expect(
        () => senderFor({ ...(ENV === undefined ? {} : { ENV }), BODIES: bucket }),
        String(ENV),
      ).toThrow(/SES_REGION/);
    }
    expect(puts).toEqual([]);
  });
});

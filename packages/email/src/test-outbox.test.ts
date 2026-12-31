import { describe, expect, it } from "vitest";
import {
  isTestEnvironment,
  type OutboxBucket,
  readFromTestOutbox,
  storeInTestOutbox,
  TEST_OUTBOX_PREFIX,
} from "./test-outbox.js";

function makeBucket(options: { failPut?: boolean } = {}) {
  const objects = new Map<string, string>();
  const puts: { key: string; contentType: string | undefined }[] = [];
  const bucket: OutboxBucket = {
    put: async (key, value, putOptions) => {
      if (options.failPut) throw new Error("The bucket is down.");
      puts.push({ key, contentType: putOptions?.httpMetadata?.contentType });
      objects.set(key, value);
    },
    get: async (key) => {
      const value = objects.get(key);
      return value === undefined ? null : { text: async () => value };
    },
  };
  return { bucket, objects, puts };
}

const MIME = "From: a@example.com\r\nTo: b@example.org\r\nSubject: Example\r\n\r\nHello.";

describe("which environment is a test", () => {
  it("is a test only for the exact text test", () => {
    expect(isTestEnvironment("test")).toBe(true);
  });

  it("is never a test for a missing value, another case, extra spaces, or any other word", () => {
    for (const value of [
      undefined,
      null,
      "",
      " ",
      "Test",
      "TEST",
      " test",
      "test ",
      "testing",
      "tests",
      "production",
      "development",
      "staging",
      "true",
      "1",
      0,
      true,
      ["test"],
      { toString: () => "test" },
    ]) {
      expect(isTestEnvironment(value), String(value)).toBe(false);
    }
  });
});

describe("storing an email in the test outbox", () => {
  it("saves the raw email under the message ID and answers as SES does", async () => {
    const { bucket, objects, puts } = makeBucket();
    const result = await storeInTestOutbox(bucket, { mime: MIME, messageId: "msg_abc123" });
    expect(result).toEqual({ ok: true, sesMessageId: "test-msg_abc123" });
    expect(objects.get(`${TEST_OUTBOX_PREFIX}msg_abc123.eml`)).toBe(MIME);
    expect(puts).toEqual([
      { key: `${TEST_OUTBOX_PREFIX}msg_abc123.eml`, contentType: "message/rfc822" },
    ]);
  });

  it("keeps one email when the same message is saved twice", async () => {
    const { bucket, objects } = makeBucket();
    await storeInTestOutbox(bucket, { mime: "first", messageId: "msg_same" });
    await storeInTestOutbox(bucket, { mime: "second", messageId: "msg_same" });
    expect(objects.size).toBe(1);
    expect(objects.get(`${TEST_OUTBOX_PREFIX}msg_same.eml`)).toBe("second");
  });

  it("refuses a message ID that is not valid and saves nothing", async () => {
    const { bucket, objects } = makeBucket();
    for (const messageId of ["", "../secret", "msg/abc", "msg abc", "a".repeat(65), "msg.eml"]) {
      const result = await storeInTestOutbox(bucket, { mime: MIME, messageId });
      expect(result, messageId).toMatchObject({
        ok: false,
        error: { code: "ses_invalid_request", retryable: false, maybeSent: false },
      });
    }
    expect(objects.size).toBe(0);
  });

  it("answers a retryable error that says nothing was sent when the bucket fails", async () => {
    const { bucket } = makeBucket({ failPut: true });
    const result = await storeInTestOutbox(bucket, { mime: MIME, messageId: "msg_abc" });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "ses_unavailable", retryable: true, maybeSent: false },
    });
    expect(JSON.stringify(result)).not.toContain("example");
    expect(JSON.stringify(result)).not.toContain("bucket is down");
  });
});

describe("reading an email from the test outbox", () => {
  it("gives back what was saved", async () => {
    const { bucket } = makeBucket();
    await storeInTestOutbox(bucket, { mime: MIME, messageId: "msg_abc123" });
    expect(await readFromTestOutbox(bucket, "msg_abc123")).toBe(MIME);
  });

  it("gives null for an email that is not there and for an ID that is not valid", async () => {
    const { bucket, objects } = makeBucket();
    objects.set("secret.eml", "must not be read");
    expect(await readFromTestOutbox(bucket, "msg_none")).toBeNull();
    for (const id of ["", "../secret", "msg/abc", "a".repeat(65)]) {
      expect(await readFromTestOutbox(bucket, id), id).toBeNull();
    }
  });
});

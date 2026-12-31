import type { OutboxBucket } from "@altsend/email";
import { describe, expect, it } from "vitest";
import { serveTestOutbox, TEST_OUTBOX_PATH } from "./test-outbox-app.js";

const MIME = "From: a@example.com\r\nTo: b@example.org\r\nSubject: Example\r\n\r\nHello.";

function makeBucket(objects: Record<string, string> = {}) {
  const reads: string[] = [];
  const bucket: OutboxBucket = {
    put: async () => {
      throw new Error("The read door must never write.");
    },
    get: async (key) => {
      reads.push(key);
      const value = objects[key];
      return value === undefined ? null : { text: async () => value };
    },
  };
  return { bucket, reads };
}

const call = (path: string, bucket: OutboxBucket, method = "GET") =>
  serveTestOutbox(new Request(`https://api.example.test${path}`, { method }), bucket);

describe("the read door of the test outbox", () => {
  it("gives back the raw email of one message, and does not cache it", async () => {
    const { bucket } = makeBucket({ "test-outbox/msg_abc.eml": MIME });
    const response = await call(`${TEST_OUTBOX_PATH}msg_abc`, bucket);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("message/rfc822");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe(MIME);
  });

  it("answers 404 message_not_found, in our error shape, for an email that is not there", async () => {
    const { bucket } = makeBucket();
    const response = await call(`${TEST_OUTBOX_PATH}msg_none`, bucket);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: {
        code: "message_not_found",
        message: "No email with this ID in the test outbox. Check the ID and try again.",
        field: "id",
      },
    });
  });

  it("answers the same 404, and reads nothing from the bucket, for an ID that is not valid", async () => {
    const { bucket, reads } = makeBucket({ "secret.eml": "must not be read" });
    for (const id of ["", "..%2Fsecret", "a/b", "a%20b", "x".repeat(65)]) {
      const response = await call(`${TEST_OUTBOX_PATH}${id}`, bucket);
      expect(response.status, id).toBe(404);
    }
    expect(reads).toEqual([]);
  });

  it("answers 405 with Allow GET to every other method, and reads nothing", async () => {
    const { bucket, reads } = makeBucket({ "test-outbox/msg_abc.eml": MIME });
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const response = await call(`${TEST_OUTBOX_PATH}msg_abc`, bucket, method);
      expect(response.status, method).toBe(405);
      expect(response.headers.get("allow")).toBe("GET");
    }
    expect(reads).toEqual([]);
  });
});

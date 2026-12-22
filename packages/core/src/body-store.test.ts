import { describe, expect, it } from "vitest";
import {
  type BodyBucket,
  bodyKey,
  createR2BodyStore,
  isEmptyBody,
  parseBody,
  serializeBody,
} from "./body-store.js";

const ref = { accountId: "acc_example0123456789abcd", messageId: "msg_example0123456789abcd" };

// A bucket that keeps objects in memory and remembers each call.
function makeBucket() {
  const objects = new Map<string, string>();
  const calls: { key: string; contentType: string | undefined }[] = [];
  const bucket: BodyBucket = {
    async put(key, value, options) {
      calls.push({ key, contentType: options?.httpMetadata?.contentType });
      objects.set(key, value);
    },
    async get(key) {
      const value = objects.get(key);
      return value === undefined ? null : { text: async () => value };
    },
  };
  return { bucket, objects, calls };
}

describe("bodyKey", () => {
  it("joins the account ID and the message ID with a slash", () => {
    expect(bodyKey(ref)).toBe(`${ref.accountId}/${ref.messageId}`);
  });

  it.each([
    ["a slash in the message ID", { ...ref, messageId: "msg_a/../acc_other" }],
    ["a slash in the account ID", { ...ref, accountId: "acc_a/msg_b" }],
    ["dots", { ...ref, messageId: ".." }],
    ["a space", { ...ref, messageId: "msg_a b" }],
    ["a new line", { ...ref, messageId: "msg_a\nb" }],
    ["an empty message ID", { ...ref, messageId: "" }],
    ["an empty account ID", { ...ref, accountId: "" }],
    ["a very long ID", { ...ref, messageId: `msg_${"a".repeat(80)}` }],
    ["a letter that is not plain", { ...ref, messageId: "msg_é" }],
  ])("refuses %s", (_name, bad) => {
    expect(() => bodyKey(bad)).toThrow("not valid for a body key");
  });
});

describe("isEmptyBody", () => {
  it.each([
    [{}, true],
    [{ text: undefined, html: undefined }, true],
    [{ text: "", html: "" }, true],
    [{ text: "", html: undefined }, true],
    [{ text: "Hi" }, false],
    [{ html: "<p>Hi</p>" }, false],
    [{ text: "", html: "<p>Hi</p>" }, false],
    [{ text: "Hi", html: "" }, false],
    // Only an empty text is empty. The email builder treats a space as a body too.
    [{ text: " " }, false],
  ])("%j is empty: %s", (body, expected) => {
    expect(isEmptyBody(body)).toBe(expected);
  });
});

describe("serializeBody and parseBody", () => {
  it.each([
    [{ text: "Hello" }],
    [{ html: "<p>Hello</p>" }],
    [{ text: "Hello", html: "<p>Hello</p>" }],
    [{ text: "Line one\r\nLine two é ✓ 😀" }],
  ])("a body comes back the same: %j", (body) => {
    expect(parseBody(serializeBody(body))).toEqual(body);
  });

  it("does not write a part that was not given", () => {
    expect(serializeBody({ text: "Hello", html: undefined })).toBe('{"text":"Hello"}');
  });

  it.each([
    ["not JSON", "hello"],
    ["a list", "[]"],
    ["null", "null"],
    ["a number", "5"],
    ["a text that is a number", '{"text":5}'],
    ["an html that is a list", '{"html":[]}'],
    ["a text that is null", '{"text":null}'],
  ])("refuses a saved body that is %s", (_name, raw) => {
    expect(() => parseBody(raw)).toThrow();
  });

  it.each([
    ["text that is not JSON", "secret words here"],
    ["JSON that is not an object", '["secret words here"]'],
    ["an object with a part of the wrong type", '{"text":"secret words here","html":5}'],
  ])("does not put the saved text in the error for %s", (_name, raw) => {
    let message = "";
    try {
      parseBody(raw);
    } catch (error) {
      message = String(error);
    }
    expect(message).toBe("Error: The saved body is not valid.");
    expect(message).not.toContain("secret");
  });
});

describe("createR2BodyStore", () => {
  it("saves the body under accountId/messageId as JSON", async () => {
    const { bucket, objects, calls } = makeBucket();
    await createR2BodyStore(bucket).put(ref, { text: "Hello", html: "<p>Hello</p>" });
    expect(calls).toEqual([
      { key: `${ref.accountId}/${ref.messageId}`, contentType: "application/json" },
    ]);
    expect(JSON.parse(objects.get(`${ref.accountId}/${ref.messageId}`) ?? "")).toEqual({
      text: "Hello",
      html: "<p>Hello</p>",
    });
  });

  it("reads back what it saved", async () => {
    const { bucket } = makeBucket();
    const store = createR2BodyStore(bucket);
    await store.put(ref, { text: "Hello" });
    expect(await store.get(ref)).toEqual({ text: "Hello", html: undefined });
  });

  it("returns null when there is no body", async () => {
    expect(await createR2BodyStore(makeBucket().bucket).get(ref)).toBeNull();
  });

  it("does not give one account the body of another", async () => {
    const { bucket } = makeBucket();
    const store = createR2BodyStore(bucket);
    await store.put(ref, { text: "Hello" });
    expect(await store.get({ ...ref, accountId: "acc_other0123456789abcdef" })).toBeNull();
  });

  it("does not touch the bucket when an ID is not valid", async () => {
    const { bucket, calls } = makeBucket();
    let reads = 0;
    const store = createR2BodyStore({
      put: bucket.put,
      get: async (key) => {
        reads += 1;
        return bucket.get(key);
      },
    });
    const bad = { ...ref, messageId: "../other" };
    await expect(store.put(bad, { text: "Hello" })).rejects.toThrow("not valid for a body key");
    await expect(store.get(bad)).rejects.toThrow("not valid for a body key");
    expect(calls).toHaveLength(0);
    expect(reads).toBe(0);
  });

  it("lets a failed save reach the caller", async () => {
    const store = createR2BodyStore({
      put: async () => {
        throw new Error("The bucket is down.");
      },
      get: async () => null,
    });
    await expect(store.put(ref, { text: "Hello" })).rejects.toThrow("The bucket is down.");
  });

  it("throws on a saved body that cannot be read", async () => {
    const { bucket, objects } = makeBucket();
    objects.set(`${ref.accountId}/${ref.messageId}`, "not json");
    await expect(createR2BodyStore(bucket).get(ref)).rejects.toThrow();
  });
});

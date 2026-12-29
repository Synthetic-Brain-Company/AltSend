import { describe, expect, it } from "vitest";
import { bodyKey, createR2BodyEraser } from "./body-store.js";

const ref = { accountId: "acc_example0123456789abcd", messageId: "msg_example0123456789abcd" };

describe("createR2BodyEraser (D-109)", () => {
  it("deletes the object under the same key that the body store writes", async () => {
    const keys: string[] = [];
    const eraser = createR2BodyEraser({
      delete: async (key) => {
        keys.push(key);
      },
    });
    await eraser.delete(ref);
    expect(keys).toEqual([bodyKey(ref)]);
    expect(keys[0]).toBe(`${ref.accountId}/${ref.messageId}`);
  });

  it("passes on a failure of the bucket, so the caller does not mark the body as deleted", async () => {
    const eraser = createR2BodyEraser({
      delete: async () => {
        throw new Error("R2 is down.");
      },
    });
    await expect(eraser.delete(ref)).rejects.toThrow("R2 is down.");
  });

  it.each([
    ["a slash in the message ID", { ...ref, messageId: "msg_a/../acc_other" }],
    ["a slash in the account ID", { ...ref, accountId: "acc_a/msg_b" }],
    ["dots", { ...ref, messageId: ".." }],
    ["an empty message ID", { ...ref, messageId: "" }],
  ])("refuses %s, and never calls the bucket", async (_name, bad) => {
    let calls = 0;
    const eraser = createR2BodyEraser({
      delete: async () => {
        calls += 1;
      },
    });
    await expect(eraser.delete(bad)).rejects.toThrow();
    expect(calls).toBe(0);
  });
});

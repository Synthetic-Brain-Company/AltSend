import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
// The body store has no imports, so it can run here as it is. This checks it against the real R2.
import { bodyKey, createR2BodyStore } from "../../../packages/core/src/body-store.js";

const accountId = "acc_example0123456789abcd";
const other = "acc_other0123456789abcdef";

describe("the body store on R2", () => {
  const bucket = (env as unknown as { TEST_BODIES: R2Bucket }).TEST_BODIES;
  const store = createR2BodyStore(bucket);

  it("keeps a body and gives it back", async () => {
    const ref = { accountId, messageId: "msg_roundtrip0123456789ab" };
    await store.put(ref, { text: "Hello é ✓ 😀", html: "<p>Hello</p>" });
    expect(await store.get(ref)).toEqual({ text: "Hello é ✓ 😀", html: "<p>Hello</p>" });
  });

  it("saves one object under accountId/messageId, as JSON", async () => {
    const ref = { accountId, messageId: "msg_shape0123456789abcde" };
    await store.put(ref, { text: "Hello" });
    const object = await bucket.get(bodyKey(ref));
    expect(object?.key).toBe(`${accountId}/${ref.messageId}`);
    expect(object?.httpMetadata?.contentType).toBe("application/json");
    expect(JSON.parse((await object?.text()) ?? "")).toEqual({ text: "Hello" });
  });

  it("returns null when there is no body", async () => {
    expect(await store.get({ accountId, messageId: "msg_none0123456789abcdef" })).toBeNull();
  });

  it("does not give one account the body of another", async () => {
    const ref = { accountId, messageId: "msg_isolate0123456789abc" };
    await store.put(ref, { text: "Private" });
    expect(await store.get({ accountId: other, messageId: ref.messageId })).toBeNull();
  });

  it("does not reach the bucket with an ID that is not valid", async () => {
    await expect(
      store.put({ accountId, messageId: "../other/msg_x" }, { text: "Hello" }),
    ).rejects.toThrow("not valid for a body key");
    const listed = await bucket.list({ prefix: "." });
    expect(listed.objects).toHaveLength(0);
  });
});

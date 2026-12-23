import { describe, expect, it } from "vitest";
import { generateKeySecret, hashKeySecret } from "./api-keys.js";

describe("key secrets", () => {
  it("has the sk_ prefix and 43 characters of base64url after it", () => {
    for (let i = 0; i < 50; i += 1) {
      expect(generateKeySecret()).toMatch(/^sk_[A-Za-z0-9_-]{43}$/);
    }
  });

  it("never repeats", () => {
    const secrets = new Set<string>();
    for (let i = 0; i < 500; i += 1) secrets.add(generateKeySecret());
    expect(secrets.size).toBe(500);
  });
});

describe("hashKeySecret", () => {
  it("is SHA-256 in lower case hex (a known answer)", async () => {
    expect(await hashKeySecret("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("gives the same hash for the same secret and another hash for another secret", async () => {
    const secret = generateKeySecret();
    expect(await hashKeySecret(secret)).toBe(await hashKeySecret(secret));
    expect(await hashKeySecret(secret)).not.toBe(await hashKeySecret(`${secret}x`));
  });

  it("does not hold the secret", async () => {
    const secret = generateKeySecret();
    const hash = await hashKeySecret(secret);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(secret.slice(3, 15));
  });
});

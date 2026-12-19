import { afterEach, describe, expect, it, vi } from "vitest";
import { generateId, ID_PREFIXES, type IdPrefix } from "./index.js";

describe("generateId", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns {prefix}_ plus 24 characters from 0-9A-Za-z", () => {
    for (const prefix of ID_PREFIXES) {
      expect(generateId(prefix)).toMatch(new RegExp(`^${prefix}_[0-9A-Za-z]{24}$`));
    }
  });

  it("does not repeat across many calls", () => {
    const ids = new Set(Array.from({ length: 10_000 }, () => generateId("msg")));
    expect(ids.size).toBe(10_000);
  });

  it("uses every character of the alphabet", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2_000; i++) {
      for (const char of generateId("ctc").slice(4)) seen.add(char);
    }
    expect(seen.size).toBe(62);
  });

  it("drops bytes that would bias the result", () => {
    // 248 and above are dropped. Bytes 0, 1 and 61 map to '0', '1' and 'z'.
    const biased = new Uint8Array(24).fill(255);
    const good = Uint8Array.from({ length: 24 }, (_, i) => [0, 1, 61][i % 3] as number);
    const spy = vi
      .spyOn(crypto, "getRandomValues")
      .mockImplementationOnce(<T extends ArrayBufferView | null>(array: T): T => {
        (array as unknown as Uint8Array).set(biased);
        return array;
      })
      .mockImplementationOnce(<T extends ArrayBufferView | null>(array: T): T => {
        (array as unknown as Uint8Array).set(good);
        return array;
      });
    expect(generateId("acc")).toBe(`acc_${"01z".repeat(8)}`);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("throws for a prefix that is not registered", () => {
    expect(() => generateId("nope" as IdPrefix)).toThrow("Unknown ID prefix");
  });
});

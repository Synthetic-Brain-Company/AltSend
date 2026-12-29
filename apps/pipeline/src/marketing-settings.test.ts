import { describe, expect, it } from "vitest";
import { type MarketingSettings, readMarketingConfig } from "./marketing-settings.js";

const SECRET = "example-unsubscribe-secret-0123456789abcdef";
const OLD = "example-old-secret-0123456789abcdef0123456";
const good: MarketingSettings = {
  UNSUBSCRIBE_SECRET: SECRET,
  UNSUBSCRIBE_BASE_URL: "https://links.example.com",
};

describe("readMarketingConfig", () => {
  it("reads the secret and the base address, with no old secrets by default", async () => {
    expect(await readMarketingConfig(good)).toEqual({
      secret: SECRET,
      previousSecrets: [],
      baseUrl: "https://links.example.com",
    });
  });

  it("reads the old secrets from a JSON list", async () => {
    const config = await readMarketingConfig({
      ...good,
      UNSUBSCRIBE_PREVIOUS_SECRETS: JSON.stringify([OLD]),
    });
    expect(config.previousSecrets).toEqual([OLD]);
  });

  it("treats an empty old-secrets setting as none", async () => {
    expect(
      (await readMarketingConfig({ ...good, UNSUBSCRIBE_PREVIOUS_SECRETS: "" })).previousSecrets,
    ).toEqual([]);
  });

  it.each(["UNSUBSCRIBE_SECRET", "UNSUBSCRIBE_BASE_URL"] as const)(
    "throws when %s is missing or empty, and names it",
    async (name) => {
      await expect(readMarketingConfig({ ...good, [name]: undefined })).rejects.toThrow(
        `The setting ${name} is not set.`,
      );
      await expect(readMarketingConfig({ ...good, [name]: "" })).rejects.toThrow(
        `The setting ${name} is not set.`,
      );
    },
  );

  it.each(["not json", '{"a":1}', "[1,2]", '"text"'])(
    "throws on the old secrets %s",
    async (value) => {
      await expect(
        readMarketingConfig({ ...good, UNSUBSCRIBE_PREVIOUS_SECRETS: value }),
      ).rejects.toThrow("UNSUBSCRIBE_PREVIOUS_SECRETS");
    },
  );

  it("throws on a short secret and on a short old secret, and never shows either", async () => {
    for (const settings of [
      { ...good, UNSUBSCRIBE_SECRET: "too-short" },
      { ...good, UNSUBSCRIBE_PREVIOUS_SECRETS: JSON.stringify(["old-short"]) },
    ]) {
      const error = await readMarketingConfig(settings).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).not.toContain("too-short");
      expect(String(error)).not.toContain("old-short");
    }
  });

  it.each([
    "http://links.example.com",
    "not a url",
    "https://links.example.com/?a=1",
    "https://user:pass@links.example.com",
  ])("throws on the base address %s, and names the setting", async (value) => {
    await expect(readMarketingConfig({ ...good, UNSUBSCRIBE_BASE_URL: value })).rejects.toThrow(
      "UNSUBSCRIBE_BASE_URL",
    );
  });
});

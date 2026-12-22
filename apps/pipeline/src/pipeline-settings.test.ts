import { describe, expect, it } from "vitest";
import { type PipelineSettings, readDeliverConfig, readSesConfig } from "./pipeline-settings.js";

const good: PipelineSettings = {
  SES_REGION: "us-east-1",
  SES_ACCESS_KEY_ID: "example-access-key-id",
  SES_SECRET_ACCESS_KEY: "example-secret-access-key",
  SES_CONFIGURATION_SET: "example-config-set",
  PAUSED_RETRY_AFTER_MS: "60000",
  SES_RETRY_AFTER_MS: "5000",
};

describe("readSesConfig", () => {
  it("reads the SES settings", () => {
    expect(readSesConfig(good)).toEqual({
      region: "us-east-1",
      accessKeyId: "example-access-key-id",
      secretAccessKey: "example-secret-access-key",
      configurationSetName: "example-config-set",
    });
  });

  it("adds the session token when there is one", () => {
    expect(readSesConfig({ ...good, SES_SESSION_TOKEN: "example-token" }).sessionToken).toBe(
      "example-token",
    );
  });

  it.each([undefined, ""])("treats a session token of %j as no token", (token) => {
    const settings: PipelineSettings = { ...good };
    if (token !== undefined) settings.SES_SESSION_TOKEN = token;
    expect("sessionToken" in readSesConfig(settings)).toBe(false);
  });

  it.each([
    "SES_REGION",
    "SES_ACCESS_KEY_ID",
    "SES_SECRET_ACCESS_KEY",
    "SES_CONFIGURATION_SET",
  ] as const)("throws when %s is missing, and names it", (name) => {
    const settings: PipelineSettings = { ...good };
    delete settings[name];
    expect(() => readSesConfig(settings)).toThrow(`The setting ${name} is not set.`);
  });

  it.each([
    "SES_REGION",
    "SES_ACCESS_KEY_ID",
    "SES_SECRET_ACCESS_KEY",
    "SES_CONFIGURATION_SET",
  ] as const)("throws when %s is empty", (name) => {
    expect(() => readSesConfig({ ...good, [name]: "" })).toThrow(`The setting ${name} is not set.`);
  });

  it.each(["US-EAST-1", "us_east_1", "useast1", "us-east-", "us-east-1 ", " us-east-1", "x"])(
    "refuses the region %j",
    (region) => {
      expect(() => readSesConfig({ ...good, SES_REGION: region })).toThrow(
        "The setting SES_REGION is not a valid AWS region",
      );
    },
  );

  it.each(["us-east-1", "eu-west-2", "ap-southeast-2", "us-gov-west-1"])(
    "accepts the region %s",
    (region) => {
      expect(readSesConfig({ ...good, SES_REGION: region }).region).toBe(region);
    },
  );

  it("never shows a bad value in an error, only the name of the setting", () => {
    const badRegion = "BAD-REGION-VALUE";
    expect(() => readSesConfig({ ...good, SES_REGION: badRegion })).toThrow(
      "The setting SES_REGION",
    );
    try {
      readSesConfig({ ...good, SES_REGION: badRegion });
    } catch (error) {
      expect(String(error)).not.toContain(badRegion);
    }
    for (const name of ["PAUSED_RETRY_AFTER_MS", "SES_RETRY_AFTER_MS"] as const) {
      try {
        readDeliverConfig({ ...good, [name]: "12abc34" });
      } catch (error) {
        expect(String(error)).toContain(`The setting ${name}`);
        expect(String(error)).not.toContain("12abc34");
      }
    }
  });

  it("never puts a secret in an error", () => {
    for (const settings of [
      { ...good, SES_REGION: "bad region" },
      { ...good, SES_CONFIGURATION_SET: "" },
    ]) {
      try {
        readSesConfig(settings);
      } catch (error) {
        expect(String(error)).not.toContain("example-secret-access-key");
        expect(String(error)).not.toContain("example-access-key-id");
      }
    }
  });
});

describe("readDeliverConfig", () => {
  it("reads the two waits in milliseconds", () => {
    expect(readDeliverConfig(good)).toEqual({ pausedRetryAfterMs: 60000, sesRetryAfterMs: 5000 });
  });

  it.each(["PAUSED_RETRY_AFTER_MS", "SES_RETRY_AFTER_MS"] as const)(
    "throws when %s is missing, and has no default",
    (name) => {
      const settings: PipelineSettings = { ...good };
      delete settings[name];
      expect(() => readDeliverConfig(settings)).toThrow(`The setting ${name} is not set.`);
      expect(() => readDeliverConfig({ ...settings, [name]: "" })).toThrow(
        `The setting ${name} is not set.`,
      );
    },
  );

  it.each(["PAUSED_RETRY_AFTER_MS", "SES_RETRY_AFTER_MS"] as const)(
    "refuses a bad number in %s",
    (name) => {
      for (const value of [
        "0",
        "-1",
        "1.5",
        "1e3",
        " 5",
        "5 ",
        "0x10",
        "+5",
        "abc",
        "5s",
        "9007199254740993",
        "99999999999999999999",
      ]) {
        expect(() => readDeliverConfig({ ...good, [name]: value })).toThrow(
          `The setting ${name} must be a whole number of milliseconds above 0`,
        );
      }
    },
  );

  it("accepts leading zeros as the same number", () => {
    expect(readDeliverConfig({ ...good, PAUSED_RETRY_AFTER_MS: "0060" }).pausedRetryAfterMs).toBe(
      60,
    );
  });
});

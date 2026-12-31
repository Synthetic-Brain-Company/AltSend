import { describe, expect, it } from "vitest";
import { type AuthSettings, MIN_SECRET_LENGTH, readAuthSettings } from "./settings.js";

const SECRET = "x".repeat(MIN_SECRET_LENGTH);
const good: AuthSettings = {
  BETTER_AUTH_SECRET: SECRET,
  AUTH_BASE_URL: "https://api.example.com",
};

const refused = (settings: AuthSettings) => {
  const result = readAuthSettings(settings);
  if (result.ok) throw new Error("The settings should be refused.");
  return result.reason;
};

describe("readAuthSettings", () => {
  it("reads good settings, and the API address is the first trusted origin", () => {
    expect(readAuthSettings(good)).toEqual({
      ok: true,
      config: {
        secret: SECRET,
        baseUrl: "https://api.example.com",
        trustedOrigins: ["https://api.example.com"],
      },
    });
  });

  it("reads a list of trusted origins, trims it and removes a repeat", () => {
    const result = readAuthSettings({
      ...good,
      AUTH_TRUSTED_ORIGINS:
        " https://app.example.com , https://api.example.com,http://localhost:5173 ",
    });
    expect(result).toMatchObject({
      ok: true,
      config: {
        trustedOrigins: [
          "https://api.example.com",
          "https://app.example.com",
          "http://localhost:5173",
        ],
      },
    });
  });

  it("takes an empty list of origins as no list", () => {
    expect(readAuthSettings({ ...good, AUTH_TRUSTED_ORIGINS: "  " })).toMatchObject({
      ok: true,
      config: { trustedOrigins: ["https://api.example.com"] },
    });
  });

  it("needs a secret of at least the minimum length", () => {
    expect(refused({ ...good, BETTER_AUTH_SECRET: undefined })).toContain("BETTER_AUTH_SECRET");
    expect(refused({ ...good, BETTER_AUTH_SECRET: "" })).toContain("BETTER_AUTH_SECRET");
    expect(refused({ ...good, BETTER_AUTH_SECRET: "x".repeat(MIN_SECRET_LENGTH - 1) })).toContain(
      "BETTER_AUTH_SECRET",
    );
    expect(
      readAuthSettings({ ...good, BETTER_AUTH_SECRET: "x".repeat(MIN_SECRET_LENGTH) }).ok,
    ).toBe(true);
  });

  it("needs an API address that is an origin", () => {
    for (const value of [
      undefined,
      "",
      "api.example.com",
      "https://api.example.com/",
      "https://api.example.com/v1",
      "https://user@api.example.com",
      "ftp://api.example.com",
      "https://api.example.com?x=1",
    ]) {
      expect(refused({ ...good, AUTH_BASE_URL: value }), String(value)).toContain("AUTH_BASE_URL");
    }
  });

  it("needs https, except on this machine", () => {
    expect(refused({ ...good, AUTH_BASE_URL: "http://api.example.com" })).toContain("https://");
    for (const value of ["http://localhost:8787", "http://127.0.0.1:8787"]) {
      expect(readAuthSettings({ ...good, AUTH_BASE_URL: value }).ok, value).toBe(true);
    }
  });

  it("refuses a trusted origin that is not an origin, or is not https", () => {
    for (const value of [
      "app.example.com",
      "https://app.example.com/path",
      "https://a.example.com,nonsense",
    ]) {
      expect(refused({ ...good, AUTH_TRUSTED_ORIGINS: value }), value).toContain(
        "AUTH_TRUSTED_ORIGINS",
      );
    }
    expect(refused({ ...good, AUTH_TRUSTED_ORIGINS: "http://app.example.com" })).toContain(
      "https://",
    );
  });

  it("never shows a value in a reason", () => {
    const reasons = [
      refused({ ...good, BETTER_AUTH_SECRET: "short-secret-value" }),
      refused({ ...good, AUTH_BASE_URL: "http://secret-host.example.com" }),
      refused({ ...good, AUTH_TRUSTED_ORIGINS: "secret-origin" }),
    ];
    for (const reason of reasons) {
      expect(reason).not.toContain("short-secret-value");
      expect(reason).not.toContain("secret-host");
      expect(reason).not.toContain("secret-origin");
    }
  });
});

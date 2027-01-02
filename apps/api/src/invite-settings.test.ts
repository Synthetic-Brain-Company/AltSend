import { describe, expect, it } from "vitest";
import { DEFAULT_INVITES_PER_DAY, readInviteSettings } from "./invite-settings.js";

// The settings of team invites (D-153).
describe("readInviteSettings", () => {
  it("is off when there is no link, and says nothing is wrong", () => {
    expect(readInviteSettings({})).toEqual({ ok: true, config: null });
    expect(readInviteSettings({ INVITE_ACCEPT_URL: "  " })).toEqual({ ok: true, config: null });
  });

  it("takes an https link and the default limit of 20 a day", () => {
    const read = readInviteSettings({ INVITE_ACCEPT_URL: "https://app.example.com/accept-invite" });
    expect(read).toEqual({
      ok: true,
      config: { acceptUrl: "https://app.example.com/accept-invite", perDay: 20 },
    });
    expect(DEFAULT_INVITES_PER_DAY).toBe(20);
  });

  it("allows http only on localhost", () => {
    for (const host of ["localhost:5173", "127.0.0.1:5173"]) {
      expect(readInviteSettings({ INVITE_ACCEPT_URL: `http://${host}/a` }).ok).toBe(true);
    }
    for (const url of ["http://app.example.com/a", "http://localhost.example.com/a"]) {
      const read = readInviteSettings({ INVITE_ACCEPT_URL: url });
      expect(read.ok, url).toBe(false);
    }
  });

  it("refuses a link that is not a web address, or has a user name, a # part or a space", () => {
    for (const url of [
      "not a url",
      "ftp://app.example.com/a",
      "javascript:alert(1)",
      "https://user:pass@app.example.com/a",
      "https://user@app.example.com/a",
      "https://app.example.com/a#part",
      "https://app.example.com/a b",
    ]) {
      expect(readInviteSettings({ INVITE_ACCEPT_URL: url }).ok, url).toBe(false);
    }
  });

  it("reads the limit as a whole number from 1 to 1000", () => {
    const url = "https://app.example.com/a";
    expect(readInviteSettings({ INVITE_ACCEPT_URL: url, TEAM_INVITES_PER_DAY: "1" })).toMatchObject(
      {
        config: { perDay: 1 },
      },
    );
    expect(
      readInviteSettings({ INVITE_ACCEPT_URL: url, TEAM_INVITES_PER_DAY: " 1000 " }),
    ).toMatchObject({ config: { perDay: 1000 } });
    for (const bad of ["0", "1001", "-1", "1.5", "many", "1e3", "0x10", "12345"]) {
      expect(
        readInviteSettings({ INVITE_ACCEPT_URL: url, TEAM_INVITES_PER_DAY: bad }).ok,
        bad,
      ).toBe(false);
    }
  });

  it("checks the limit even when there is no link, and never shows a value in the reason", () => {
    const read = readInviteSettings({ TEAM_INVITES_PER_DAY: "secret-word" });
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.reason).not.toContain("secret-word");
    const link = readInviteSettings({
      INVITE_ACCEPT_URL: "https://user:hunter2@app.example.com/a",
    });
    if (!link.ok) expect(link.reason).not.toContain("hunter2");
  });
});

import { describe, expect, it } from "vitest";
import { teamInviteMail } from "./system-mail.js";
import { INVITE_VALID_MS } from "./team-invites.js";

// The words of the invite email (D-153). They are fixed. Nothing that a person chose goes in, so
// our own address cannot be used to send a text that someone else wrote.
describe("teamInviteMail", () => {
  const link = "https://app.example.com/accept-invite?token=abc";

  it("holds the link once, says 7 days and what to do if it was not expected", () => {
    const mail = teamInviteMail(link);
    expect(mail.subject).toBe("You are invited to join a team");
    expect(mail.text.split(link)).toHaveLength(2);
    expect(mail.text).toContain("7 days");
    expect(mail.text).toContain("this email address");
    expect(mail.text).toContain("ignore this email");
  });

  it("says the same number of days as the invite lasts", () => {
    expect(INVITE_VALID_MS / (24 * 60 * 60 * 1000)).toBe(7);
  });

  it("takes only the link: the function has one parameter", () => {
    expect(teamInviteMail.length).toBe(1);
    const other = teamInviteMail("https://app.example.com/x?token=zzz");
    expect(other.subject).toBe(teamInviteMail(link).subject);
    expect(other.text.replace("https://app.example.com/x?token=zzz", "L")).toBe(
      teamInviteMail(link).text.replace(link, "L"),
    );
  });
});

import { describe, expect, it } from "vitest";
import { checkSenderDomain } from "./sender-domain.js";

const config = { freeMailboxDomains: ["mail.example.net", "Free.Example.org"] };

describe("checkSenderDomain", () => {
  it("refuses a listed free-mailbox domain", () => {
    expect(checkSenderDomain("mail.example.net", config)).toEqual({
      ok: false,
      code: "sender_domain_not_allowed",
    });
  });

  it("ignores letter case in the domain and in the list", () => {
    expect(checkSenderDomain("MAIL.Example.NET", config).ok).toBe(false);
    expect(checkSenderDomain("free.example.org", config).ok).toBe(false);
  });

  it("refuses a subdomain of a listed domain", () => {
    expect(checkSenderDomain("news.free.example.org", config).ok).toBe(false);
  });

  it("allows a different domain that only ends with the same letters", () => {
    expect(checkSenderDomain("notfree.example.org", config)).toEqual({ ok: true });
    expect(checkSenderDomain("example.net", config)).toEqual({ ok: true });
  });

  it("allows any domain when the list is empty", () => {
    expect(checkSenderDomain("mail.example.net", { freeMailboxDomains: [] })).toEqual({ ok: true });
  });

  it("skips blank entries in the list", () => {
    expect(checkSenderDomain("example.com", { freeMailboxDomains: ["", "  "] })).toEqual({
      ok: true,
    });
  });
});

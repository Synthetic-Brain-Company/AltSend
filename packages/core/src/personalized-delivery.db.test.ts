import {
  accounts,
  activityLogEntries,
  broadcasts,
  contacts,
  createDb,
  domains,
  eq,
  messages,
  senderIdentities,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type DeliverMarketingDeps, deliverMarketingMessage } from "./deliver-marketing.js";
import type { DeliverMessageConfig } from "./deliver-message.js";

// Placeholders in a marketing email (D-125): each email is filled from the details of the one
// contact it goes to. Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const config: DeliverMessageConfig = {
  pausedRetryAfterMs: 60_000,
  sesRetryAfterMs: 5_000,
  sesBlockErrorTypes: ["AccountSuspendedException"],
};
const NOW = new Date("2026-12-29T12:00:00.000Z");

type Sent = { mime: string; messageId: string };

function makeDeps(sent: Sent[]): DeliverMarketingDeps {
  return {
    now: () => NOW,
    takeSlot: async () => ({ allowed: true }),
    send: async (input) => {
      sent.push(input);
      return { ok: true, sesMessageId: `ses-example-${sent.length}` };
    },
    unsubscribeUrl: async (messageId) => `https://links.example.com/unsubscribe/${messageId}.sig`,
  };
}

// The text part and the HTML part of a built email.
function partsOf(mime: string): { text: string; html: string | null } {
  const decode = (part: string) =>
    Buffer.from((part.split("\r\n\r\n")[1] ?? "").replace(/\s+/g, ""), "base64").toString("utf8");
  if (!mime.includes("multipart/alternative")) {
    return { text: decode(mime), html: null };
  }
  const parts = mime.split(/--=_altsend_[A-Za-z0-9_]+(?:--)?\r\n/).slice(1);
  return { text: decode(parts[0] ?? ""), html: decode(parts[1] ?? "") };
}
const subjectOf = (mime: string) => /^Subject: (.*)$/m.exec(mime)?.[1]?.trim();

describe("a marketing email with placeholders", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  let contactCounter = 0;
  const run = Math.random().toString(36).slice(2, 10);

  async function setup(words: { subject: string; text: string; html?: string | null }) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Personal Delivery ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `pd${counter}-${run}.example.com`,
        status: "verified",
      })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId: account.id,
        domainId: domain.id,
        fromEmail: `news@${domain.name}`,
        fromName: "Example News",
      })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    const [broadcast] = await db
      .insert(broadcasts)
      .values({
        accountId: account.id,
        name: "December news",
        senderId: sender.id,
        subject: words.subject,
        bodyText: words.text,
        bodyHtml: words.html ?? null,
        status: "sending",
      })
      .returning();
    if (!broadcast) throw new Error("Setup failed.");
    return { accountId: account.id, domain, sender, broadcast };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  async function email(
    s: Setup,
    details: { firstName?: string; lastName?: string; attributes?: Record<string, string> } = {},
  ) {
    const [contact] = await db
      .insert(contacts)
      .values({
        accountId: s.accountId,
        email: `p${++contactCounter}-${run}@example.org`,
        subscriptionStatus: "subscribed",
        ...details,
      })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        accountId: s.accountId,
        domainId: s.domain.id,
        contactId: contact.id,
        stream: "marketing",
        fromAddress: s.sender.fromEmail,
        fromName: "Example News",
        subject: s.broadcast.subject,
        broadcastId: s.broadcast.id,
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    return { message, contact };
  }

  async function deliver(s: Setup, messageId: string) {
    const sent: Sent[] = [];
    const result = await deliverMarketingMessage(db, makeDeps(sent), config, {
      accountId: s.accountId,
      messageId,
    });
    expect(result).toMatchObject({ outcome: "sent" });
    return sent[0]?.mime ?? "";
  }

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(broadcasts).where(eq(broadcasts.accountId, id));
      await db.delete(senderIdentities).where(eq(senderIdentities.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("fills the subject, the text and the HTML for each contact from their own details", async () => {
    const s = await setup({
      subject: "News for {{firstName|friend}}",
      text: "Hello {{firstName|friend}} {{lastName|}}. City: {{city|your city}}.",
      html: "<p>Hello {{firstName|friend}}. City: {{city|your city}}.</p>",
    });
    const ann = await email(s, {
      firstName: "Ann",
      lastName: "Example",
      attributes: { city: "Oslo" },
    });
    const nobody = await email(s);

    const annMime = await deliver(s, ann.message.id);
    expect(subjectOf(annMime)).toBe("News for Ann");
    const annParts = partsOf(annMime);
    expect(annParts.text).toContain("Hello Ann Example. City: Oslo.");
    expect(annParts.html).toContain("<p>Hello Ann. City: Oslo.</p>");

    // The contact with no details gets the fallbacks, and nothing of Ann.
    const otherMime = await deliver(s, nobody.message.id);
    expect(subjectOf(otherMime)).toBe("News for friend");
    const otherParts = partsOf(otherMime);
    expect(otherParts.text).toContain("Hello friend . City: your city.");
    expect(otherParts.html).toContain("<p>Hello friend. City: your city.</p>");
    expect(otherMime).not.toContain("Ann");
    expect(otherMime).not.toContain("Oslo");
  });

  it("gives the address of the contact as {{email}}, and a built-in name wins over a custom field", async () => {
    const s = await setup({ subject: "Hi", text: "Written to {{email}}." });
    const one = await email(s, { attributes: { email: "other@example.net" } });
    const mime = await deliver(s, one.message.id);
    expect(partsOf(mime).text).toContain(`Written to ${one.contact.email}.`);
    expect(mime).not.toContain("other@example.net");
  });

  it("escapes a value in the HTML only, and never fills a value again", async () => {
    const s = await setup({
      subject: "Hi {{firstName|friend}}",
      text: "Name: {{firstName|friend}}",
      html: "<p>Name: {{firstName|friend}}</p>",
    });
    const one = await email(s, { firstName: "<b>Bo</b> {{email}}" });
    const mime = await deliver(s, one.message.id);
    const parts = partsOf(mime);
    expect(parts.text).toContain("Name: <b>Bo</b> {{email}}");
    expect(parts.html).toContain("<p>Name: &lt;b&gt;Bo&lt;/b&gt; {{email}}</p>");
    // The placeholder inside the value stays as words. It is not filled with the address.
    expect(parts.text).not.toContain(`Name: <b>Bo</b> ${one.contact.email}`);
  });

  it("cannot add a header through a name in the subject", async () => {
    const s = await setup({ subject: "Hi {{firstName|friend}}", text: "Hello" });
    // The contact checks refuse a line break in a name, so this row is made on purpose.
    const one = await email(s, { firstName: "Bo\r\nBcc: someone@example.org" });
    const mime = await deliver(s, one.message.id);
    const head = mime.split("\r\n\r\n")[0] ?? "";
    expect(head).not.toMatch(/^Bcc:/im);
    expect(subjectOf(mime)).toBe("Hi Bo  Bcc: someone@example.org");
  });

  it("keeps the placeholders in the saved broadcast, and builds the same email again on a retry", async () => {
    const s = await setup({
      subject: "Hi {{firstName|friend}}",
      text: "Hello {{firstName|friend}}",
    });
    const one = await email(s, { firstName: "Ann" });
    const first = await deliver(s, one.message.id);
    const [saved] = await db.select().from(broadcasts).where(eq(broadcasts.id, s.broadcast.id));
    expect(saved).toMatchObject({
      subject: "Hi {{firstName|friend}}",
      bodyText: "Hello {{firstName|friend}}",
    });
    // The first email is sent. A second delivery of the same message does not send it again.
    const sent: Sent[] = [];
    const again = await deliverMarketingMessage(db, makeDeps(sent), config, {
      accountId: s.accountId,
      messageId: one.message.id,
    });
    expect(again).toMatchObject({ outcome: "skipped" });
    expect(sent).toEqual([]);
    expect(subjectOf(first)).toBe("Hi Ann");
  });

  it("leaves words with a stray {{ as they are, and still sends them", async () => {
    const s = await setup({ subject: "Price", text: "It costs {{ 5 dollars." });
    const one = await email(s, { firstName: "Ann" });
    const mime = await deliver(s, one.message.id);
    expect(partsOf(mime).text).toContain("It costs {{ 5 dollars.");
  });

  it("never reads a contact of another account for a placeholder", async () => {
    const a = await setup({ subject: "Hi", text: "Hello {{firstName|friend}}" });
    const b = await setup({ subject: "Hi", text: "Hello" });
    await email(b, { firstName: "Zed" });
    const one = await email(a);
    const mime = await deliver(a, one.message.id);
    expect(partsOf(mime).text).toContain("Hello friend");
    expect(mime).not.toContain("Zed");
  });
});

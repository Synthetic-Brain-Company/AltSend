import { createDb, eq, freeMailboxDomains } from "@altsend/db";
import { checkSenderDomain } from "@altsend/safeguards";
import { afterAll, describe, expect, it } from "vitest";
import { loadSenderDomainConfig } from "./load-sender-domain-config.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

// The starting list that migration 0008 puts in the table (D-027).
const STARTING_LIST = [
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "outlook.in",
  "hotmail.com",
  "hotmail.co.uk",
  "live.com",
  "msn.com",
  "yahoo.com",
  "yahoo.co.uk",
  "yahoo.co.in",
  "yahoo.in",
  "ymail.com",
  "rocketmail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "tutanota.com",
  "tuta.com",
  "gmx.com",
  "gmx.net",
  "mail.com",
  "zoho.com",
  "rediffmail.com",
  "yandex.com",
  "yandex.ru",
  "mail.ru",
  "qq.com",
  "163.com",
  "126.com",
];

describe("loadSenderDomainConfig", () => {
  const { db, close } = createDb(connectionString);
  const added: string[] = [];

  afterAll(async () => {
    for (const domain of added) {
      await db.delete(freeMailboxDomains).where(eq(freeMailboxDomains.domain, domain));
    }
    await close();
  });

  it("gives the whole starting list that the migration put in the table", async () => {
    const config = await loadSenderDomainConfig(db);
    for (const domain of STARTING_LIST) expect(config.freeMailboxDomains).toContain(domain);
  });

  it("gives each domain once, in lower case", async () => {
    const { freeMailboxDomains: list } = await loadSenderDomainConfig(db);
    expect(new Set(list).size).toBe(list.length);
    for (const domain of list) expect(domain).toBe(domain.toLowerCase().trim());
  });

  it("gives every starting row an ID of the right shape", async () => {
    const rows = await db.select({ id: freeMailboxDomains.id }).from(freeMailboxDomains);
    expect(rows.length).toBeGreaterThanOrEqual(STARTING_LIST.length);
    for (const row of rows) expect(row.id).toMatch(/^fmd_[0-9A-Za-z]{24}$/);
  });

  it("refuses a free mailbox sender and lets an own domain through", async () => {
    const config = await loadSenderDomainConfig(db);
    for (const domain of ["gmail.com", "GMAIL.COM", "mail.gmail.com", "yahoo.co.in"]) {
      expect(checkSenderDomain(domain, config)).toMatchObject({
        ok: false,
        code: "sender_domain_not_allowed",
      });
    }
    for (const domain of ["verified.example.com", "notgmail.com", "gmail.com.example.org"]) {
      expect(checkSenderDomain(domain, config)).toEqual({ ok: true });
    }
  });

  it("sees a row that was added, and stops seeing it once it is removed, with no release", async () => {
    const domain = "custom-free.example.net";
    added.push(domain);
    expect(checkSenderDomain(domain, await loadSenderDomainConfig(db)).ok).toBe(true);

    await db.insert(freeMailboxDomains).values({ domain });
    expect(checkSenderDomain(domain, await loadSenderDomainConfig(db)).ok).toBe(false);
    expect(checkSenderDomain(`mail.${domain}`, await loadSenderDomainConfig(db)).ok).toBe(false);

    await db.delete(freeMailboxDomains).where(eq(freeMailboxDomains.domain, domain));
    expect(checkSenderDomain(domain, await loadSenderDomainConfig(db)).ok).toBe(true);
  });

  it("throws when the list is empty, so a missing list cannot let free mailboxes through", async () => {
    // The transaction ALWAYS rolls back, even when the code under test is wrong, so this test can
    // never empty the real list. It keeps what the loader did and checks it after the rollback.
    const rollback = new Error("Roll back on purpose.");
    let outcome: unknown = "did not throw";
    await db
      .transaction(async (tx) => {
        await tx.delete(freeMailboxDomains);
        outcome = await loadSenderDomainConfig(tx).then(
          () => "did not throw",
          (error: unknown) => error,
        );
        throw rollback;
      })
      .catch((error: unknown) => {
        if (error !== rollback) throw error;
      });
    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as Error).message).toMatch(/free-mailbox list is empty/);
    // The real list is still there.
    expect((await loadSenderDomainConfig(db)).freeMailboxDomains).toContain("gmail.com");
  });
});

import {
  accounts,
  activityLogEntries,
  approvalRequests,
  createDb,
  domains,
  eq,
  inArray,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { decideApprovalAs } from "./approvals.js";
import {
  addDomainAs,
  type DomainIdentityClient,
  type DomainIdentityFailure,
  type DomainIdentityState,
  dkimRecords,
  getDomainRecordsAs,
  removeDomainAs,
  verifyDomainAs,
} from "./domain-setup.js";
import type { PersonCaller } from "./person-caller.js";
import { listDomainsAs } from "./read-domains.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const TOKENS = ["aaa111", "bbb222", "ccc333"];

// A stand-in for SES. It keeps every call, and its answers can change during a test.
function makeSes() {
  const calls: string[] = [];
  const ses = {
    calls,
    created: { ok: true, identity: { state: "pending", dkimTokens: TOKENS } } as
      | { ok: true; identity: DomainIdentityState }
      | { ok: false; reason: DomainIdentityFailure },
    seen: { ok: true, identity: { state: "pending", dkimTokens: TOKENS } } as
      | { ok: true; identity: DomainIdentityState }
      | { ok: false; reason: DomainIdentityFailure },
    removed: { ok: true } as { ok: true } | { ok: false; reason: DomainIdentityFailure },
    onGet: undefined as undefined | (() => Promise<void>),
    onCreate: undefined as undefined | (() => Promise<void>),
  };
  const client: DomainIdentityClient = {
    async create(domain) {
      calls.push(`create ${domain}`);
      await ses.onCreate?.();
      return ses.created;
    },
    async get(domain) {
      calls.push(`get ${domain}`);
      await ses.onGet?.();
      return ses.seen;
    },
    async remove(domain) {
      calls.push(`remove ${domain}`);
      return ses.removed;
    },
  };
  return { ses, client };
}

describe("domain setup", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  // Domain names are unique across accounts, and CI shares one database. A random part keeps
  // this run apart from every other run.
  const run = Math.random().toString(36).slice(2, 10);
  const nameOf = () => `d${++counter}-${run}.example.com`;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Domains ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  const key = (
    accountId: string,
    scopes: KeyCaller["scopes"] = ["domains:read", "domains:write"],
  ): KeyCaller => ({ kind: "key", accountId, keyId: "key_exampledomain", scopes });
  const owner = (accountId: string): PersonCaller => ({
    kind: "person",
    accountId,
    userId: "usr_exampleuser",
    role: "owner",
  });

  async function add(accountId: string, client: DomainIdentityClient, name = nameOf()) {
    const result = await addDomainAs(db, key(accountId), { name }, client);
    if (!result.ok) throw new Error(`Setup failed: ${result.error.code}`);
    return { ...result, name };
  }

  const actions = async (accountId: string) =>
    (
      await db
        .select({ action: activityLogEntries.action })
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, accountId))
    )
      .map((row) => row.action)
      .sort();

  const rowOf = async (id: string) => {
    const [row] = await db.select().from(domains).where(eq(domains.id, id));
    if (!row) throw new Error("No row.");
    return row;
  };

  async function approve(accountId: string, domainId: string) {
    const [request] = await db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.subjectId, domainId));
    if (!request) throw new Error("No request.");
    const decided = await decideApprovalAs(db, owner(accountId), {
      approvalId: request.id,
      decision: "approve",
    });
    if (!decided.ok) throw new Error("Approve failed.");
    return request.id;
  }

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
      await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
      await db.delete(domains).where(inArray(domains.accountId, accountIds));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    await close();
  });

  describe("dkimRecords", () => {
    it("gives one CNAME record for each token", () => {
      expect(dkimRecords("mail.example.com", TOKENS)).toEqual([
        {
          type: "CNAME",
          name: "aaa111._domainkey.mail.example.com",
          value: "aaa111.dkim.amazonses.com",
        },
        {
          type: "CNAME",
          name: "bbb222._domainkey.mail.example.com",
          value: "bbb222.dkim.amazonses.com",
        },
        {
          type: "CNAME",
          name: "ccc333._domainkey.mail.example.com",
          value: "ccc333.dkim.amazonses.com",
        },
      ]);
      expect(dkimRecords("mail.example.com", [])).toEqual([]);
    });
  });

  describe("addDomainAs", () => {
    it("adds a pending domain with the DNS records, and logs it", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      const name = nameOf();
      const result = await addDomainAs(db, key(account), { name }, client);
      expect(result).toMatchObject({
        ok: true,
        created: true,
        domain: { name, status: "pending" },
        dnsRecords: dkimRecords(name, TOKENS),
      });
      if (!result.ok) return;
      expect(result.domain.id).toMatch(/^dom_[0-9A-Za-z]{24}$/);
      expect(ses.calls).toEqual([`create ${name}`]);
      const row = await rowOf(result.domain.id);
      expect(row).toMatchObject({
        accountId: account,
        status: "pending",
        dkimTokens: TOKENS,
        checkedAt: null,
      });
      expect(await actions(account)).toEqual(["domain.added"]);
      const [entry] = await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, account));
      expect(entry).toMatchObject({
        actorType: "key",
        actorId: "key_exampledomain",
        targetType: "domain",
        targetId: result.domain.id,
      });
    });

    it("trims the name and makes it lower case", async () => {
      const account = await makeAccount();
      const { client } = makeSes();
      const name = nameOf();
      const result = await addDomainAs(
        db,
        key(account),
        { name: `  ${name.toUpperCase()}  ` },
        client,
      );
      expect(result).toMatchObject({ ok: true, domain: { name } });
    });

    it("needs the domains:write scope, and calls nothing without it", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      const result = await addDomainAs(
        db,
        key(account, ["domains:read"]),
        { name: nameOf() },
        client,
      );
      expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
      expect(ses.calls).toEqual([]);
      expect(await actions(account)).toEqual([]);
    });

    it.each([
      "",
      "localhost",
      "no spaces.example.com",
      "under_score.example.com",
      "-dash.example.com",
      "example.com/path",
      "a..example.com",
      "example.c",
      "1.2.3.4",
    ])("refuses the name %j with invalid_domain and the field name", async (name) => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      const result = await addDomainAs(db, key(account), { name }, client);
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_domain", field: "name" } });
      expect(ses.calls).toEqual([]);
      expect(await db.select().from(domains).where(eq(domains.accountId, account))).toEqual([]);
    });

    it.each(["gmail.com", "mail.gmail.com", "GMAIL.COM"])(
      "refuses the free mailbox domain %s",
      async (name) => {
        const account = await makeAccount();
        const { ses, client } = makeSes();
        const result = await addDomainAs(db, key(account), { name }, client);
        expect(result).toMatchObject({
          ok: false,
          error: { code: "invalid_domain", field: "name" },
        });
        expect(ses.calls).toEqual([]);
      },
    );

    it("gives the domain that is already there when the account adds it again", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      const first = await add(account, client);
      ses.calls.length = 0;
      const again = await addDomainAs(db, key(account), { name: first.name }, client);
      expect(again).toMatchObject({
        ok: true,
        created: false,
        domain: { id: first.domain.id, status: "pending" },
        dnsRecords: dkimRecords(first.name, TOKENS),
      });
      expect(ses.calls).toEqual([]);
      expect(await actions(account)).toEqual(["domain.added"]);
    });

    it("refuses a domain that another account uses, with domain_taken, and leaves no row", async () => {
      const first = await makeAccount();
      const second = await makeAccount();
      const { ses, client } = makeSes();
      const { name } = await add(first, client);
      ses.calls.length = 0;
      const result = await addDomainAs(db, key(second), { name }, client);
      expect(result).toMatchObject({ ok: false, error: { code: "domain_taken", field: "name" } });
      expect(ses.calls).toEqual([]);
      expect(await db.select().from(domains).where(eq(domains.accountId, second))).toEqual([]);
      expect(await actions(second)).toEqual([]);
    });

    it("lets another account use the name after the first account removed it", async () => {
      const first = await makeAccount();
      const second = await makeAccount();
      const { client } = makeSes();
      const { name, domain } = await add(first, client);
      await removeDomainAs(db, key(first), { domainId: domain.id }, client);
      await approve(first, domain.id);
      await removeDomainAs(db, key(first), { domainId: domain.id }, client);
      const result = await addDomainAs(db, key(second), { name }, client);
      expect(result).toMatchObject({ ok: true, created: true });
    });

    it("lets only one of two accounts win when both add the same name at once", async () => {
      const first = await makeAccount();
      const second = await makeAccount();
      const { ses, client } = makeSes();
      ses.onCreate = () => new Promise((resolve) => setTimeout(resolve, 30));
      const name = nameOf();
      const results = await Promise.all([
        addDomainAs(db, key(first), { name }, client),
        addDomainAs(db, key(second), { name }, client),
      ]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok)).toMatchObject([{ error: { code: "domain_taken" } }]);
      const rows = await db.select().from(domains).where(eq(domains.name, name));
      expect(rows).toHaveLength(1);
    });

    it("makes one domain when the same account adds the same name twice at once", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      ses.onCreate = () => new Promise((resolve) => setTimeout(resolve, 30));
      const name = nameOf();
      const results = await Promise.all([
        addDomainAs(db, key(account), { name }, client),
        addDomainAs(db, key(account), { name }, client),
      ]);
      expect(results.map((r) => r.ok && r.created).sort()).toEqual([false, true]);
      expect(await db.select().from(domains).where(eq(domains.name, name))).toHaveLength(1);
      expect(await actions(account)).toEqual(["domain.added"]);
    });

    it("saves nothing when SES cannot make the domain", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      ses.created = { ok: false, reason: "unavailable" };
      const result = await addDomainAs(db, key(account), { name: nameOf() }, client);
      expect(result).toMatchObject({ ok: false, error: { code: "domain_service_unavailable" } });
      expect(await db.select().from(domains).where(eq(domains.accountId, account))).toEqual([]);
      expect(await actions(account)).toEqual([]);
    });

    it("takes over an identity that SES already has, when no account uses the name", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      ses.created = { ok: false, reason: "exists" };
      ses.seen = {
        ok: true,
        identity: { state: "pending", dkimTokens: ["old111", "old222", "old333"] },
      };
      const name = nameOf();
      const result = await addDomainAs(db, key(account), { name }, client);
      expect(result).toMatchObject({
        ok: true,
        created: true,
        dnsRecords: dkimRecords(name, ["old111", "old222", "old333"]),
      });
      expect(ses.calls).toEqual([`create ${name}`, `get ${name}`]);
    });

    it("fails when SES says the identity exists but cannot read it", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      ses.created = { ok: false, reason: "exists" };
      ses.seen = { ok: false, reason: "unavailable" };
      const result = await addDomainAs(db, key(account), { name: nameOf() }, client);
      expect(result).toMatchObject({ ok: false, error: { code: "domain_service_unavailable" } });
    });

    it("starts a removed domain again as pending, with the same ID and a new check", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      const { name, domain } = await add(account, client);
      await verifyDomainAs(db, key(account), { domainId: domain.id }, client);
      expect((await rowOf(domain.id)).checkedAt).not.toBeNull();
      await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      await approve(account, domain.id);
      await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      expect((await rowOf(domain.id)).status).toBe("removed");
      ses.created = {
        ok: true,
        identity: { state: "pending", dkimTokens: ["new111", "new222", "new333"] },
      };
      const again = await addDomainAs(db, key(account), { name }, client);
      expect(again).toMatchObject({
        ok: true,
        created: true,
        domain: { id: domain.id, status: "pending" },
        dnsRecords: dkimRecords(name, ["new111", "new222", "new333"]),
      });
      expect(await db.select().from(domains).where(eq(domains.name, name))).toHaveLength(1);
      expect((await rowOf(domain.id)).checkedAt).toBeNull();
    });
  });

  describe("verifyDomainAs", () => {
    it("makes the domain verified when SES lets it send, and logs it once", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      const { domain, name } = await add(account, client);
      ses.seen = { ok: true, identity: { state: "verified", dkimTokens: TOKENS } };
      const result = await verifyDomainAs(db, key(account), { domainId: domain.id }, client);
      expect(result).toMatchObject({
        ok: true,
        changed: true,
        domain: { id: domain.id, name, status: "verified" },
        dnsRecords: dkimRecords(name, TOKENS),
      });
      const row = await rowOf(domain.id);
      expect(row.status).toBe("verified");
      expect(row.checkedAt).not.toBeNull();
      // A second check says the same and writes nothing.
      const again = await verifyDomainAs(db, key(account), { domainId: domain.id }, client);
      expect(again).toMatchObject({ ok: true, changed: false, domain: { status: "verified" } });
      expect(await actions(account)).toEqual(["domain.added", "domain.verified"]);
    });

    it("keeps the domain pending while SES still checks, and writes no log entry", async () => {
      const account = await makeAccount();
      const { client } = makeSes();
      const { domain } = await add(account, client);
      const result = await verifyDomainAs(db, key(account), { domainId: domain.id }, client);
      expect(result).toMatchObject({ ok: true, changed: false, domain: { status: "pending" } });
      expect((await rowOf(domain.id)).checkedAt).not.toBeNull();
      expect(await actions(account)).toEqual(["domain.added"]);
    });

    it("makes the domain failed when SES gave up", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      const { domain } = await add(account, client);
      ses.seen = { ok: true, identity: { state: "failed", dkimTokens: TOKENS } };
      const result = await verifyDomainAs(db, key(account), { domainId: domain.id }, client);
      expect(result).toMatchObject({ ok: true, changed: true, domain: { status: "failed" } });
      expect(await actions(account)).toEqual(["domain.added", "domain.failed"]);
    });

    it("puts a verified domain back to pending when SES stops accepting it", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      const { domain } = await add(account, client);
      ses.seen = { ok: true, identity: { state: "verified", dkimTokens: TOKENS } };
      await verifyDomainAs(db, key(account), { domainId: domain.id }, client);
      ses.seen = { ok: true, identity: { state: "pending", dkimTokens: TOKENS } };
      const result = await verifyDomainAs(db, key(account), { domainId: domain.id }, client);
      expect(result).toMatchObject({ ok: true, changed: true, domain: { status: "pending" } });
      expect(await actions(account)).toEqual(["domain.added", "domain.pending", "domain.verified"]);
    });

    it("saves the tokens that SES gives now, and gives the records for them", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      const { domain, name } = await add(account, client);
      const fresh = ["new111", "new222", "new333"];
      ses.seen = { ok: true, identity: { state: "pending", dkimTokens: fresh } };
      const result = await verifyDomainAs(db, key(account), { domainId: domain.id }, client);
      expect(result).toMatchObject({ ok: true, dnsRecords: dkimRecords(name, fresh) });
      expect((await rowOf(domain.id)).dkimTokens).toEqual(fresh);
      const again = await getDomainRecordsAs(db, key(account), { domainId: domain.id });
      expect(again).toMatchObject({ ok: true, dnsRecords: dkimRecords(name, fresh) });
    });

    it("makes the domain failed when SES does not know it", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      const { domain } = await add(account, client);
      ses.seen = { ok: false, reason: "not_found" };
      const result = await verifyDomainAs(db, key(account), { domainId: domain.id }, client);
      expect(result).toMatchObject({ ok: true, changed: true, domain: { status: "failed" } });
    });

    it("changes nothing when SES cannot be reached", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      const { domain } = await add(account, client);
      ses.seen = { ok: false, reason: "unavailable" };
      const result = await verifyDomainAs(db, key(account), { domainId: domain.id }, client);
      expect(result).toMatchObject({ ok: false, error: { code: "domain_service_unavailable" } });
      const row = await rowOf(domain.id);
      expect(row.status).toBe("pending");
      expect(row.checkedAt).toBeNull();
    });

    it("needs the domains:write scope", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      const { domain } = await add(account, client);
      ses.calls.length = 0;
      const result = await verifyDomainAs(
        db,
        key(account, ["domains:read"]),
        { domainId: domain.id },
        client,
      );
      expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
      expect(ses.calls).toEqual([]);
    });

    it.each(["nonsense", "dom_short", "dom_!!!!!!!!!!!!!!!!!!!!!!!!"])(
      "answers domain_not_found for the ID %s, without calling SES",
      async (id) => {
        const account = await makeAccount();
        const { ses, client } = makeSes();
        const result = await verifyDomainAs(db, key(account), { domainId: id }, client);
        expect(result).toMatchObject({
          ok: false,
          error: { code: "domain_not_found", field: "id" },
        });
        expect(ses.calls).toEqual([]);
      },
    );

    it("answers domain_not_found for another account's domain, and leaves it alone", async () => {
      const first = await makeAccount();
      const second = await makeAccount();
      const { ses, client } = makeSes();
      const { domain } = await add(first, client);
      ses.calls.length = 0;
      ses.seen = { ok: true, identity: { state: "verified", dkimTokens: TOKENS } };
      const result = await verifyDomainAs(db, key(second), { domainId: domain.id }, client);
      expect(result).toMatchObject({ ok: false, error: { code: "domain_not_found" } });
      expect(ses.calls).toEqual([]);
      expect((await rowOf(domain.id)).status).toBe("pending");
    });

    it("answers domain_not_found for a removed domain, without calling SES", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      const { domain } = await add(account, client);
      await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      await approve(account, domain.id);
      await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      ses.calls.length = 0;
      const result = await verifyDomainAs(db, key(account), { domainId: domain.id }, client);
      expect(result).toMatchObject({ ok: false, error: { code: "domain_not_found" } });
      expect(ses.calls).toEqual([]);
    });

    it("never brings back a domain that was removed while the check ran", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      const { domain } = await add(account, client);
      ses.seen = { ok: true, identity: { state: "verified", dkimTokens: TOKENS } };
      ses.onGet = async () => {
        await db.update(domains).set({ status: "removed" }).where(eq(domains.id, domain.id));
      };
      const result = await verifyDomainAs(db, key(account), { domainId: domain.id }, client);
      expect(result).toMatchObject({ ok: false, error: { code: "domain_not_found" } });
      expect((await rowOf(domain.id)).status).toBe("removed");
    });
  });

  describe("getDomainRecordsAs", () => {
    it("gives the records of a pending domain", async () => {
      const account = await makeAccount();
      const { client } = makeSes();
      const { domain, name } = await add(account, client);
      const result = await getDomainRecordsAs(db, key(account), { domainId: domain.id });
      expect(result).toMatchObject({
        ok: true,
        domain: { id: domain.id, name, status: "pending" },
        dnsRecords: dkimRecords(name, TOKENS),
      });
    });

    it("gives no records for a removed domain", async () => {
      const account = await makeAccount();
      const { client } = makeSes();
      const { domain } = await add(account, client);
      await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      await approve(account, domain.id);
      await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      const result = await getDomainRecordsAs(db, key(account), { domainId: domain.id });
      expect(result).toMatchObject({ ok: true, domain: { status: "removed" }, dnsRecords: [] });
    });

    it("needs the domains:read scope", async () => {
      const account = await makeAccount();
      const result = await getDomainRecordsAs(db, key(account, ["domains:write"]), {
        domainId: "dom_x",
      });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
    });

    it("answers domain_not_found for a bad ID and for another account's domain", async () => {
      const first = await makeAccount();
      const second = await makeAccount();
      const { client } = makeSes();
      const { domain } = await add(first, client);
      for (const id of ["nonsense", domain.id]) {
        const result = await getDomainRecordsAs(db, key(second), { domainId: id });
        expect(result).toMatchObject({
          ok: false,
          error: { code: "domain_not_found", field: "id" },
        });
      }
    });
  });

  describe("removeDomainAs", () => {
    it("asks a person first, and removes nothing", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      const { domain, name } = await add(account, client);
      ses.calls.length = 0;
      const result = await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      expect(result).toMatchObject({
        ok: true,
        outcome: "approval_pending",
        domain: { id: domain.id },
      });
      if (!result.ok || result.outcome !== "approval_pending") return;
      expect(result.approvalId).toMatch(/^apr_[0-9A-Za-z]{24}$/);
      expect(ses.calls).toEqual([]);
      expect((await rowOf(domain.id)).status).toBe("pending");
      const [request] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.accountId, account));
      expect(request).toMatchObject({
        id: result.approvalId,
        kind: "domain_change",
        status: "pending",
        subjectType: "domain",
        subjectId: domain.id,
        requestedByType: "key",
        requestedById: "key_exampledomain",
      });
      expect(request?.summary).toContain(name);
      expect(await actions(account)).toEqual(["approval.requested.domain_change", "domain.added"]);
    });

    it("gives the same request when asked again, and does not make a second one", async () => {
      const account = await makeAccount();
      const { client } = makeSes();
      const { domain } = await add(account, client);
      const first = await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      const second = await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      expect(first).toMatchObject({ outcome: "approval_pending" });
      expect(second).toMatchObject({ outcome: "approval_pending" });
      if (!first.ok || !second.ok) return;
      if (first.outcome !== "approval_pending" || second.outcome !== "approval_pending") return;
      expect(second.approvalId).toBe(first.approvalId);
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, account)),
      ).toHaveLength(1);
    });

    it("removes the domain once a person approved, deletes it in SES, and uses the approval", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      const { domain, name } = await add(account, client);
      await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      const approvalId = await approve(account, domain.id);
      ses.calls.length = 0;
      const result = await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      expect(result).toMatchObject({
        ok: true,
        outcome: "removed",
        changed: true,
        domain: { id: domain.id, status: "removed" },
      });
      expect(ses.calls).toEqual([`remove ${name}`]);
      expect((await rowOf(domain.id)).status).toBe("removed");
      const [request] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, approvalId));
      expect(request?.usedAt).not.toBeNull();
      expect(await actions(account)).toEqual([
        "approval.approved.domain_change",
        "approval.requested.domain_change",
        "approval.used.domain_change",
        "domain.added",
        "domain.removed",
      ]);
    });

    it("says the domain is already removed, and calls nothing, when asked again", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      const { domain } = await add(account, client);
      await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      await approve(account, domain.id);
      await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      ses.calls.length = 0;
      const again = await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      expect(again).toMatchObject({ ok: true, outcome: "removed", changed: false });
      expect(ses.calls).toEqual([]);
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, account)),
      ).toHaveLength(1);
    });

    it("keeps the domain and the approval when SES cannot delete it, so the call can be repeated", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      const { domain } = await add(account, client);
      await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      const approvalId = await approve(account, domain.id);
      ses.removed = { ok: false, reason: "unavailable" };
      const failed = await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      expect(failed).toMatchObject({ ok: false, error: { code: "domain_service_unavailable" } });
      expect((await rowOf(domain.id)).status).toBe("pending");
      const [request] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, approvalId));
      expect(request?.usedAt).toBeNull();
      expect(await actions(account)).not.toContain("domain.removed");
      expect(await actions(account)).not.toContain("approval.used.domain_change");
      ses.removed = { ok: true };
      const retried = await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      expect(retried).toMatchObject({ ok: true, outcome: "removed", changed: true });
    });

    it("does not remove a domain after a person rejected the request, and asks again", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      const { domain } = await add(account, client);
      const asked = await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await decideApprovalAs(db, owner(account), {
        approvalId: asked.approvalId,
        decision: "reject",
      });
      ses.calls.length = 0;
      const result = await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      expect(result).toMatchObject({ ok: true, outcome: "approval_pending" });
      if (!result.ok || result.outcome !== "approval_pending") return;
      expect(result.approvalId).not.toBe(asked.approvalId);
      expect(ses.calls).toEqual([]);
      expect((await rowOf(domain.id)).status).toBe("pending");
    });

    it("needs a new approval to remove the domain again after it was added back", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      const { domain, name } = await add(account, client);
      await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      await approve(account, domain.id);
      await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      await addDomainAs(db, key(account), { name }, client);
      ses.calls.length = 0;
      const result = await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      expect(result).toMatchObject({ ok: true, outcome: "approval_pending" });
      expect(ses.calls).toEqual([]);
      expect((await rowOf(domain.id)).status).toBe("pending");
    });

    it("lets one approval remove the domain only once when two calls run at the same time", async () => {
      const account = await makeAccount();
      const { ses, client } = makeSes();
      const { domain } = await add(account, client);
      await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      await approve(account, domain.id);
      ses.calls.length = 0;
      const results = await Promise.all([
        removeDomainAs(db, key(account), { domainId: domain.id }, client),
        removeDomainAs(db, key(account), { domainId: domain.id }, client),
      ]);
      expect(results.map((r) => r.ok && r.outcome === "removed" && r.changed).sort()).toEqual([
        false,
        true,
      ]);
      expect(results.every((r) => r.ok && r.outcome === "removed")).toBe(true);
      expect(ses.calls.filter((c) => c.startsWith("remove"))).toHaveLength(1);
      // The call that lost did not open a new request for a domain that is already gone.
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, account)),
      ).toHaveLength(1);
      expect((await rowOf(domain.id)).status).toBe("removed");
    });

    it("keeps the removed domain in the list, and finds it with the status filter", async () => {
      const account = await makeAccount();
      const { client } = makeSes();
      const { domain } = await add(account, client);
      await add(account, client);
      await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      await approve(account, domain.id);
      await removeDomainAs(db, key(account), { domainId: domain.id }, client);
      const all = await listDomainsAs(db, key(account), {});
      expect(all).toMatchObject({ ok: true });
      if (!all.ok) return;
      expect(all.domains.map((d) => d.status).sort()).toEqual(["pending", "removed"]);
      const removed = await listDomainsAs(db, key(account), { status: "removed" });
      expect(removed).toMatchObject({ ok: true, domains: [{ id: domain.id, status: "removed" }] });
    });

    it("needs the domains:write scope", async () => {
      const account = await makeAccount();
      const { client } = makeSes();
      const { domain } = await add(account, client);
      const result = await removeDomainAs(
        db,
        key(account, ["domains:read"]),
        { domainId: domain.id },
        client,
      );
      expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, account)),
      ).toEqual([]);
    });

    it("answers domain_not_found for a bad ID and for another account's domain, and asks nobody", async () => {
      const first = await makeAccount();
      const second = await makeAccount();
      const { ses, client } = makeSes();
      const { domain } = await add(first, client);
      ses.calls.length = 0;
      for (const id of ["nonsense", domain.id]) {
        const result = await removeDomainAs(db, key(second), { domainId: id }, client);
        expect(result).toMatchObject({
          ok: false,
          error: { code: "domain_not_found", field: "id" },
        });
      }
      expect(ses.calls).toEqual([]);
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, second)),
      ).toEqual([]);
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, first)),
      ).toEqual([]);
    });
  });
});

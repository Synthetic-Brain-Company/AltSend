import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Team invites (D-153) are for a signed-in person only. A key, an agent or an MCP tool must never
// invite a person, end an invite, or join an account (CLAUDE.md, rule 2). An invite never makes an
// owner, and the token never leaves the door that sends the email. These tests read the source as
// text, like the other tests in this folder. They need no database. The behavior is tested in
// packages/core/src/team-invites.db.test.ts and tests/access/team-invites.db.test.ts.

const root = join(import.meta.dirname, "..", "..");

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === ".wrangler") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path));
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(path);
  }
  return files;
}

const sources = [...sourceFiles(join(root, "apps")), ...sourceFiles(join(root, "packages"))];
const read = (path: string) => readFileSync(path, "utf8");
const rel = (path: string) => path.slice(root.length + 1).replaceAll("\\", "/");
const core = read(join(root, "packages/core/src/team-invites.ts"));
const app = read(join(root, "apps/api/src/app.ts"));
const wiring = read(join(root, "apps/api/src/index.ts"));

// The text of one exported function, from its signature to the next top-level `}`.
function functionText(text: string, name: string): string {
  const start = text.indexOf(`export async function ${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  return text.slice(start, text.indexOf("\n}\n", start));
}

describe("only a person can invite and join", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(sources.length).toBeGreaterThan(100);
    expect(core.length).toBeGreaterThan(1000);
    expect(wiring.length).toBeGreaterThan(1000);
  });

  it("saves and changes an invite in one file only", () => {
    const writing = sources
      .filter((file) => /\b(?:insert|update|delete)\(memberInvites\)/.test(read(file)))
      .map(rel);
    expect(writing).toEqual(["packages/core/src/team-invites.ts"]);
  });

  it("names the four invite functions in core, the API wiring and nowhere else", () => {
    const users = sources
      .filter((file) =>
        /\b(?:inviteMemberAs|listInvitesAs|revokeInviteAs|acceptInviteAs)\b/.test(read(file)),
      )
      .map(rel)
      .sort();
    expect(users).toEqual([
      "apps/api/src/index.ts",
      "packages/core/src/index.ts",
      "packages/core/src/team-invites.ts",
    ]);
  });

  it("refuses anything but a person first in each function, and an owner or an admin in three", () => {
    for (const name of ["inviteMemberAs", "listInvitesAs", "revokeInviteAs", "acceptInviteAs"]) {
      const body = functionText(core, name);
      const first = body.slice(body.indexOf("{\n", body.indexOf("): Promise<")) + 2);
      expect(first.trimStart().startsWith('if (caller.kind !== "person"'), name).toBe(true);
      if (name !== "acceptInviteAs") {
        expect(first.slice(0, 200), name).toContain("TEAM_ROLES.includes(caller.role)");
      }
    }
    expect(core).toContain('const TEAM_ROLES: readonly string[] = ["owner", "admin"];');
  });

  it("never makes an owner by an invite", () => {
    expect(core).toContain('PERSON_ROLES.filter((role) => role !== "owner")');
    const body = functionText(core, "inviteMemberAs");
    expect(body).toContain("INVITE_ROLES.find(");
    const schema = read(join(root, "packages/db/src/schema.ts"));
    expect(schema).toMatch(/member_invites_role_not_owner[\s\S]{0,80}<> 'owner'/);
  });

  it("lets a person join only with the token and the same address", () => {
    const body = functionText(core, "acceptInviteAs");
    expect(body).toContain("hashKeySecret(input.token)");
    expect(body).toContain("eq(memberInvites.tokenHash, tokenHash)");
    expect(body).toContain("normalizeEmail(person.email) !== invite.email");
    expect(body).toContain("invite.acceptedAt !== null");
    expect(body).toContain("invite.revokedAt !== null");
    expect(body).toContain("invite.expiresAt.getTime() <= now.getTime()");
    expect(body).toContain('.for("update")');
    // The one place where a person is added to an account by an invite.
    expect(core.match(/\.insert\(members\)/g)).toHaveLength(1);
  });

  it("saves the token as a hash only, and gives it to the door once", () => {
    expect(core).toContain("tokenHash,");
    expect(core).toContain("const tokenHash = await hashKeySecret(token);");
    const insert = functionText(core, "inviteMemberAs");
    const values = insert.slice(insert.indexOf(".insert(memberInvites)"));
    expect(values.slice(0, 400)).not.toMatch(/\btoken:/);
    // The read shape of an invite has no token and no hash.
    const shape = core.slice(
      core.indexOf("export type InviteRead"),
      core.indexOf("type InviteRow"),
    );
    expect(shape).not.toMatch(/token/i);
    const columns = core.slice(core.indexOf("const COLUMNS"), core.indexOf("// 32 random bytes"));
    expect(columns).not.toMatch(/token/i);
  });

  it("puts the token only in the email, in the one function that sends it", () => {
    const start = wiring.indexOf("async function inviteWithMail(");
    expect(start).toBeGreaterThan(-1);
    const body = wiring.slice(start, wiring.indexOf("\n}\n", start));
    expect(body.match(/made\.token/g)).toHaveLength(2);
    expect(body).toContain('link.searchParams.set("token", made.token)');
    expect(body).not.toMatch(/console\.\w+\([^)]*token/);
    // The answer of the door is the invite and a flag.
    expect(body).toContain("return { ok: true, invite: made.invite, duplicate: false };");
  });

  it("writes to the activity log by ID only, in the same transaction as the change", () => {
    const inserts = core.match(/tx\.insert\(activityLogEntries\)\.values\(\{[\s\S]*?\}\);/g) ?? [];
    expect(inserts).toHaveLength(3);
    for (const insert of inserts) {
      expect(insert).toContain('actorType: "person"');
      expect(insert).toContain("actorId: userId");
      expect(insert).not.toMatch(/email|token|name:/i);
    }
    for (const action of ["invite.created.", "invite.revoked", "member.joined."]) {
      expect(core, action).toContain(action);
    }
  });

  it("asks the sign-in, and never a key, in the four routes", () => {
    const routes = [
      ['app.post("/v1/team/invites"', "deps.inviteMember(who.person"],
      ['app.get("/v1/team/invites"', "deps.listInvites(who.person"],
      ['app.delete("/v1/team/invites/:id"', "deps.revokeInvite(who.person"],
      ['app.post("/v1/invites/accept"', "deps.acceptInvite(who.person"],
    ] as const;
    for (const [start, call] of routes) {
      const from = app.indexOf(start);
      expect(from, start).toBeGreaterThan(-1);
      const handler = app.slice(from, app.indexOf("\n  });", from));
      expect(handler, start).toContain("deps.authenticatePerson(c.req.raw)");
      expect(handler, start).not.toMatch(/callerOf|deps\.authenticate\(|API_KEY_SCOPES|scopes/);
      expect(handler, start).toContain(call);
    }
  });

  it("makes the four dependencies take a person, never a key", () => {
    expect(app).toMatch(/inviteMember: \(\s*caller: PersonCaller/);
    expect(app).toMatch(/listInvites: \(\s*caller: PersonCaller/);
    expect(app).toMatch(/revokeInvite: \(\s*caller: PersonCaller/);
    expect(app).toMatch(/acceptInvite: \(\s*caller: PersonCaller/);
  });

  it("has no key scope for invites, and no MCP tool for them", () => {
    const scopes = read(join(root, "packages/core/src/api-keys.ts"));
    expect(scopes).not.toMatch(/"[a-z]*:?(?:invites?)[:"]/i);
    const mcp = sources
      .filter((file) => rel(file).startsWith("packages/mcp/"))
      .map(read)
      .join("\n");
    expect(mcp).not.toMatch(/invite/i);
  });

  it("marks the routes in the contract for a person only, with no scope", () => {
    const routes = read(join(root, "apps/api/src/contract/routes.ts"));
    const rows = [
      ['path: "/v1/team/invites"', '["owner", "admin"]'],
      ['path: "/v1/team/invites/{id}"', '["owner", "admin"]'],
      ['path: "/v1/invites/accept"', '["owner", "admin", "developer", "marketer"]'],
    ] as const;
    for (const [path, roles] of rows) {
      const from = routes.indexOf(path);
      expect(from, path).toBeGreaterThan(-1);
      const row = routes.slice(from, routes.indexOf("\n  },", from));
      expect(row, path).toContain("scopes: []");
      expect(row, path).toContain(`roles: ${roles}`);
    }
  });
});

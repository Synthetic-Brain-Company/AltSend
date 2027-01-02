import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The team routes (D-149) are for a signed-in person only. A key, an agent or an MCP tool must
// never change who is in an account, or what role they have (CLAUDE.md, rule 2). These tests read
// the source as text, like the other tests in this folder. They need no database. The behavior is
// tested in packages/core/src/team-members.db.test.ts and tests/access/team-members.db.test.ts.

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
const core = read(join(root, "packages/core/src/team-members.ts"));
const app = read(join(root, "apps/api/src/app.ts"));

// The text of one exported function, from its signature to the next top-level `}`.
function functionText(text: string, name: string): string {
  const start = text.indexOf(`export async function ${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  return text.slice(start, text.indexOf("\n}\n", start));
}

describe("only a person can change the team", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(sources.length).toBeGreaterThan(100);
    expect(core.length).toBeGreaterThan(1000);
  });

  it("changes or removes a member in one file only, and adds one only at sign-up", () => {
    const changing = sources
      .filter((file) => /\b(?:update|delete)\(members\)/.test(read(file)))
      .map(rel);
    expect(changing).toEqual(["packages/core/src/team-members.ts"]);
    const adding = sources.filter((file) => /\binsert\(members\)/.test(read(file))).map(rel);
    // A person joins an account in two places: at sign-up (their own workspace), and by accepting
    // an invite (D-153). The second is `acceptInviteAs`: it needs the token from the email and the
    // same address. Tests: tests/approval/team-invites.test.ts.
    expect(adding).toEqual(["packages/auth/src/workspace.ts", "packages/core/src/team-invites.ts"]);
  });

  it("names the three team functions in core, the API wiring and nowhere else", () => {
    const users = sources
      .filter((file) =>
        /\b(?:listTeamMembersAs|changeMemberRoleAs|removeMemberAs)\b/.test(read(file)),
      )
      .map(rel)
      .sort();
    expect(users).toEqual([
      "apps/api/src/index.ts",
      "packages/core/src/index.ts",
      "packages/core/src/team-members.ts",
    ]);
  });

  it("refuses anyone but an owner or an admin person, first thing, in each function", () => {
    for (const name of ["listTeamMembersAs", "changeMemberRoleAs", "removeMemberAs"]) {
      const body = functionText(core, name);
      const first = body.slice(body.indexOf("{\n", body.indexOf("): Promise<")) + 2);
      expect(first.trimStart().startsWith('if (caller.kind !== "person"'), name).toBe(true);
      expect(first.slice(0, 200), name).toContain("TEAM_ROLES.includes(caller.role)");
    }
    expect(core).toContain('const TEAM_ROLES: readonly string[] = ["owner", "admin"];');
  });

  it("keeps the last owner in both functions that can take an owner away, in one transaction with a lock", () => {
    expect(core.match(/\.for\("update"\)/g)).toHaveLength(1);
    for (const name of ["changeMemberRoleAs", "removeMemberAs"]) {
      const body = functionText(core, name);
      expect(body, name).toContain("db.transaction(");
      expect(body, name).toContain("lockOwnersAnd(tx, accountId, input.memberId)");
      expect(body, name).toContain("LAST_OWNER");
      expect(body, name).toContain('callerRole !== "owner"');
    }
  });

  it("writes to the activity log by ID only, in the same transaction as the change", () => {
    for (const [name, action] of [
      ["changeMemberRoleAs", "member.role_changed."],
      ["removeMemberAs", "member.removed"],
    ] as const) {
      const body = functionText(core, name);
      const insert = body.slice(body.indexOf("tx.insert(activityLogEntries)"));
      expect(insert, name).toContain(action);
      expect(insert, name).toContain('actorType: "person"');
      expect(insert, name).toContain("actorId: userId");
      expect(insert, name).not.toMatch(/email|name:/i);
    }
  });

  it("asks the sign-in, and never a key, in the three routes", () => {
    const routes = [
      ['app.get("/v1/team/members"', "deps.listTeamMembers(who.person"],
      ['app.post("/v1/team/members/:id/role"', "deps.changeMemberRole(who.person"],
      ['app.delete("/v1/team/members/:id"', "deps.removeMember(who.person"],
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

  it("makes the three dependencies take a person, never a key", () => {
    expect(app).toMatch(/listTeamMembers: \(\s*caller: PersonCaller/);
    expect(app).toMatch(/changeMemberRole: \(\s*caller: PersonCaller/);
    expect(app).toMatch(/removeMember: \(caller: PersonCaller/);
  });

  it("has no key scope for the team", () => {
    const scopes = read(join(root, "packages/core/src/api-keys.ts"));
    expect(scopes).not.toMatch(/"(?:team|members?)[:"]/i);
    expect(scopes).not.toMatch(/"[a-z]+:(?:team|members?)"/i);
  });

  it("marks all three routes in the contract for a person only, with no scope", () => {
    const routes = read(join(root, "apps/api/src/contract/routes.ts"));
    for (const path of [
      "/v1/team/members",
      "/v1/team/members/{id}/role",
      "/v1/team/members/{id}",
    ]) {
      const from = routes.indexOf(`path: "${path}"`);
      expect(from, path).toBeGreaterThan(-1);
      const row = routes.slice(from, routes.indexOf("\n  },", from));
      expect(row, path).toContain("scopes: []");
      expect(row, path).toContain('roles: ["owner", "admin"]');
    }
  });
});

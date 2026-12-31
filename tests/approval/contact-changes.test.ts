import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A big import and a delete of a contact must not happen without a person (D-102, CLAUDE.md,
// rule 2). These tests read the source as text. They need no database. The behavior is tested in
// packages/core/src/contact-changes.db.test.ts.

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

const files = [...sourceFiles(join(root, "apps")), ...sourceFiles(join(root, "packages"))];
const read = (path: string) => readFileSync(path, "utf8");
const rel = (path: string) => path.slice(root.length + 1).replaceAll("\\", "/");
const where = (pattern: RegExp) => files.filter((file) => pattern.test(read(file))).map(rel);
const CHANGES = "packages/core/src/contact-changes.ts";
const source = () => read(join(root, CHANGES));
const part = (name: string) => {
  const text = source();
  return text.slice(text.indexOf(`export async function ${name}`));
};

describe("a big import and a delete of a contact need a person", () => {
  it("finds the source files, so the checks below are not empty", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain(CHANGES);
  });

  it("deletes a contact in one place only, and only after it used an approval", () => {
    expect(where(/\.delete\(contacts\)/)).toEqual([CHANGES]);
    const text = part("deleteContactAs");
    expect(text.indexOf("useApproval(")).toBeGreaterThan(0);
    expect(text.indexOf("useApproval(")).toBeLessThan(text.indexOf(".delete(contacts)"));
  });

  it("opens each kind of request in one place", () => {
    expect(where(/kind:\s*"contact_import"/)).toEqual([CHANGES]);
    // A list (D-103), a sender (D-113), and a template and a segment (D-129) are deleted with the
    // same kind of request. Each file opens it for its own data.
    expect(where(/kind:\s*"delete_data"/).sort()).toEqual([
      CHANGES,
      "packages/core/src/delete-template-segment.ts",
      "packages/core/src/lists.ts",
      "packages/core/src/sender-control.ts",
    ]);
  });

  it("asks only after the checks, and a key in the mode blocked cannot ask", () => {
    for (const name of ["importContactsAs", "deleteContactAs"]) {
      const text = part(name);
      expect(text.indexOf("mayAskApproval(caller)")).toBeGreaterThan(0);
      expect(text.indexOf("mayAskApproval(caller)")).toBeLessThan(text.indexOf("openApproval("));
      expect(text.indexOf("checkWriteLimit(")).toBeLessThan(text.indexOf("openApproval("));
    }
  });

  it("makes a big import wait for an approval that is for this very list", () => {
    const text = source();
    expect(text).toMatch(/IMPORT_APPROVAL_THRESHOLD\s*=\s*1_000;/);
    const body = part("importContactsAs");
    expect(body).toContain("emails.length > IMPORT_APPROVAL_THRESHOLD");
    expect(body).toMatch(/fingerprint\(emails, subscribe, note, listId\)/);
    const run = body.slice(body.indexOf("if (!needsApproval)"));
    expect(run.indexOf("useApproval(")).toBeGreaterThan(0);
    expect(run.indexOf("useApproval(")).toBeLessThan(run.indexOf("run(tx, used.approvalId)"));
    // The list is sorted before it is hashed, so the order of the rows does not matter.
    expect(text).toMatch(/\[\.\.\.emails\]\.sort\(\)/);
  });

  it("does not hold an address in a request, a summary or the log", () => {
    const body = part("importContactsAs");
    const summary = body.slice(
      body.indexOf("summary:"),
      body.indexOf("});", body.indexOf("summary:")),
    );
    // The count (`emails.length`) is allowed. A list of addresses, or one address, is not.
    expect(summary).not.toMatch(/emails\.(join|map|slice|at)|\.email\b|\bemail\b(?!s\.length)/);
    expect(part("deleteContactAs")).not.toMatch(/summary:[^\n]*email/);
  });

  it("keeps the record: a contact with an email or an opt-in is not deleted, and no suppression is touched", () => {
    const text = part("deleteContactAs");
    expect(text).toContain("historyOf(");
    expect(source()).toMatch(/from\(messages\)/);
    expect(source()).toMatch(/from\(consents\)/);
    expect(source()).not.toMatch(/\.delete\(suppressions\)/);
  });

  it("skips a suppressed address when it subscribes", () => {
    const body = part("importContactsAs");
    expect(body).toContain("from(suppressions)");
    expect(body.indexOf("from(suppressions)")).toBeLessThan(body.indexOf(".insert(contacts)"));
  });

  it("has only these routes for contact changes, and no route that approves", () => {
    const app = read(join(root, "apps/api/src/app.ts"));
    const routes = [...app.matchAll(/app\.(get|post|put|patch|delete|all)\(\s*"([^"]+)"/g)].map(
      (match) => `${match[1]?.toUpperCase()} ${match[2]}`,
    );
    expect(
      routes.filter((route) => /^(POST|PUT|PATCH|DELETE) \/v1\/contacts/.test(route)).sort(),
    ).toEqual([
      "DELETE /v1/contacts/:id",
      // D-124: a key changes the name or the custom fields of a contact. It changes no address, no
      // status and no consent, and it approves nothing.
      "PATCH /v1/contacts/:id",
      "POST /v1/contacts",
      // D-133: a key asks to merge one contact into another. It asks, and a person approves
      // (`merge_data`). The route approves nothing.
      "POST /v1/contacts/:id/merge",
      "POST /v1/contacts/:id/unsubscribe",
      "POST /v1/contacts/import",
      "POST /v1/contacts/unsubscribe",
    ]);
    // The one route on approvals is the withdraw of a key's own request (D-114). It ends a request
    // and cannot approve one. tests/approval/approval-gate.test.ts holds the full list.
    expect(
      routes.filter(
        (route) =>
          /approv/.test(route) &&
          /^(POST|PUT|PATCH|DELETE) /.test(route) &&
          route !== "POST /v1/approvals/:id/withdraw" &&
          // D-140 (approved by Mridu): the two routes for a signed-in person. A key cannot call them.
          route !== "POST /v1/approvals/:id/approve" &&
          route !== "POST /v1/approvals/:id/reject",
      ),
    ).toEqual([]);
  });

  it("calls the two functions from the API door only", () => {
    expect(where(/importContactsAs\(|deleteContactAs\(/).sort()).toEqual(
      [CHANGES.replace("contact-changes", "contact-changes"), "apps/api/src/index.ts"].sort(),
    );
    expect(
      where(/contact-changes|importContacts|deleteContact/).filter((file) =>
        /^apps\/(pipeline|edge)\//.test(file),
      ),
    ).toEqual([]);
  });

  it("has the scope to delete, and no scope that approves", () => {
    const keys = read(join(root, "packages/core/src/api-keys.ts"));
    const list = keys.slice(keys.indexOf("API_KEY_SCOPES = ["), keys.indexOf("] as const"));
    expect(list).toContain('"contacts:delete"');
    expect(list).not.toMatch(/approv\w*:(write|decide|approve|reject)/);
  });
});

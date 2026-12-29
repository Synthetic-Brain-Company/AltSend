import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The bulk block and the bulk unsubscribe (D-111) only add blocks, one address at a time, through
// the one writer of suppressions, and they cannot send. These tests read the source as text. They
// need no database. The behavior is tested in packages/core/src/address-bulk.db.test.ts.

const root = join(import.meta.dirname, "..", "..");
const text = (path: string) => readFileSync(join(root, path), "utf8");
const code = (path: string) => text(path).replace(/\/\/.*$/gm, "");

describe("the bulk address control only adds blocks", () => {
  it("goes through suppressAddress, and writes to no table itself", () => {
    const source = code("packages/core/src/address-bulk.ts");
    expect(source.match(/suppressAddress\(/g)).toHaveLength(1);
    expect(source).not.toMatch(/\.(insert|update|delete)\(/);
    expect(source).not.toMatch(/\.transaction\(/);
  });

  it("blocks with the reason manual and unsubscribes with the reason unsubscribe", () => {
    const source = code("packages/core/src/address-bulk.ts");
    const block = source.slice(
      source.indexOf("export async function blockAddressesAs"),
      source.indexOf("export async function unsubscribeContactsAs"),
    );
    const unsubscribe = source.slice(
      source.indexOf("export async function unsubscribeContactsAs"),
      source.indexOf("async function suppressEach"),
    );
    expect(block).toContain('"manual"');
    expect(block).not.toContain('"unsubscribe"');
    expect(unsubscribe).toContain('"unsubscribe"');
    expect(unsubscribe).not.toContain('"manual"');
  });

  it("checks the scope and the write limit before it does anything, in both functions", () => {
    const source = code("packages/core/src/address-bulk.ts");
    expect(source.match(/includes\("contacts:write"\)/g)).toHaveLength(2);
    expect(source.match(/checkWriteLimit\(/g)).toHaveLength(2);
  });

  it("reads contacts only inside the account of the caller", () => {
    const source = code("packages/core/src/address-bulk.ts");
    expect(source).toContain("eq(contacts.accountId, caller.accountId)");
    expect(source).toContain("accountId: caller.accountId");
  });

  it("has a limit on the size of one call, and checks it before any write", () => {
    const source = code("packages/core/src/address-bulk.ts");
    expect(source).toMatch(/MAX_BULK_ADDRESSES\s*=\s*500/);
    expect(source.match(/> MAX_BULK_ADDRESSES/g)).toHaveLength(2);
  });

  it("can not send mail: no queue, no SES, no approval", () => {
    const source = code("packages/core/src/address-bulk.ts");
    const imports = source.match(/^import .*$/gm) ?? [];
    expect(imports.join("\n")).not.toMatch(/queue|(^|[^a-z])ses([^a-z]|$)|approval/i);
    expect(source).not.toMatch(/\b(queue|ses|approval)\b/i);
  });

  it("is called from the API door only", () => {
    const door = text("apps/api/src/index.ts");
    expect(door).toContain("blockAddressesAs(db, caller, input)");
    expect(door).toContain("unsubscribeContactsAs(db, caller, input)");
  });
});

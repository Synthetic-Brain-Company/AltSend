import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createDb } from "./client.js";
import { accounts } from "./schema.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("accounts table", () => {
  const { db, close } = createDb(connectionString);
  const createdIds: string[] = [];

  afterAll(async () => {
    // Remove only the rows this test made.
    for (const id of createdIds) await db.delete(accounts).where(eq(accounts.id, id));
    await close();
  });

  it("creates an acc_ ID and a timestamp on insert", async () => {
    const [row] = await db.insert(accounts).values({ name: "Example account" }).returning();
    if (row) createdIds.push(row.id);
    expect(row?.id).toMatch(/^acc_[0-9A-Za-z]{24}$/);
    expect(row?.createdAt).toBeInstanceOf(Date);
  });

  it("refuses an account with no name", async () => {
    // @ts-expect-error name is required
    await expect(db.insert(accounts).values({})).rejects.toThrow();
  });
});

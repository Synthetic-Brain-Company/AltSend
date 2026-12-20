// Seeds made-up data for local development. Safe to run twice.
// It refuses any database that is not on this machine.
import { inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { accounts } from "./schema.ts";

// Made-up names only. Never real customers.
const SEED_ACCOUNTS = ["Example Shop", "Example Newsletter"];

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is not set. Copy .dev.vars.example to .dev.vars.");
}
const host = new URL(connectionString).hostname;
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
  throw new Error(`Refusing to seed "${host}". Seeding runs only on a local database.`);
}

const client = postgres(connectionString);
try {
  const db = drizzle(client);
  const existing = await db
    .select({ name: accounts.name })
    .from(accounts)
    .where(inArray(accounts.name, SEED_ACCOUNTS));
  const have = new Set(existing.map((row) => row.name));
  const missing = SEED_ACCOUNTS.filter((name) => !have.has(name));
  if (missing.length > 0) {
    await db.insert(accounts).values(missing.map((name) => ({ name })));
  }
  console.log(`Seed done. Added ${missing.length}, already there ${have.size}.`);
} finally {
  await client.end();
}

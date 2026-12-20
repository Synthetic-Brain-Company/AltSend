import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.js";

// The caller passes the connection string (Hyperdrive in a Worker, DATABASE_URL locally).
// Query caching must stay off in Hyperdrive. See CLAUDE.md > Gotchas.
export function createDb(connectionString: string) {
  const client = postgres(connectionString);
  return { db: drizzle(client, { schema }), close: () => client.end() };
}

export type Db = ReturnType<typeof createDb>["db"];

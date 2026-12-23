import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the Worker tests in the real Cloudflare runtime (`pnpm test:workers`). Only
// `*.workers.test.ts` files run here. The plain tests run from the repo root.
// The full-chain tests use a real Postgres, as the database tests do. The connection string comes
// from DATABASE_URL, and the test reaches it through a Hyperdrive binding made here. Without it,
// the test that needs the database fails and says so.
const databaseUrl = (globalThis as { process?: { env: Record<string, string | undefined> } })
  .process?.env.DATABASE_URL;

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        // A test bucket for bodies. It lives in memory and is not in `wrangler.jsonc`.
        r2Buckets: ["TEST_BODIES"],
        ...(databaseUrl === undefined ? {} : { hyperdrives: { HYPERDRIVE: databaseUrl } }),
      },
    }),
  ],
  test: {
    include: ["src/**/*.workers.test.ts"],
  },
});

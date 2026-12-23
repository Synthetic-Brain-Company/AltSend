import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the Worker tests in the real Cloudflare runtime (`pnpm test:workers`).
// Only `*.workers.test.ts` files run here. The plain tests run from the repo root.
// The three limiter settings below are test values. Each test file may set its own.
// The queue Worker tests use a real Postgres, as the database tests do. The connection string comes
// from DATABASE_URL, and the test reaches it through a Hyperdrive binding made here. Without it, the
// test that needs the database fails and says so.
const databaseUrl = (globalThis as { process?: { env: Record<string, string | undefined> } })
  .process?.env.DATABASE_URL;

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        // A test bucket for the body store. It lives in memory and is not in `wrangler.jsonc`.
        r2Buckets: ["TEST_BODIES"],
        ...(databaseUrl === undefined ? {} : { hyperdrives: { HYPERDRIVE: databaseUrl } }),
        bindings: {
          SES_RATE_PER_SECOND: "0.001",
          SES_BURST: "3",
          MARKETING_DAILY_CAP: "2",
        },
      },
    }),
  ],
  test: {
    include: ["src/**/*.workers.test.ts"],
  },
});

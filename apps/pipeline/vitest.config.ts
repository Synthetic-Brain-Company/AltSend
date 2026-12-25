import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the Worker tests in the real Cloudflare runtime (`pnpm test:workers`).
// Only `*.workers.test.ts` files run here. The plain tests run from the repo root.
// The three limiter settings below are test values. Each test file may set its own.
// The queue Worker tests use a real Postgres, as the database tests do. The connection string comes
// from DATABASE_URL, and the test reaches it through a Hyperdrive binding made here. That binding
// replaces the one in `wrangler.jsonc`, which only has the local address from `compose.yaml` so the
// runtime can start (D-041). Without DATABASE_URL the test that needs the database fails at the
// connection, and the warning below says why.
const runtime = globalThis as {
  process?: { env: Record<string, string | undefined> };
  console?: { warn: (message: string) => void };
};
const databaseUrl = runtime.process?.env.DATABASE_URL;
if (databaseUrl === undefined) {
  runtime.console?.warn(
    "DATABASE_URL is not set. The tests with a real database will fail. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
  );
}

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
    // The files share one Postgres, and the timer jobs (the sweep and the auto-pause check) look at
    // every account in it. Two files at the same time would sweep and judge each other's test data
    // (D-049). One file at a time keeps each file's data its own.
    fileParallelism: false,
  },
});

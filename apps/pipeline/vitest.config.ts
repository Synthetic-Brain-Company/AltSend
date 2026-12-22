import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the Worker tests in the real Cloudflare runtime (`pnpm test:workers`).
// Only `*.workers.test.ts` files run here. The plain tests run from the repo root.
// The three limiter settings below are test values. Each test file may set its own.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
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

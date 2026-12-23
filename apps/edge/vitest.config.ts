import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the Worker tests in the real Cloudflare runtime (`pnpm test:workers`).
// Only `*.workers.test.ts` files run here. The plain tests run from the repo root.
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })],
  test: {
    include: ["src/**/*.workers.test.ts"],
  },
});

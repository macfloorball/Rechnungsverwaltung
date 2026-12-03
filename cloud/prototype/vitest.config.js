import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [cloudflareTest({
    wrangler: { configPath: "./wrangler.jsonc" },
    miniflare: {
      bindings: {
        BETTER_AUTH_SECRET: "synthetic-test-secret-for-local-prototype-only-87",
        TEST_MIGRATIONS: await readD1Migrations("./migrations"),
      },
    },
  })],
  test: { testTimeout: 30000 },
});

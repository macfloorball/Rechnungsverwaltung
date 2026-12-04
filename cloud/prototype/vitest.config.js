import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [cloudflareTest({
    wrangler: { configPath: "./wrangler.jsonc" },
    miniflare: {
      bindings: {
        BETTER_AUTH_SECRET: "synthetic-test-secret-for-local-prototype-only-87",
        REGISTRATION_HMAC_SECRET: "synthetic-registration-hmac-secret-local-only-90",
        LOCAL_ADMIN_SECRET: "synthetic-local-operator-secret-local-only-90",
        TEST_MIGRATIONS: await readD1Migrations("./migrations"),
      },
    },
  })],
  // Keep local runtime resource use predictable. Tests still send concurrent
  // requests for CAS and invitation races; cold parallel runs also pass.
  test: { testTimeout: 30000, hookTimeout: 30000, maxWorkers: 1 },
});

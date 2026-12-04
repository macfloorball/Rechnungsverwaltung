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
  // Match the independently passing bounded run. Unrestricted test starts
  // have stalled locally and in CI; the cause remains open. Domain CAS tests
  // still issue simultaneous requests.
  test: { testTimeout: 30000, hookTimeout: 30000, maxWorkers: 1 },
});

import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Test-only token key pair, made fresh for each run. Real keys never live in the repo.
const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
const testKey = JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey));

export default defineConfig(async () => {
  // Read in Node, then applied inside the Workers runtime by test/apply-migrations.ts.
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        // Test-only keys. The real ones are set as in docs/cloudflare-setup.md.
        miniflare: {
          bindings: {
            TOKEN_PRIVATE_KEY: testKey,
            MCP_SECRET: "test-secret-".repeat(4),
            WORKOS_CLIENT_ID: "client_test",
            AUTHKIT_DOMAIN: "test.authkit.app",
            WORKOS_API_KEY: "sk_test_fake",
            // Clears the value from .dev.vars.
            DEV_ORIGIN: "",
            TEST_MIGRATIONS: migrations,
          },
        },
      }),
    ],
    test: { setupFiles: ["./test/apply-migrations.ts"] },
  };
});

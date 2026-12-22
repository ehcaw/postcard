import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Test-only token key pair, made fresh for each run. Real keys never live in the repo.
const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
const testKey = JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey));

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // Test-only keys. The real ones are set as in docs/cloudflare-setup.md.
      miniflare: { bindings: { PROTO_TOKEN_KEY: "test-key", TOKEN_PRIVATE_KEY: testKey } },
    }),
  ],
});

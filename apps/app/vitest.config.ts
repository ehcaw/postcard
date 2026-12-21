import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // Test-only key. The real one is a Worker secret.
      miniflare: { bindings: { PROTO_TOKEN_KEY: "test-key" } },
    }),
  ],
});

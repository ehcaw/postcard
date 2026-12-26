// Secrets aren't in wrangler.jsonc, so `wrangler types` doesn't see them.
// TOKEN_PRIVATE_KEY is the Ed25519 private JWK that signs view tokens (packages/shared/src/token.ts).
// Only the app Worker has it; the content Worker gets the public key as a var.
// MCP_SECRET is the old bearer secret for /mcp, which stands for the owner until ticket 24 (src/mcp-login.ts).
// WORKOS_API_KEY can do anything in our WorkOS environment (docs/workos-setup.md).
// DEV_ORIGIN is only set in .dev.vars (src/origin.ts).
interface Env {
  TOKEN_PRIVATE_KEY: string;
  MCP_SECRET?: string;
  WORKOS_API_KEY: string;
  DEV_ORIGIN?: string;
}
declare namespace Cloudflare {
  interface Env {
    TOKEN_PRIVATE_KEY: string;
    MCP_SECRET?: string;
    WORKOS_API_KEY: string;
    DEV_ORIGIN?: string;
  }
}

// Theme files, bundled as modules by the rules in wrangler.jsonc.
declare module "*.css" {
  const text: string;
  export default text;
}
declare module "*.txt" {
  const text: string;
  export default text;
}
declare module "*.woff2" {
  const bytes: ArrayBuffer;
  export default bytes;
}

// Secrets aren't in wrangler.jsonc, so `wrangler types` doesn't see them.
// TOKEN_PRIVATE_KEY is the Ed25519 private JWK that signs view tokens (packages/shared/src/token.ts).
// Only the app Worker has it; the content Worker gets the public key as a var.
// MCP_SECRET is the bearer secret for /mcp (src/mcp.ts).
interface Env {
  TOKEN_PRIVATE_KEY: string;
  MCP_SECRET: string;
}
declare namespace Cloudflare {
  interface Env {
    TOKEN_PRIVATE_KEY: string;
    MCP_SECRET: string;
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

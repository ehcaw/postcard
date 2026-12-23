// Secrets aren't in wrangler.jsonc, so `wrangler types` doesn't see them.
// PROTO_TOKEN_KEY is the ticket 3 stand-in signing key (see packages/shared/src/proto-token.ts).
// TOKEN_PRIVATE_KEY is the Ed25519 private JWK that signs view tokens (packages/shared/src/token.ts).
// Only the app Worker has it; the content Worker gets the public key as a var.
// MCP_SECRET is the bearer secret for /mcp (src/mcp.ts).
interface Env {
  PROTO_TOKEN_KEY: string;
  TOKEN_PRIVATE_KEY: string;
  MCP_SECRET: string;
}
declare namespace Cloudflare {
  interface Env {
    PROTO_TOKEN_KEY: string;
    TOKEN_PRIVATE_KEY: string;
    MCP_SECRET: string;
  }
}

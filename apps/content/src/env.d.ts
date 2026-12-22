// Secrets aren't in wrangler.jsonc, so `wrangler types` doesn't see them.
// PROTO_TOKEN_KEY is the ticket 3 stand-in signing key (see packages/shared/src/proto-token.ts).
interface Env {
  PROTO_TOKEN_KEY: string;
}
declare namespace Cloudflare {
  interface Env {
    PROTO_TOKEN_KEY: string;
  }
}

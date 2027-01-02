// Secrets aren't in wrangler.jsonc, so `wrangler types` doesn't see them.
// TOKEN_PRIVATE_KEY is the Ed25519 private JWK that signs view tokens (packages/shared/src/token.ts).
// Only the app Worker has it; the content Worker gets the public key as a var.
// WORKOS_API_KEY can do anything in our WorkOS environment (docs/workos-setup.md).
// DEV_ORIGIN is only set in .dev.vars (src/origin.ts).
interface Env {
  TOKEN_PRIVATE_KEY: string;
  WORKOS_API_KEY: string;
  DEV_ORIGIN?: string;
}
declare namespace Cloudflare {
  interface Env {
    TOKEN_PRIVATE_KEY: string;
    WORKOS_API_KEY: string;
    DEV_ORIGIN?: string;
  }
}

// Theme, brand, front page, and skill files, bundled as modules by the rules in wrangler.jsonc.
declare module "*.css" {
  const text: string;
  export default text;
}
// These run in the browser, so here they are only text.
declare module "*/theme.js" {
  const text: string;
  export default text;
}
declare module "*/toggle.js" {
  const text: string;
  export default text;
}
declare module "*/share.js" {
  const text: string;
  export default text;
}
declare module "*/copy.js" {
  const text: string;
  export default text;
}
declare module "*.html" {
  const text: string;
  export default text;
}
declare module "*/slides.js" {
  const text: string;
  export default text;
}
declare module "*/sheet.js" {
  const text: string;
  export default text;
}
declare module "*/animation.js" {
  const text: string;
  export default text;
}
declare module "./editor/editor.js" {
  const text: string;
  export default text;
}
declare module "*.svg" {
  const text: string;
  export default text;
}
declare module "*.png" {
  const bytes: ArrayBuffer;
  export default bytes;
}
declare module "*.txt" {
  const text: string;
  export default text;
}
declare module "*.md" {
  const text: string;
  export default text;
}
declare module "*.otf" {
  const bytes: ArrayBuffer;
  export default bytes;
}
declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}
declare module "*.woff2" {
  const bytes: ArrayBuffer;
  export default bytes;
}

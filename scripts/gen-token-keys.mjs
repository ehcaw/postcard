#!/usr/bin/env node
// Prints a fresh Ed25519 key pair for signed view tokens (ticket 5), as JWK JSON.
//
//   node scripts/gen-token-keys.mjs
//
// Then (see docs/cloudflare-setup.md, "Token keys"):
// 1. Private key: a secret on the app Worker ONLY. Paste the PRIVATE line when asked:
//      pnpm --filter @postcard/app exec wrangler secret put TOKEN_PRIVATE_KEY
//    Never commit it, and never give it to the content Worker.
// 2. Public key: not secret. Put the PUBLIC line in apps/content/wrangler.jsonc as
//      "vars": { "TOKEN_PUBLIC_KEY": "<public JWK JSON>" }
//    then run `pnpm types` and deploy the content Worker.
//
// Rotating: generate a new pair, put the new private key, update the public var,
// and deploy both. Tokens signed with the old key stop working (they last an hour at most).

const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const exportJwk = async (key) => {
  const { kty, crv, x, d } = await crypto.subtle.exportKey("jwk", key);
  return JSON.stringify(d ? { kty, crv, x, d } : { kty, crv, x });
};

console.log(`PRIVATE (app Worker secret TOKEN_PRIVATE_KEY):\n${await exportJwk(privateKey)}\n`);
console.log(`PUBLIC (content Worker var TOKEN_PUBLIC_KEY):\n${await exportJwk(publicKey)}`);

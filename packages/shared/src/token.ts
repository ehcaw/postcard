/**
 * Signed view tokens (DESIGN.md, "Viewing an artifact").
 *
 * The app Worker signs with an Ed25519 private key. The content Worker holds
 * only the public key, so it can check tokens but never issue them.
 *
 * Format: base64url(JSON payload) "." base64url(Ed25519 signature)
 */

import { CONTENT_ID_PATTERN } from "./security";

export type TokenPayload = {
  /** content_id: the artifact's subdomain label. */
  c: string;
  /** version_id */
  v: string;
  /** Expiry, in whole seconds since the epoch. */
  exp: number;
};

export type TokenFailure = "malformed" | "bad_signature" | "expired" | "wrong_content";

export type TokenResult = { ok: true; payload: TokenPayload } | { ok: false; reason: TokenFailure };

/** Tokens last one hour by default. */
export const TOKEN_TTL_SECONDS = 3600;

/** Real tokens are about 200 characters. Anything far longer is refused before any work. */
export const MAX_TOKEN_LENGTH = 512;

/** version_id: URL-safe, short. Ticket 4 picks the real format. */
const VERSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const ALGORITHM = "Ed25519";
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });

const nowSeconds = () => Math.floor(Date.now() / 1000);

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) return null;
  const padded = text.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (text.length % 4)) % 4);
  try {
    return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

function isPayload(value: unknown): value is TokenPayload {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const keys = Object.keys(value).sort();
  if (keys.length !== 3 || keys[0] !== "c" || keys[1] !== "exp" || keys[2] !== "v") return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.c === "string" && CONTENT_ID_PATTERN.test(p.c) &&
    typeof p.v === "string" && VERSION_ID_PATTERN.test(p.v) &&
    typeof p.exp === "number" && Number.isSafeInteger(p.exp) && p.exp > 0
  );
}

// Imported keys are cached per isolate, keyed by the JWK text.
const keyCache = new Map<string, Promise<CryptoKey>>();

function importJwk(jwkText: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  const cacheKey = `${usage}:${jwkText}`;
  let key = keyCache.get(cacheKey);
  if (!key) {
    key = (async () => {
      const jwk = JSON.parse(jwkText) as JsonWebKey;
      if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519") throw new Error("token key must be an Ed25519 JWK");
      // A private JWK also carries the public part. Refuse it on the verifying side,
      // so the content Worker can't be configured with a key that could sign.
      if (usage === "verify" && jwk.d !== undefined) throw new Error("token public key must not contain a private part");
      if (usage === "sign" && jwk.d === undefined) throw new Error("token private key has no private part");
      return crypto.subtle.importKey("jwk", jwk, { name: ALGORITHM }, false, [usage]);
    })();
    key.catch(() => keyCache.delete(cacheKey));
    keyCache.set(cacheKey, key);
  }
  return key;
}

/** Imports the app Worker's private key (TOKEN_PRIVATE_KEY). Throws on a bad key. */
export function importTokenPrivateKey(jwkText: string): Promise<CryptoKey> {
  return importJwk(jwkText, "sign");
}

/** Imports the content Worker's public key (TOKEN_PUBLIC_KEY). Throws on a bad key. */
export function importTokenPublicKey(jwkText: string): Promise<CryptoKey> {
  return importJwk(jwkText, "verify");
}

/** Signs a token for one version of one artifact. Throws on invalid input (callers are trusted). */
export async function signToken(
  privateKey: CryptoKey,
  contentId: string,
  versionId: string,
  options: { now?: number; ttl?: number } = {},
): Promise<string> {
  const payload = { c: contentId, v: versionId, exp: (options.now ?? nowSeconds()) + (options.ttl ?? TOKEN_TTL_SECONDS) };
  if (!isPayload(payload)) throw new Error("invalid token payload");
  const body = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const sig = new Uint8Array(await crypto.subtle.sign(ALGORITHM, privateKey, encoder.encode(body)));
  return `${body}.${toBase64Url(sig)}`;
}

/**
 * Checks a token from the URL. `expectedContentId` comes from the hostname.
 * Never throws on attacker input: every failure is a result.
 */
export async function verifyToken(
  publicKey: CryptoKey,
  token: string,
  expectedContentId: string,
  now = nowSeconds(),
): Promise<TokenResult> {
  const fail = (reason: TokenFailure): TokenResult => ({ ok: false, reason });
  if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH) return fail("malformed");

  const parts = token.split(".");
  if (parts.length !== 2) return fail("malformed");
  const [body, sigText] = parts as [string, string];
  const sig = fromBase64Url(sigText);
  const raw = fromBase64Url(body);
  if (!sig || !raw || sig.length !== 64) return fail("malformed");

  let valid: boolean;
  try {
    valid = await crypto.subtle.verify(ALGORITHM, publicKey, sig, encoder.encode(body));
  } catch {
    return fail("bad_signature");
  }
  if (!valid) return fail("bad_signature");

  // Signed by us, but still checked strictly.
  let payload: unknown;
  try {
    payload = JSON.parse(decoder.decode(raw));
  } catch {
    return fail("malformed");
  }
  if (!isPayload(payload)) return fail("malformed");
  if (payload.c !== expectedContentId) return fail("wrong_content");
  if (payload.exp <= now) return fail("expired");
  return { ok: true, payload };
}

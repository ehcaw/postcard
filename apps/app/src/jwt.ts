/** Checks RS256 JWTs against the keys that their issuer publishes. */
import { fromBase64Url } from "@postcard/shared";

/** Real tokens are about 1 KB. */
const MAX_JWT_LENGTH = 8192;
const KEYS_TTL_MS = 60 * 60 * 1000;
/** An unknown key ID triggers a refetch, at most this often, so junk tokens can't cause a flood. */
const MIN_REFETCH_MS = 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;
/** Allowed clock difference for "not before". */
const CLOCK_SKEW_SECONDS = 60;

const ALGORITHM = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

type KeySet = { keys: Map<string, CryptoKey>; fetchedAt: number };
export type Claims = Record<string, unknown>;

/** By URL. The URLs come from our own config, so this stays small. */
const cache = new Map<string, KeySet>();

/** For tests: forgets the cached keys. */
export const clearKeys = () => cache.clear();

async function fetchKeys(url: string): Promise<Map<string, CryptoKey>> {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`keys from ${url}: HTTP ${res.status}`);
  const body = await res.json<{ keys: (JsonWebKey & { kid: string })[] }>();
  const keys = new Map<string, CryptoKey>();
  for (const { kid, kty, n, e } of body.keys) {
    if (kty !== "RSA") continue;
    keys.set(kid, await crypto.subtle.importKey("jwk", { kty, n, e }, ALGORITHM, false, ["verify"]));
  }
  return keys;
}

async function findKey(url: string, kid: string): Promise<CryptoKey | undefined> {
  const cached = cache.get(url);
  const age = cached ? Date.now() - cached.fetchedAt : Infinity;
  const known = age < KEYS_TTL_MS ? cached?.keys.get(kid) : undefined;
  if (known || age < MIN_REFETCH_MS) return known;
  const keys = await fetchKeys(url);
  cache.set(url, { keys, fetchedAt: Date.now() });
  return keys.get(kid);
}

/** One JSON part of a JWT, or null if it isn't a JSON object. */
function decodeJson(part: string): Record<string, unknown> | null {
  const bytes = fromBase64Url(part);
  if (!bytes) return null;
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * The token's claims, after checking its signature, issuer, audience, and expiry.
 * Null for a bad token. Throws if the keys can't be loaded.
 */
export async function verifyJwt(
  jwt: string,
  expected: { issuer: string; audience: string; keysUrl: string },
): Promise<Claims | null> {
  if (jwt.length > MAX_JWT_LENGTH) return null;
  const [head, body, sig, ...rest] = jwt.split(".");
  if (!head || !body || !sig || rest.length > 0) return null;

  const header = decodeJson(head);
  const claims = decodeJson(body);
  const signature = fromBase64Url(sig);
  if (!header || !claims || !signature || header.alg !== "RS256" || typeof header.kid !== "string") return null;

  const key = await findKey(expected.keysUrl, header.kid);
  if (!key) return null;
  const signed = new TextEncoder().encode(`${head}.${body}`);
  if (!(await crypto.subtle.verify(ALGORITHM, key, signature, signed))) return null;

  const now = Math.floor(Date.now() / 1000);
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const valid =
    claims.iss === expected.issuer &&
    audiences.includes(expected.audience) &&
    typeof claims.exp === "number" && claims.exp > now &&
    (claims.nbf === undefined || (typeof claims.nbf === "number" && claims.nbf <= now + CLOCK_SKEW_SECONDS));
  return valid ? claims : null;
}

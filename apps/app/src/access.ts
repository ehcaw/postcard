/**
 * Checks the Cloudflare Access login inside the Worker (DESIGN.md, "Identity and access").
 *
 * Access already guards /a/* at the edge. This is a second layer, so a missing
 * or wrong Access rule doesn't expose artifacts. It fails closed.
 *
 * Access sends an RS256 JWT, signed with keys published by the team domain.
 */

const HEADER = "cf-access-jwt-assertion";
/** Real Access tokens are about 1 KB. */
const MAX_JWT_LENGTH = 8192;
const KEYS_TTL_MS = 60 * 60 * 1000;
/** An unknown key ID triggers a refetch, at most this often, so junk tokens can't cause a flood. */
const MIN_REFETCH_MS = 60 * 1000;
/** Allowed clock difference for "not before". */
const CLOCK_SKEW_SECONDS = 60;

const ALGORITHM = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

type AccessConfig = { ACCESS_TEAM_DOMAIN: string; ACCESS_AUD: string };
type KeySet = { keys: Map<string, CryptoKey>; fetchedAt: number };

let cached: (KeySet & { teamDomain: string }) | undefined;

/** For tests: forgets the cached keys. */
export function clearAccessKeys(): void {
  cached = undefined;
}

async function fetchKeys(teamDomain: string): Promise<Map<string, CryptoKey>> {
  const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access keys: HTTP ${res.status}`);
  const body = await res.json<{ keys: (JsonWebKey & { kid: string })[] }>();
  const keys = new Map<string, CryptoKey>();
  for (const { kid, kty, n, e } of body.keys) {
    if (kty !== "RSA") continue;
    keys.set(kid, await crypto.subtle.importKey("jwk", { kty, n, e }, ALGORITHM, false, ["verify"]));
  }
  return keys;
}

async function findKey(teamDomain: string, kid: string): Promise<CryptoKey | undefined> {
  const age = cached?.teamDomain === teamDomain ? Date.now() - cached.fetchedAt : Infinity;
  const known = age < KEYS_TTL_MS ? cached?.keys.get(kid) : undefined;
  if (known) return known;
  if (age >= MIN_REFETCH_MS) {
    cached = { teamDomain, keys: await fetchKeys(teamDomain), fetchedAt: Date.now() };
  }
  return cached?.keys.get(kid);
}

function decode(part: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(part.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
}

function decodeJson(part: string): Record<string, unknown> | null {
  const value: unknown = JSON.parse(new TextDecoder().decode(decode(part)));
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

/**
 * True if the request carries a valid Access login for this application.
 * Bad tokens return false. Throws if the config is missing or the keys can't be loaded.
 */
export async function hasAccessLogin(request: Request, config: AccessConfig): Promise<boolean> {
  const { ACCESS_TEAM_DOMAIN: teamDomain, ACCESS_AUD: aud } = config;
  if (!teamDomain || !aud) throw new Error("ACCESS_TEAM_DOMAIN and ACCESS_AUD must be set");

  const jwt = request.headers.get(HEADER);
  if (!jwt || jwt.length > MAX_JWT_LENGTH) return false;
  const [head, body, sig, ...rest] = jwt.split(".");
  if (!head || !body || !sig || rest.length > 0) return false;

  let header, claims, signature;
  try {
    header = decodeJson(head);
    claims = decodeJson(body);
    signature = decode(sig);
  } catch {
    return false;
  }
  if (!header || !claims || header.alg !== "RS256" || typeof header.kid !== "string") return false;

  const key = await findKey(teamDomain, header.kid);
  if (!key) return false;
  const signed = new TextEncoder().encode(`${head}.${body}`);
  if (!(await crypto.subtle.verify(ALGORITHM, key, signature, signed))) return false;

  const now = Math.floor(Date.now() / 1000);
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  return (
    claims.iss === `https://${teamDomain}` &&
    audiences.includes(aud) &&
    typeof claims.exp === "number" && claims.exp > now &&
    (claims.nbf === undefined || (typeof claims.nbf === "number" && claims.nbf <= now + CLOCK_SKEW_SECONDS))
  );
}

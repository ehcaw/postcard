/** Test logins: a stand-in for Cloudflare Access with its own signing key. */
import { env } from "cloudflare:workers";
import { vi } from "vitest";
import { clearAccessKeys } from "../src/access";

const ALGORITHM = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
const newPair = () =>
  crypto.subtle.generateKey(
    { ...ALGORITHM, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ["sign", "verify"],
  ) as Promise<CryptoKeyPair>;

const pair = await newPair();
export const otherPair = await newPair();
const jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;

/** Serves the test public key as the team's keys, and starts with an empty key cache. */
export function mockAccessKeys() {
  clearAccessKeys();
  vi.restoreAllMocks();
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== `https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`) throw new Error(`unexpected fetch: ${url}`);
    return Response.json({ keys: [{ ...jwk, kid: "k1" }] });
  });
}

const b64 = (data: string | ArrayBuffer) => {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
};

export async function accessJwt(
  claims: Record<string, unknown> = {},
  { header = {}, key = pair.privateKey }: { header?: Record<string, unknown>; key?: CryptoKey } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const body = [
    b64(JSON.stringify({ alg: "RS256", kid: "k1", ...header })),
    b64(JSON.stringify({ iss: `https://${env.ACCESS_TEAM_DOMAIN}`, aud: [env.ACCESS_AUD], iat: now, nbf: now, exp: now + 600, ...claims })),
  ].join(".");
  return `${body}.${b64(await crypto.subtle.sign(ALGORITHM, key, new TextEncoder().encode(body)))}`;
}

export const accessHeaders = async (...args: Parameters<typeof accessJwt>) => ({
  "cf-access-jwt-assertion": await accessJwt(...args),
});

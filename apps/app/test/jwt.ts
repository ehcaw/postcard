/** Signs test tokens with our own keys. */
const ALGORITHM = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
const newPair = () =>
  crypto.subtle.generateKey(
    { ...ALGORITHM, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ["sign", "verify"],
  ) as Promise<CryptoKeyPair>;

const pair = await newPair();
/** Not in the published keys. */
export const otherPair = await newPair();
const jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;

/** The key set that the issuer publishes. */
export const keySet = { keys: [{ ...jwk, kid: "k1" }] };

const b64 = (data: string | ArrayBuffer) => {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
};

export type SignOptions = { header?: Record<string, unknown>; key?: CryptoKey };

export async function signJwt(
  claims: Record<string, unknown>,
  { header = {}, key = pair.privateKey }: SignOptions = {},
): Promise<string> {
  const body = [b64(JSON.stringify({ alg: "RS256", kid: "k1", ...header })), b64(JSON.stringify(claims))].join(".");
  return `${body}.${b64(await crypto.subtle.sign(ALGORITHM, key, new TextEncoder().encode(body)))}`;
}

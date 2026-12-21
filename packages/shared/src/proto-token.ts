/**
 * STAND-IN token for the ticket 3 prototype only.
 *
 * It uses HMAC with one shared key, so both Workers hold the key and either
 * could issue tokens. Ticket 5 replaces this with a key pair, where the content
 * Worker only gets the public key. Do not build on this file.
 *
 * Format: base64url(JSON payload) "." base64url(HMAC-SHA-256 signature)
 */

export type ProtoTokenPayload = {
  /** content_id: the artifact's subdomain label. */
  c: string;
  /** version_id */
  v: string;
  /** Expiry, in seconds since the epoch. */
  exp: number;
};

export type VerifyResult =
  | { ok: true; payload: ProtoTokenPayload }
  | { ok: false; reason: "malformed" | "bad-signature" | "expired" };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  const padded = text.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (text.length % 4)) % 4);
  try {
    return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

function importKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

export async function signProtoToken(secret: string, payload: ProtoTokenPayload): Promise<string> {
  const body = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await importKey(secret, "sign");
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(body)));
  return `${body}.${toBase64Url(sig)}`;
}

export async function verifyProtoToken(
  secret: string,
  token: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<VerifyResult> {
  const parts = token.split(".");
  if (parts.length !== 2) return { ok: false, reason: "malformed" };
  const [body, sigText] = parts as [string, string];
  const sig = fromBase64Url(sigText);
  if (!sig) return { ok: false, reason: "malformed" };

  // crypto.subtle.verify compares in constant time.
  const key = await importKey(secret, "verify");
  if (!(await crypto.subtle.verify("HMAC", key, sig, encoder.encode(body)))) {
    return { ok: false, reason: "bad-signature" };
  }

  const raw = fromBase64Url(body);
  if (!raw) return { ok: false, reason: "malformed" };
  let payload: unknown;
  try {
    payload = JSON.parse(decoder.decode(raw));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (
    typeof payload !== "object" || payload === null ||
    typeof (payload as ProtoTokenPayload).c !== "string" ||
    typeof (payload as ProtoTokenPayload).v !== "string" ||
    typeof (payload as ProtoTokenPayload).exp !== "number"
  ) {
    return { ok: false, reason: "malformed" };
  }
  const p = payload as ProtoTokenPayload;
  if (p.exp <= nowSeconds) return { ok: false, reason: "expired" };
  return { ok: true, payload: p };
}

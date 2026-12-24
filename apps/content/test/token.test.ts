import {
  importTokenPrivateKey,
  importTokenPublicKey,
  MAX_TOKEN_LENGTH,
  signToken,
  verifyToken,
} from "@postcard/shared";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

const NOW = 1_800_000_000;

type Pair = { privateKey: CryptoKey; publicKey: CryptoKey; privateJwk: string; publicJwk: string };

async function makePair(): Promise<Pair> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const privateJwk = JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey));
  const publicJwk = JSON.stringify(await crypto.subtle.exportKey("jwk", pair.publicKey));
  return {
    privateKey: await importTokenPrivateKey(privateJwk),
    publicKey: await importTokenPublicKey(publicJwk),
    privateJwk,
    publicJwk,
  };
}

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

/** Signs any body text, so tests can reach the checks that run after the signature. */
async function signRaw(key: CryptoKey, bodyText: string): Promise<string> {
  const body = b64url(new TextEncoder().encode(bodyText));
  const sig = new Uint8Array(await crypto.subtle.sign("Ed25519", key, new TextEncoder().encode(body)));
  return `${body}.${b64url(sig)}`;
}

let keys: Pair;
let other: Pair;
beforeAll(async () => {
  keys = await makePair();
  other = await makePair();
});

describe("signed tokens", () => {
  it("verifies a valid token", async () => {
    const token = await signToken(keys.privateKey, "abc123", "v1", { now: NOW });
    expect(await verifyToken(keys.publicKey, token, "abc123", NOW)).toEqual({
      ok: true,
      payload: { c: "abc123", v: "v1", exp: NOW + 3600 },
    });
  });

  it("expires after one hour by default", async () => {
    const token = await signToken(keys.privateKey, "abc123", "v1", { now: NOW });
    expect((await verifyToken(keys.publicKey, token, "abc123", NOW + 3599)).ok).toBe(true);
    expect(await verifyToken(keys.publicKey, token, "abc123", NOW + 3600)).toEqual({ ok: false, reason: "expired" });
  });

  it("honours a custom ttl", async () => {
    const token = await signToken(keys.privateKey, "abc123", "v1", { now: NOW, ttl: 60 });
    expect(await verifyToken(keys.publicKey, token, "abc123", NOW + 60)).toEqual({ ok: false, reason: "expired" });
  });

  it("rejects an altered payload", async () => {
    const token = await signToken(keys.privateKey, "abc123", "v1", { now: NOW });
    const [, sig] = token.split(".");
    const forged = b64url(new TextEncoder().encode(JSON.stringify({ c: "abc123", v: "v2", exp: NOW + 3600 })));
    expect(await verifyToken(keys.publicKey, `${forged}.${sig}`, "abc123", NOW)).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects an altered signature", async () => {
    const token = await signToken(keys.privateKey, "abc123", "v1", { now: NOW });
    const [body, sig] = token.split(".") as [string, string];
    const flipped = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
    expect(await verifyToken(keys.publicKey, `${body}.${flipped}`, "abc123", NOW)).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects a token signed by a different key", async () => {
    const token = await signToken(other.privateKey, "abc123", "v1", { now: NOW });
    expect(await verifyToken(keys.publicKey, token, "abc123", NOW)).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects a token for another content_id", async () => {
    const token = await signToken(keys.privateKey, "abc123", "v1", { now: NOW });
    expect(await verifyToken(keys.publicKey, token, "xyz789", NOW)).toEqual({ ok: false, reason: "wrong_content" });
  });

  it("rejects malformed tokens without throwing", async () => {
    const valid = await signToken(keys.privateKey, "abc123", "v1", { now: NOW });
    const [body, sig] = valid.split(".") as [string, string];
    const inputs = [
      "",
      ".",
      "nodot",
      body,
      `${body}.`,
      `.${sig}`,
      `${body}.${sig}.extra`,
      `${body}.${sig}=`,
      `${body}.not*base64`,
      `${body}.${sig.slice(0, 20)}`,
      `${body}+.${sig}`,
      "x".repeat(MAX_TOKEN_LENGTH + 1),
      `${body}.${sig}${"A".repeat(MAX_TOKEN_LENGTH)}`,
    ];
    for (const input of inputs) {
      const result = await verifyToken(keys.publicKey, input, "abc123", NOW);
      expect(result, JSON.stringify(input)).toEqual({ ok: false, reason: "malformed" });
    }
  });

  it("rejects correctly signed payloads with the wrong shape", async () => {
    const exp = NOW + 3600;
    const bodies = [
      "not json",
      "null",
      "[]",
      '"abc"',
      "{}",
      JSON.stringify({ c: 1, v: "v1", exp }),
      JSON.stringify({ c: "abc123", v: 1, exp }),
      JSON.stringify({ c: "abc123", v: "v1", exp: String(exp) }),
      JSON.stringify({ c: "abc123", v: "v1", exp: exp + 0.5 }),
      JSON.stringify({ c: "abc123", v: "v1", exp: -1 }),
      JSON.stringify({ c: "abc123", v: "v1" }),
      JSON.stringify({ c: "abc123", v: "v1", exp, admin: true }),
      JSON.stringify({ c: "ABC123", v: "v1", exp }),
      JSON.stringify({ c: "abc.evil", v: "v1", exp }),
      JSON.stringify({ c: "abc123", v: "../x", exp }),
      JSON.stringify({ c: "abc123", v: "", exp }),
    ];
    for (const text of bodies) {
      const token = await signRaw(keys.privateKey, text);
      const result = await verifyToken(keys.publicKey, token, "abc123", NOW);
      expect(result, text).toEqual({ ok: false, reason: "malformed" });
    }
  });

  it("refuses to sign invalid input", async () => {
    await expect(signToken(keys.privateKey, "Not-An-Id", "v1")).rejects.toThrow();
    await expect(signToken(keys.privateKey, "abc123", "v/1")).rejects.toThrow();
    await expect(signToken(keys.privateKey, "abc123", "v1", { ttl: 0.5 })).rejects.toThrow();
  });
});

describe("token keys", () => {
  it("caches imported keys per isolate", async () => {
    expect(await importTokenPublicKey(keys.publicJwk)).toBe(keys.publicKey);
    expect(await importTokenPrivateKey(keys.privateJwk)).toBe(keys.privateKey);
  });

  it("refuses a private key where a public key is expected, and the reverse", async () => {
    await expect(importTokenPublicKey(keys.privateJwk)).rejects.toThrow();
    await expect(importTokenPrivateKey(keys.publicJwk)).rejects.toThrow();
    await expect(importTokenPublicKey("not json")).rejects.toThrow();
  });
});

describe("content Worker env", () => {
  it("has only the public key", async () => {
    // Type check: the content Worker's Env has no private key binding.
    // @ts-expect-error TOKEN_PRIVATE_KEY must not exist on the content Worker.
    const missing = env.TOKEN_PRIVATE_KEY;
    expect(missing).toBeUndefined();
    expect("TOKEN_PRIVATE_KEY" in env).toBe(false);

    const jwk = JSON.parse(env.TOKEN_PUBLIC_KEY) as JsonWebKey;
    expect(jwk.d).toBeUndefined();
    const key = await importTokenPublicKey(env.TOKEN_PUBLIC_KEY);
    expect(key.type).toBe("public");
    expect(key.usages).toEqual(["verify"]);
  });
});

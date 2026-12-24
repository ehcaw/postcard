import { importTokenPrivateKey, signToken } from "@postcard/shared";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

describe("app Worker token key", () => {
  it("has a private key that signs tokens", async () => {
    const key = await importTokenPrivateKey(env.TOKEN_PRIVATE_KEY);
    expect(key.type).toBe("private");
    expect(key.usages).toEqual(["sign"]);
    const token = await signToken(key, "abc123", "v1");
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{86}$/);
  });
});

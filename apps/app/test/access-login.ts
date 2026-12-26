/** Test logins: a stand-in for Cloudflare Access with its own signing key. */
import { env } from "cloudflare:workers";
import { vi } from "vitest";
import { clearKeys } from "../src/jwt";
import { keySet, signJwt, type SignOptions } from "./jwt";

export { otherPair } from "./jwt";

/** Serves the test public key as the team's keys, and starts with an empty key cache. */
export function mockAccessKeys() {
  clearKeys();
  vi.restoreAllMocks();
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== `https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`) throw new Error(`unexpected fetch: ${url}`);
    return Response.json(keySet);
  });
}

export function accessJwt(claims: Record<string, unknown> = {}, options?: SignOptions): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return signJwt(
    { iss: `https://${env.ACCESS_TEAM_DOMAIN}`, aud: [env.ACCESS_AUD], iat: now, nbf: now, exp: now + 600, ...claims },
    options,
  );
}

export const accessHeaders = async (...args: Parameters<typeof accessJwt>) => ({
  "cf-access-jwt-assertion": await accessJwt(...args),
});

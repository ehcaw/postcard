/** A real MCP client for tests, signed in as the owner. */
import { Client, StreamableHTTPClientTransport, type ClientOptions } from "@modelcontextprotocol/client";
import { env, exports } from "cloudflare:workers";
import { vi } from "vitest";
import { clearKeys, verifyJwt } from "../src/jwt";
import { keySet, signJwt } from "./jwt";
import { OWNER_WORKOS_ID } from "./users";

const MCP_URL = "https://usepostcard.app/mcp";

/** The headers of a signed-in call. Also loads the test key, as if AuthKit had published it. */
export async function ownerAuth(): Promise<{ authorization: string }> {
  const issuer = `https://${env.AUTHKIT_DOMAIN}`;
  const now = Math.floor(Date.now() / 1000);
  const token = await signJwt({ iss: issuer, aud: MCP_URL, sub: OWNER_WORKOS_ID, iat: now, exp: now + 300 });
  clearKeys();
  const keys = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(keySet));
  await verifyJwt(token, { issuer, audience: MCP_URL, keysUrl: `${issuer}/oauth2/jwks` });
  keys.mockRestore();
  return { authorization: `Bearer ${token}` };
}

export async function connect(options?: ClientOptions): Promise<Client> {
  const headers = await ownerAuth();
  const client = new Client({ name: "test", version: "1" }, options);
  await client.connect(
    new StreamableHTTPClientTransport(new URL(MCP_URL), {
      requestInit: { headers },
      fetch: (input, init) => exports.default.fetch(new Request(input, init)),
    }),
  );
  return client;
}

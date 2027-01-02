import {
  Client,
  discoverOAuthProtectedResourceMetadata,
  extractWWWAuthenticateParams,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { randomId } from "@postcard/shared";
import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearKeys } from "../src/jwt";
import { handleMcp } from "../src/mcp";
import { authenticate, resourceMetadata } from "../src/mcp-login";
import { publish } from "../src/publish";
import { signInUser } from "../src/users";
import { keySet, otherPair, signJwt, type SignOptions } from "./jwt";
import { grant, newUser, owner, OWNER_WORKOS_ID } from "./users";

const ORIGIN = "https://usepostcard.app";
const MCP_URL = `${ORIGIN}/mcp`;
const METADATA_URL = `${ORIGIN}/.well-known/oauth-protected-resource/mcp`;
const ISSUER = `https://${env.AUTHKIT_DOMAIN}`;
const KEYS_URL = `${ISSUER}/oauth2/jwks`;
const API_URL = "https://api.workos.com/user_management/users/";
const now = Math.floor(Date.now() / 1000);

const newId = () => `user_${randomId()}`;
const mcpToken = (claims: Record<string, unknown> = {}, options?: SignOptions) =>
  signJwt({ iss: ISSUER, aud: MCP_URL, sub: "user_ada", iat: now, exp: now + 300, ...claims }, options);

let workos: ReturnType<typeof vi.spyOn<typeof globalThis, "fetch">>;
let keysReply: () => Response;
let userReply: (id: string) => Response;
const callsTo = (url: string) => workos.mock.calls.filter(([input]) => String(input).startsWith(url)).length;

beforeEach(() => {
  clearKeys();
  vi.restoreAllMocks();
  keysReply = () => Response.json(keySet);
  userReply = (id) => Response.json({ id, email: `${id}@Example.com`, email_verified: true });
  workos = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (url === KEYS_URL) return keysReply();
    if (!url.startsWith(API_URL)) throw new Error(`unexpected fetch: ${url}`);
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sk_test_fake");
    return userReply(url.slice(API_URL.length));
  });
});

const request = (token?: string) =>
  new Request(MCP_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
const post = (token?: string, overrides: Partial<Env> = {}) =>
  handleMcp(request(token), { ...env, ...overrides } as Env);

async function connect(token: string): Promise<Client> {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(MCP_URL), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
      fetch: (input, init) => exports.default.fetch(new Request(input, init)),
    }),
  );
  return client;
}

const account = (workosUserId: string) =>
  env.DB.prepare("SELECT * FROM users WHERE workos_user_id = ?").bind(workosUserId).first();
const page = { path: "index.html", content: "<h1>hi</h1>" };

describe("finding where to sign in", () => {
  it("works from the 401, with a real client's discovery", async () => {
    const res = await exports.default.fetch(request());
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${METADATA_URL}"`);
    const { resourceMetadataUrl } = extractWWWAuthenticateParams(res);
    expect(resourceMetadataUrl?.href).toBe(METADATA_URL);

    const local = (input: string | URL | Request, init?: RequestInit) => exports.default.fetch(new Request(input, init));
    expect(await discoverOAuthProtectedResourceMetadata(MCP_URL, { resourceMetadataUrl }, local)).toEqual({
      resource: MCP_URL,
      authorization_servers: [ISSUER],
      bearer_methods_supported: ["header"],
      resource_name: "Postcard",
    });
  });

  it("works from the path without /mcp", async () => {
    const res = await exports.default.fetch(`${ORIGIN}/.well-known/oauth-protected-resource`);
    expect(await res.json()).toMatchObject({ resource: MCP_URL });
  });

  it("uses the local address in development", async () => {
    const dev = { ...env, DEV_ORIGIN: "http://localhost:8790" } as Env;
    expect(await resourceMetadata(dev).json()).toMatchObject({ resource: "http://localhost:8790/mcp" });
    expect((await handleMcp(request(), dev)).headers.get("www-authenticate")).toContain(
      '"http://localhost:8790/.well-known/oauth-protected-resource/mcp"',
    );
    const token = (aud: string) => mcpToken({ sub: newId(), aud });
    expect((await post(await token("http://localhost:8790/mcp"), dev)).status).toBe(200);
    expect((await post(await token(MCP_URL), dev)).status).toBe(401);
  });
});

describe("tokens", () => {
  it.each<[string, () => Promise<string>]>([
    ["another signing key", () => mcpToken({}, { key: otherPair.privateKey })],
    ["an unknown key ID", () => mcpToken({}, { header: { kid: "k2" } })],
    ["alg none", () => mcpToken({}, { header: { alg: "none" } })],
    ["another issuer", () => mcpToken({ iss: "https://evil.authkit.app" })],
    ["no issuer", () => mcpToken({ iss: undefined })],
    ["the client ID as audience", () => mcpToken({ aud: env.WORKOS_CLIENT_ID })],
    ["our origin as audience", () => mcpToken({ aud: ORIGIN })],
    ["a longer audience", () => mcpToken({ aud: `${MCP_URL}/` })],
    ["no audience", () => mcpToken({ aud: undefined })],
    ["a past expiry", () => mcpToken({ exp: now - 10 })],
    ["no expiry", () => mcpToken({ exp: undefined })],
    ["a start in the future", () => mcpToken({ nbf: now + 3600 })],
    ["an application instead of a user", () => mcpToken({ sub: "client_123" })],
    ["a path as user ID", () => mcpToken({ sub: "user_x/../../y" })],
    ["no user", () => mcpToken({ sub: undefined })],
    ["an AI agent as user", () => mcpToken({ sub_profile: "ai_agent" })],
    ["changed claims", async () => {
      const [h, , s] = (await mcpToken()).split(".");
      return `${h}.${(await mcpToken({ sub: "user_eve" })).split(".")[1]}.${s}`;
    }],
    ["no JWT form", async () => "junk"],
    // The form of the secret from before there was sign-in.
    ["64 hex characters", async () => "0123456789abcdef".repeat(4)],
  ])("with %s are refused", async (_name, token) => {
    const res = await post(await token());
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(
      `Bearer error="invalid_token", resource_metadata="${METADATA_URL}"`,
    );
    expect(callsTo(API_URL)).toBe(0);
  });

  it("with unknown key IDs don't make us load the keys again each time", async () => {
    for (let i = 0; i < 3; i++) await post(await mcpToken({}, { header: { kid: `bad${i}` } }));
    expect(callsTo(KEYS_URL)).toBe(1);
  });

  it("checks the rate limit and looks up the account in parallel", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let lookedUp = false;
    const DB = {
      prepare: (query: string) => {
        lookedUp = true;
        return env.DB.prepare(query);
      },
    } as unknown as D1Database;
    const MCP_LIMIT = { limit: async () => { await gate; return { success: true }; } } as unknown as RateLimit;
    const token = await mcpToken({ sub: OWNER_WORKOS_ID });
    const result = authenticate(request(token), { ...env, DB, MCP_LIMIT } as Env);
    await vi.waitFor(() => expect(lookedUp).toBe(true));
    release();
    expect(await result).toMatchObject({ id: owner.id });
  });

  it("don't work as a web login", async () => {
    const id = newId();
    const token = await mcpToken({ sub: id });
    expect((await post(token)).status).toBe(200);
    const user = { ...(await newUser({ canCreate: true })), id: (await account(id))!.id as string };
    const made = await publish(env, user, { title: "Mine", format: "html", files: [{ ...page, contentType: "text/html" }] });
    if (!made.ok) throw new Error(made.error);
    workos.mockImplementation(async () => Response.json(keySet));
    const attempts: Record<string, string>[] = [
      { authorization: `Bearer ${token}` },
      { cookie: `__Host-session=${token}` },
      { "cf-access-jwt-assertion": token },
    ];
    for (const headers of attempts) {
      const res = await exports.default.fetch(`${ORIGIN}/a/${made.artifactId}`, { headers });
      expect(res.status).not.toBe(200);
      expect(await res.text()).not.toContain("<iframe");
    }
  });
});

describe("accounts", () => {
  it("are made on the first call, and found without WorkOS after that", async () => {
    const id = newId();
    const token = await mcpToken({ sub: id });
    expect((await post(token)).status).toBe(200);
    const made = await account(id);
    expect(made).toMatchObject({ email: `${id}@example.com`, can_create: 0 });
    expect(callsTo(API_URL)).toBe(1);

    expect((await post(token)).status).toBe(200);
    expect((await post(await mcpToken({ sub: id, jti: "another" }))).status).toBe(200);
    expect(await account(id)).toEqual(made);
    expect(callsTo(API_URL)).toBe(1);
    expect(callsTo(KEYS_URL)).toBe(1);
  });

  it("aren't made for an unverified email", async () => {
    const id = newId();
    userReply = () => Response.json({ id, email: "x@example.com", email_verified: false });
    const res = await post(await mcpToken({ sub: id }));
    expect(res.status).toBe(403);
    expect(await res.text()).toMatch(/isn't verified/);
    expect(await account(id)).toBeNull();
  });

  it("aren't made for a user that WorkOS no longer has", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    userReply = () => new Response(null, { status: 404 });
    const id = newId();
    const token = await mcpToken({ sub: id });
    expect((await post(token)).status).toBe(401);
    expect((await post(token)).status).toBe(401);
    expect(await account(id)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("problems on our side", () => {
  const down = () => {
    throw new TypeError("network down");
  };

  it.each<[string, () => void]>([
    ["the keys can't be reached", () => (keysReply = down)],
    ["the keys give an error", () => (keysReply = () => new Response(null, { status: 500 }))],
    ["WorkOS can't be reached", () => (userReply = down)],
    ["WorkOS gives an error", () => (userReply = () => new Response(null, { status: 500 }))],
    ["WorkOS refuses our key", () => (userReply = () => new Response(null, { status: 401 }))],
    ["WorkOS answers with another user", () => (userReply = () => Response.json({ id: "user_other", email: "a@b.c", email_verified: true }))],
  ])("give a 503 without a challenge when %s, and log no token", async (_name, breakIt) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    breakIt();
    const id = newId();
    const token = await mcpToken({ sub: id });
    const res = await post(token);
    expect(res.status).toBe(503);
    expect(res.headers.get("www-authenticate")).toBeNull();
    expect(await account(id)).toBeNull();
    const logged = log.mock.calls.flat().map((v) => (v instanceof Error ? v.stack : String(v))).join();
    expect(logged).not.toContain(token);
    expect(logged).not.toContain("sk_test_fake");
  });

  it("give a 503 when the login isn't set up", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const missing = { AUTHKIT_DOMAIN: "" } as Partial<Env>;
    expect((await post(await mcpToken(), missing)).status).toBe(503);
    expect((await post(undefined, missing)).status).toBe(503);
    expect(resourceMetadata({ ...env, ...missing } as Env).status).toBe(503);
    expect((await post(await mcpToken({ sub: newId() }), { WORKOS_API_KEY: "" })).status).toBe(503);
  });
});

describe("whoami", () => {
  const whoami = async (sub: string) => {
    const client = await connect(await mcpToken({ sub }));
    return (await client.callTool({ name: "whoami", arguments: {} })).structuredContent;
  };

  it("shows each account its own email, and whether it can create", async () => {
    const [ada, bob] = [newId(), newId()];
    await whoami(ada);
    await env.DB.prepare("UPDATE users SET can_create = 1 WHERE workos_user_id = ?").bind(ada).run();
    expect(await whoami(ada)).toEqual({
      email: `${ada}@example.com`,
      can_create: true,
      usage: {
        versions_today: 0, max_versions_per_day: 50, uploaded_mb_today: 0, max_upload_mb_per_day: 100, stored_mb: 0, max_stored_mb: 500,
      },
    });
    expect(await whoami(bob)).toEqual({ email: `${bob}@example.com`, can_create: false });
  });

  it("explains a missing email, after another account verified the address", async () => {
    const id = newId();
    await whoami(id);
    await signInUser(env.DB, newId(), `${id}@example.com`);
    expect(await whoami(id)).toEqual({
      email: null,
      can_create: false,
      note: expect.stringMatching(/another account has verified/),
    });
  });
});

describe("a second account", () => {
  const call = async (client: Client, name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    return { isError: result.isError === true, text: JSON.stringify(result.content) };
  };

  it("can't create, and is told why", async () => {
    const id = newId();
    const client = await connect(await mcpToken({ sub: id }));
    const before = await env.DB.prepare("SELECT count(*) AS n FROM artifacts").first();
    const { isError, text } = await call(client, "create", { title: "x", files: [page] });
    expect(isError).toBe(true);
    expect(text).toContain(`This account (${id}@example.com) can't create or edit artifacts`);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM artifacts").first()).toEqual(before);
  });

  it("can create once can_create is set", async () => {
    const id = newId();
    const client = await connect(await mcpToken({ sub: id }));
    await env.DB.prepare("UPDATE users SET can_create = 1 WHERE workos_user_id = ?").bind(id).run();
    expect((await call(client, "create", { title: "x", files: [page] })).isError).toBe(false);
  });

  it("lets an editor publish over MCP, and explains when the creator is uninvited", async () => {
    const creator = await newUser({ canCreate: true });
    const creatorClient = await connect(await mcpToken({ sub: `user_${creator.id}` }));
    const made = await creatorClient.callTool({ name: "create", arguments: { title: "Shared", files: [page] } });
    const { id, version } = made.structuredContent as { id: string; version: string };

    const editor = await newUser();
    await grant(id, editor, "editor");
    const editorClient = await connect(await mcpToken({ sub: `user_${editor.id}` }));
    const edited = await editorClient.callTool({
      name: "edit",
      arguments: { id, base_version: version, files: [{ path: "index.html", content: "<h1>changed</h1>" }] },
    });
    expect(edited.isError).toBeFalsy();
    const next = edited.structuredContent as { version: string };
    expect(next.version).not.toBe(version);

    await env.DB.prepare("UPDATE users SET can_create = 0 WHERE id = ?").bind(creator.id).run();
    const refused = await editorClient.callTool({
      name: "edit",
      arguments: { id, base_version: next.version, files: [{ path: "index.html", content: "<h1>again</h1>" }] },
    });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toMatch(
      /Nothing was published\. The artifact's creator can no longer create or edit on Postcard, so its editors can't either\. Trying again won't help\./,
    );

    const viewer = await newUser();
    await grant(id, viewer, "viewer");
    const viewerClient = await connect(await mcpToken({ sub: `user_${viewer.id}` }));
    const denied = await viewerClient.callTool({
      name: "edit",
      arguments: { id, base_version: next.version, files: [{ path: "index.html", content: "<h1>no</h1>" }] },
    });
    expect(denied.isError).toBe(true);
    expect(JSON.stringify(denied.content)).toMatch(/Only the person who created this artifact can do that\. You can read its live version\./);
  });

  it("can't see or change the owner's artifacts", async () => {
    const byOwner = await connect(await mcpToken({ sub: OWNER_WORKOS_ID }));
    const made = await byOwner.callTool({ name: "create", arguments: { title: "Owner's page", files: [page] } });
    const { id, version } = made.structuredContent as { id: string; version: string };
    expect(await env.DB.prepare("SELECT created_by FROM artifacts WHERE id = ?").bind(id).first()).toEqual({
      created_by: owner.id,
    });

    const sub = newId();
    const other = await connect(await mcpToken({ sub }));
    await env.DB.prepare("UPDATE users SET can_create = 1 WHERE workos_user_id = ?").bind(sub).run();
    expect((await call(other, "list", {})).text).not.toContain(id);
    for (const [name, args] of [
      ["read", { id }],
      ["edit", { id, base_version: version, files: [page] }],
      ["list_versions", { id }],
      ["rollback", { id, version, base_version: version }],
      ["delete", { id }],
      ["share", { id, email: "x@example.com" }],
      ["revoke", { id, email: "x@example.com" }],
      ["set_visibility", { id, visibility: "public" }],
    ] as const) {
      const { isError, text } = await call(other, name, args);
      expect(isError, name).toBe(true);
      expect(text, name).toMatch(/No artifact has that ID/);
    }
    expect((await call(byOwner, "read", { id })).isError).toBe(false);
  });
});

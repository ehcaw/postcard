import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { ID_PATTERN, blobKey, manifestKey, type Manifest } from "@shard/shared";
import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { textContentType } from "../src/content-type";
import { handleMcp } from "../src/mcp";

const URL_ = "https://shard.wache.dev/mcp";
const auth = { authorization: `Bearer ${env.MCP_SECRET}` };
const MODERN = "2026-07-28";

/** A real MCP client, talking to the Worker. */
async function connect(mode: "legacy" | { pin: string }): Promise<Client> {
  const client = new Client({ name: "test", version: "1" }, { versionNegotiation: { mode } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(URL_), {
      requestInit: { headers: auth },
      fetch: (input, init) => exports.default.fetch(new Request(input, init)),
    }),
  );
  return client;
}

type Created = { id: string; url: string; version: string; warnings: string[] };
const page = { path: "index.html", content: "<h1>hi</h1>" };
const artifactCount = async () =>
  (await env.DB.prepare("SELECT COUNT(*) AS n FROM artifacts").first<{ n: number }>())!.n;
const errorText = (result: { isError?: boolean; content?: unknown }) => {
  expect(result.isError).toBe(true);
  return JSON.stringify(result.content);
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("/mcp secret", () => {
  const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  const post = (headers: Record<string, string>, overrides?: Partial<Env>) =>
    handleMcp(
      new Request(URL_, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
        body: JSON.stringify(list),
      }),
      { ...env, ...overrides } as Env,
    );

  it("accepts the right secret", async () => {
    expect((await post(auth)).status).toBe(200);
  });

  it.each<[string, Record<string, string>]>([
    ["no secret", {}],
    ["a wrong secret", { authorization: "Bearer wrong" }],
    ["a prefix of the secret", { authorization: auth.authorization.slice(0, -1) }],
    ["another scheme", { authorization: `Basic ${env.MCP_SECRET}` }],
    ["an empty secret", { authorization: "Bearer " }],
  ])("refuses %s", async (_name, headers) => {
    const res = await post(headers);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
  });

  it("refuses everyone if the secret is missing or too short", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await post({ authorization: "Bearer undefined" }, { MCP_SECRET: undefined })).status).toBe(503);
    expect((await post({ authorization: "Bearer short" }, { MCP_SECRET: "short" })).status).toBe(503);
  });

  it("refuses browser pages on other sites, even with the secret", async () => {
    expect((await post({ ...auth, origin: "https://evil.example" })).status).toBe(403);
  });
});

describe.each<[string, "legacy" | { pin: string }]>([
  ["older clients (initialize)", "legacy"],
  [`${MODERN} clients`, { pin: MODERN }],
])("create, for %s", (_name, mode) => {
  it("is listed, and explains the rules", async () => {
    const { tools } = await (await connect(mode)).listTools();
    expect(tools.map((t) => t.name)).toEqual(["create"]);
    expect(tools[0]!.description).toMatch(/No internet access/);
    expect(tools[0]!.description).toMatch(/relative paths/);
  });

  it("publishes files and returns the link", async () => {
    const result = await (await connect(mode)).callTool({
      name: "create",
      arguments: { title: "Hello", files: [page, { path: "css/site.css", content: "h1{color:teal}" }] },
    });
    expect(result.isError).toBeFalsy();
    const created = result.structuredContent as Created;
    expect(created.id).toMatch(ID_PATTERN);
    expect(created.url).toBe(`https://shard.wache.dev/a/${created.id}`);
    expect(created.warnings).toEqual([]);

    const row = await env.DB.prepare("SELECT * FROM artifacts WHERE id = ?")
      .bind(created.id)
      .first<{ title: string; visibility: string; content_id: string; current_version_id: string }>();
    expect(row).toMatchObject({ title: "Hello", visibility: "private", current_version_id: created.version });
    const manifest = await (await env.FILES.get(manifestKey(row!.content_id, created.version)))!.json<Manifest>();
    expect(manifest.files["css/site.css"]!.contentType).toBe("text/css; charset=utf-8");
    const blob = await env.FILES.get(blobKey(row!.content_id, manifest.files["index.html"]!.hash));
    expect(await blob!.text()).toBe(page.content);
  });
});

describe("create errors", () => {
  it.each<[string, Record<string, unknown>, RegExp]>([
    ["a missing index.html", { title: "x", files: [{ path: "a.html", content: "" }] }, /every version needs index\.html/],
    ["a bad path", { title: "x", files: [page, { path: "../x", content: "" }] }, /\.\.\/x: path has a \. or \.\. segment/],
    ["a binary file", { title: "x", files: [page, { path: "a.PNG", content: "x" }] }, /a\.PNG: only text files/],
    ["an empty title", { title: " ", files: [page] }, /title is empty/],
    ["too much text", { title: "x", files: [{ ...page, content: "x".repeat(1024 * 1024 + 1) }] }, /bytes of text in one call/],
    ["missing arguments", { title: "x" }, /files/],
  ])("explains %s, and publishes nothing", async (_name, args, message) => {
    const before = await artifactCount();
    const result = await (await connect("legacy")).callTool({ name: "create", arguments: args });
    expect(errorText(result)).toMatch(message);
    expect(await artifactCount()).toBe(before);
  });

  it("doesn't leak internal errors", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const FILES = { head: async () => null, put: async () => { throw new Error("internal detail"); } };
    const res = await handleMcp(
      new Request(URL_, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0", id: 1, method: "tools/call",
          params: { name: "create", arguments: { title: "x", files: [page] } },
        }),
      }),
      { ...env, FILES } as unknown as Env,
    );
    const text = await res.text();
    expect(text).toContain("server problem");
    expect(text).not.toContain("internal detail");
  });
});

describe("textContentType", () => {
  it.each([
    ["index.html", "text/html; charset=utf-8"],
    ["js/app.MJS", "text/javascript; charset=utf-8"],
    ["logo.svg", "image/svg+xml; charset=utf-8"],
    ["LICENSE", "text/plain; charset=utf-8"],
    ["a.b/constructor", "text/plain; charset=utf-8"],
    ["x.constructor", "text/plain; charset=utf-8"],
    ["font.woff2", null],
  ])("%s", (path, type) => {
    expect(textContentType(path)).toBe(type);
  });
});

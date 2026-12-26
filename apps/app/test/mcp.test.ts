import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { ID_PATTERN, MAX_VERSIONS_PER_DAY, blobKey, deletedKey, manifestKey, randomId, type Manifest } from "@postcard/shared";
import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { textContentType } from "../src/content-type";
import { LIST_PAGE_SIZE, listArtifacts, type ArtifactPage } from "../src/library";
import { handleMcp } from "../src/mcp";
import { freeContentId, publish } from "../src/publish";
import { accessHeaders, mockAccessKeys } from "./access-login";
import { owner } from "./users";

const URL_ = "https://usepostcard.app/mcp";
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
    expect(res.headers.get("www-authenticate")).toMatch(/^Bearer .*resource_metadata="/);
  });

  it("can't be used if it is missing or too short", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await post({ authorization: "Bearer undefined" }, { MCP_SECRET: undefined })).status).toBe(401);
    expect((await post({ authorization: "Bearer short" }, { MCP_SECRET: "short" })).status).toBe(401);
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
    expect(tools.map((t) => t.name)).toEqual([
      "create", "edit", "list", "read", "list_versions", "rollback", "delete", "share", "revoke", "set_visibility",
    ]);
    expect(tools[0]!.description).toMatch(/No internet access/);
    expect(tools[0]!.description).toMatch(/relative paths/);
  });

  it("publishes files and returns the link", async () => {
    const result = await (await connect(mode)).callTool({
      name: "create",
      arguments: { title: "Hello", theme: "none", files: [page, { path: "css/site.css", content: "h1{color:teal}" }] },
    });
    expect(result.isError).toBeFalsy();
    const created = result.structuredContent as Created;
    expect(created.id).toMatch(ID_PATTERN);
    expect(created.url).toBe(`https://usepostcard.app/a/${created.id}`);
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
    ["too many files", { title: "x", files: Array.from({ length: 51 }, (_, i) => ({ path: `${i}.txt`, content: "" })) }, /51 files in one call\. The limit is 50/],
    ["a long note", { title: "x", files: [page], note: "x".repeat(201) }, /note is longer than 200 characters/],
    ["missing arguments", { title: "x" }, /files/],
  ])("explains %s, and publishes nothing", async (_name, args, message) => {
    const before = await artifactCount();
    const result = await (await connect("legacy")).callTool({ name: "create", arguments: args });
    expect(errorText(result)).toMatch(message);
    expect(await artifactCount()).toBe(before);
  });

  it("names the daily limit and says when it resets", async () => {
    const made = await create("busy day");
    // A day far from today, so the other tests aren't affected.
    const day = Date.UTC(2030, 5, 1);
    await env.DB.batch(
      Array.from({ length: MAX_VERSIONS_PER_DAY }, (_, i) =>
        env.DB.prepare("INSERT INTO versions (id, artifact_id, number, created_by, created_at) VALUES (?, ?, ?, 'x', ?)")
          .bind(randomId(), made.id, 100 + i, day),
      ),
    );
    vi.spyOn(Date, "now").mockReturnValue(day + 1000);
    const { result } = await call("create", { title: "x", files: [page] });
    await env.DB.prepare("DELETE FROM versions WHERE created_at = ?").bind(day).run();
    expect(errorText(result)).toMatch(/limit of 100 published versions per day.*resets at 2030-06-02T00:00:00\.000Z/);
  });

  it("stores the note", async () => {
    const { result } = await call("create", { title: "x", files: [page], note: "First draft" });
    const { version } = result.structuredContent as Created;
    expect(await env.DB.prepare("SELECT note FROM versions WHERE id = ?").bind(version).first()).toEqual({ note: "First draft" });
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

/** Calls a tool, and returns its text blocks. */
async function call(name: string, args: Record<string, unknown>, mode: "legacy" | { pin: string } = "legacy") {
  const result = await (await connect(mode)).callTool({ name, arguments: args });
  const blocks = (result.content as { text: string }[]).map((block) => block.text);
  return { result, blocks };
}
const create = async (title: string, files = [page]) =>
  (await call("create", { title, files, theme: "none" })).result.structuredContent as Created;

describe.each<[string, "legacy" | { pin: string }]>([
  ["older clients", "legacy"],
  [`${MODERN} clients`, { pin: MODERN }],
])("finding and reading, for %s", (_name, mode) => {
  it("finds an earlier artifact and reads its source", async () => {
    const css = '\ufeffh1 { content: "é\\n"; }\r\n';
    const made = await create("Find me", [page, { path: "css/site.css", content: css }]);

    const { result } = await call("list", {}, mode);
    const { artifacts } = result.structuredContent as { artifacts: (Created & { title: string; created_at: string })[] };
    const found = artifacts.find((a) => a.title === "Find me" && a.id === made.id)!;
    expect(found).toMatchObject({ url: made.url, version: made.version, visibility: "private" });
    expect(Date.parse(found.created_at)).not.toBeNaN();

    const files = JSON.parse((await call("read", { id: found.id }, mode)).blocks[0]!);
    expect(files).toMatchObject({ title: "Find me", version: made.version, is_live: true, visibility: "private" });
    expect(files.files).toEqual([
      { path: "index.html", size: page.content.length, content_type: "text/html; charset=utf-8" },
      { path: "css/site.css", size: new TextEncoder().encode(css).length, content_type: "text/css; charset=utf-8" },
    ]);

    // The share link works as the ID, and the text comes back exactly.
    const file = await call("read", { id: made.url, path: "css/site.css" }, mode);
    expect(JSON.parse(file.blocks[0]!).file.path).toBe("css/site.css");
    expect(file.blocks[1]).toBe(css);
  });
});

describe.each<[string, "legacy" | { pin: string }]>([
  ["older clients", "legacy"],
  [`${MODERN} clients`, { pin: MODERN }],
])("edit, for %s", (_name, mode) => {
  it("changes one line of an artifact that was read, at the same link", async () => {
    const made = (await call("create", { title: "Edit me", files: [{ path: "index.html", content: "<h1>One</h1>\n<p>Two</p>\n" }] }))
      .result.structuredContent as Created;
    const before = await call("read", { id: made.url, path: "index.html" }, mode);
    const { result } = await call(
      "edit",
      {
        id: made.url,
        base_version: JSON.parse(before.blocks[0]!).version,
        edits: [{ path: "index.html", old_text: "<p>Two</p>", new_text: '<p>2</p><img src="https://cdn.example/a.png">' }],
        note: "Shorter",
      },
      mode,
    );
    expect(result.isError).toBeFalsy();
    const edited = result.structuredContent as Created;
    expect(edited).toEqual({ url: made.url, version: expect.stringMatching(ID_PATTERN), warnings: [expect.stringMatching(/cdn\.example/)] });
    expect(edited.version).not.toBe(made.version);

    const after = await call("read", { id: made.id, path: "index.html" }, mode);
    expect(JSON.parse(after.blocks[0]!)).toMatchObject({ version: edited.version, is_live: true });
    expect(after.blocks[1]).toBe(before.blocks[1]!.replace("<p>Two</p>", '<p>2</p><img src="https://cdn.example/a.png">'));
  });
});

describe("edit errors", () => {
  it("explain what's wrong, and change nothing", async () => {
    const made = await create("edit errors");
    const good = { path: "index.html", old_text: "hi", new_text: "bye" };
    const error = async (args: Record<string, unknown>) =>
      errorText((await call("edit", { id: made.id, base_version: made.version, ...args })).result);

    expect(await error({ edits: [good, { ...good, old_text: "nope" }] })).toMatch(/Nothing was published.*index\.html: edit 2: old_text wasn't found/);
    expect(await error({ edits: [good], files: [{ path: "a.png", content: "x" }] })).toMatch(/a\.png: only text files/);
    expect(await error({})).toMatch(/nothing to change/);
    expect(await error({ id: "nope", edits: [good] })).toMatch(/No artifact/);
    expect(await error({ id: "a".repeat(20), edits: [good] })).toMatch(/No artifact/);
    expect((await call("read", { id: made.id, path: "index.html" })).blocks[1]).toBe(page.content);

    const next = (await call("edit", { id: made.id, base_version: made.version, edits: [good] })).result.structuredContent as Created;
    expect(await error({ files: [page] })).toContain(`The live version is ${next.version}`);
    expect((await call("read", { id: made.id, path: "index.html" })).blocks[1]).toBe("<h1>bye</h1>");
  });
});

describe("list", () => {
  it("pages through everything once, newest first, even with equal times", async () => {
    await env.DB.prepare("DELETE FROM versions").run();
    await env.DB.prepare("DELETE FROM artifacts").run();
    const made = [];
    for (const [i, time] of [1000, 2000, 2000, 2000, 3000].entries()) {
      const { id } = await create(`a${i}`);
      await env.DB.prepare("UPDATE artifacts SET created_at = ? WHERE id = ?").bind(time, id).run();
      made.push({ id, time });
    }
    const deleted = await create("deleted");
    await env.DB.prepare("UPDATE artifacts SET deleted_at = 1 WHERE id = ?").bind(deleted.id).run();

    const seen = [];
    const sizes = [];
    let cursor: string | undefined;
    do {
      const result: ArtifactPage = (await listArtifacts(env.DB, owner, cursor, 2))!;
      seen.push(...result.artifacts.map((a) => a.id));
      sizes.push(result.artifacts.length);
      cursor = result.nextCursor ?? undefined;
    } while (cursor);
    const expected = made.sort((a, b) => b.time - a.time || (a.id < b.id ? 1 : -1)).map((a) => a.id);
    expect(seen).toEqual(expected);
    expect(sizes).toEqual([2, 2, 1]);
    // An exactly full last page doesn't promise another.
    expect((await listArtifacts(env.DB, owner, undefined, 5))!.nextCursor).toBeNull();
  });

  it("returns next_cursor through the tool, and accepts it", async () => {
    const template = await create("many");
    const time = Date.now();
    await env.DB.batch(
      Array.from({ length: LIST_PAGE_SIZE }, (_, i) =>
        env.DB.prepare(
          `INSERT INTO artifacts (id, content_id, workspace_id, created_by, title, format, current_version_id, created_at)
           SELECT ?, ?, workspace_id, created_by, title, format, current_version_id, ? FROM artifacts WHERE id = ?`,
        ).bind(randomId(), `many-${i}`, time + 1 + i, template.id),
      ),
    );
    type Page = { artifacts: { id: string }[]; next_cursor?: string };
    const first = (await call("list", {})).result.structuredContent as Page;
    expect(first.artifacts).toHaveLength(LIST_PAGE_SIZE);
    const second = (await call("list", { cursor: first.next_cursor })).result.structuredContent as Page;
    expect(second.artifacts[0]!.id).toBe(template.id);
  });

  it.each(["", "nope", "1_x", "1_aaaaaaaaaaaaaaaaaaaa' OR 1"])("refuses the cursor %j", async (cursor) => {
    expect(errorText((await call("list", { cursor })).result)).toMatch(/cursor isn't valid/);
  });
});

describe("read", () => {
  it("reads an older version by ID, but not another artifact's", async () => {
    const made = await create("versions");
    const edited = await publish(env, owner, {
      artifactId: made.id,
      baseVersionId: made.version,
      files: [{ path: "index.html", content: "<h1>new</h1>", contentType: "text/html" }],
    });
    expect(edited.ok).toBe(true);

    const live = await call("read", { id: made.id, path: "index.html" });
    expect(JSON.parse(live.blocks[0]!).is_live).toBe(true);
    expect(live.blocks[1]).toBe("<h1>new</h1>");
    const old = await call("read", { id: made.id, path: "index.html", version: made.version });
    expect(JSON.parse(old.blocks[0]!)).toMatchObject({ is_live: false, version: made.version });
    expect(old.blocks[1]).toBe(page.content);

    const other = await create("other");
    expect(errorText((await call("read", { id: made.id, version: other.version })).result)).toMatch(/no version/);
  });

  it("explains what's wrong", async () => {
    const made = await create("errors");
    const error = async (args: Record<string, unknown>) => errorText((await call("read", args)).result);
    expect(await error({ id: "nope" })).toMatch(/No artifact/);
    expect(await error({ id: "a".repeat(20) })).toMatch(/No artifact/);
    expect(await error({ id: `https://evil.example/a/${made.id}` })).toMatch(/No artifact/);
    expect(await error({ id: made.id, path: "constructor" })).toMatch(/no file at that path/);
    await env.DB.prepare("UPDATE artifacts SET deleted_at = 1 WHERE id = ?").bind(made.id).run();
    expect(await error({ id: made.id })).toMatch(/No artifact/);
  });

  it("refuses binary files", async () => {
    const result = await publish(env, owner, {
      title: "binary",
      format: "html",
      files: [
        { path: "index.html", content: "x", contentType: "text/html" },
        { path: "a.png", content: new Uint8Array([0x89, 0x50, 0xff]), contentType: "image/png" },
      ],
    });
    const id = result.ok ? result.artifactId : "";
    expect(errorText((await call("read", { id, path: "a.png" })).result)).toMatch(/isn't text \(image\/png\)/);
  });
});

describe("delete", () => {
  type Row = { content_id: string; deleted_at: number | null };
  const row = async (id: string) =>
    (await env.DB.prepare("SELECT content_id, deleted_at FROM artifacts WHERE id = ?").bind(id).first<Row>())!;

  it("is marked as destructive, so clients can ask first", async () => {
    const { tools } = await (await connect("legacy")).listTools();
    expect(tools.find((tool) => tool.name === "delete")!.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
    });
  });

  it("removes the artifact from every tool and its link, but keeps its rows, files, and name", async () => {
    mockAccessKeys();
    const open = async () => (await exports.default.fetch(made.url, { headers: await accessHeaders() })).status;
    const made = await create("Delete me");
    const other = await create("Keep me");
    expect(await open()).toBe(200);

    // The share link works as the ID.
    const { result } = await call("delete", { id: made.url });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ id: made.id, title: "Delete me", deleted: true });

    const { artifacts } = (await call("list", {})).result.structuredContent as { artifacts: { id: string }[] };
    expect(artifacts.map((a) => a.id)).toContain(other.id);
    expect(artifacts.map((a) => a.id)).not.toContain(made.id);
    for (const args of [{ id: made.id }, { id: made.id, version: made.version }]) {
      expect(errorText((await call("read", args)).result)).toMatch(/No artifact/);
    }
    expect(errorText((await call("list_versions", { id: made.id })).result)).toMatch(/No artifact/);
    const edit = { id: made.id, base_version: made.version, edits: [{ path: "index.html", old_text: "hi", new_text: "x" }] };
    expect(errorText((await call("edit", edit)).result)).toMatch(/No artifact/);
    const rollback = { id: made.id, version: made.version, base_version: made.version };
    expect(errorText((await call("rollback", rollback)).result)).toMatch(/No artifact/);
    const files = [{ ...page, contentType: "text/html" }];
    expect(await publish(env, owner, { artifactId: made.id, baseVersionId: made.version, files })).toEqual({
      ok: false,
      error: "no-artifact",
    });
    expect(await open()).toBe(404);

    const { content_id } = await row(made.id);
    expect(await env.FILES.head(deletedKey(content_id))).not.toBeNull();
    expect(await env.FILES.head(manifestKey(content_id, made.version))).not.toBeNull();
    expect(await env.FILES.head(deletedKey((await row(other.id)).content_id))).toBeNull();
    // Offered the old name first, a new artifact gets another.
    const names = [content_id, "a-new-name"];
    expect(await freeContentId(env.DB, () => names.shift() ?? "a-new-name")).toBe("a-new-name");
  });

  it("succeeds again, keeping the first time", async () => {
    const made = await create("twice");
    await call("delete", { id: made.id });
    await env.DB.prepare("UPDATE artifacts SET deleted_at = 1 WHERE id = ?").bind(made.id).run();
    expect((await call("delete", { id: made.id })).result.isError).toBeFalsy();
    expect((await row(made.id)).deleted_at).toBe(1);
  });

  it("asks for another call if the marker can't be written, which then writes it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const made = await create("half deleted");
    const put = vi.spyOn(env.FILES, "put").mockRejectedValue(new Error("internal detail"));
    const message = errorText((await call("delete", { id: made.id })).result);
    expect(message).toMatch(/Call delete again/);
    expect(message).not.toContain("internal detail");
    put.mockRestore();

    const { content_id, deleted_at } = await row(made.id);
    expect(deleted_at).not.toBeNull();
    expect(await env.FILES.head(deletedKey(content_id))).toBeNull();
    expect((await call("delete", { id: made.id })).result.isError).toBeFalsy();
    expect(await env.FILES.head(deletedKey(content_id))).not.toBeNull();
  });

  it.each(["nope", "a".repeat(20)])("explains that %j doesn't exist", async (id) => {
    expect(errorText((await call("delete", { id })).result)).toMatch(/No artifact/);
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

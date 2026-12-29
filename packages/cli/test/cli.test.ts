/** Runs commands against a small real MCP server. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as z from "zod/v4";
import { runTool, type Io } from "../src/index.ts";

const text = (value: string) => ({ type: "text" as const, text: value });
const fileInput = z.object({ path: z.string(), content: z.string().optional(), upload_id: z.string().optional() });

let folder: string;
let calls: { tool: string; input: any }[];
let out: string;
let err: string;

function buildServer() {
  const server = new McpServer({ name: "test", version: "1" });
  server.registerTool("create", { title: "Create it", inputSchema: z.object({ title: z.string(), files: z.array(fileInput) }) }, (input) => {
    calls.push({ tool: "create", input });
    return { content: [text('{"id":"x1"}')], structuredContent: { id: "x1" } };
  });
  server.registerTool(
    "request_upload",
    { inputSchema: z.object({ files: z.array(z.object({ filename: z.string(), size: z.number() })) }) },
    ({ files }) => {
      const uploads = files.map(({ filename }) => ({ upload_id: `id-${filename}`, upload_url: `https://upload.test/${filename}` }));
      return { content: [], structuredContent: { uploads } };
    },
  );
  server.registerTool("read", { inputSchema: z.object({ id: z.string() }) }, () => ({ content: [text('{"size":5}'), text("exact")] }));
  server.registerTool(
    "delete",
    { inputSchema: z.object({ id: z.string() }), annotations: { destructiveHint: true } },
    (input) => {
      calls.push({ tool: "delete", input });
      return { content: [text("No artifact has that ID.")], isError: true };
    },
  );
  return server;
}

function run(argv: string[], confirm: Io["confirm"] = null) {
  const handler = createMcpHandler(buildServer, { responseMode: "json" });
  return runTool(argv, {
    connect: async () => {
      const client = new Client({ name: "test", version: "1" });
      const fetch = async (input: string | URL | Request, init?: RequestInit) => handler.fetch(new Request(input, init));
      await client.connect(new StreamableHTTPClientTransport(new URL("https://mcp.test/mcp"), { fetch }));
      return client;
    },
    out: (value) => void (out += value),
    err: (value) => void (err += value),
    confirm,
  });
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "postcard-cli-"));
  calls = [];
  out = err = "";
});
afterEach(() => {
  rmSync(folder, { recursive: true });
  vi.restoreAllMocks();
});

it("lists the server's tools as commands", async () => {
  expect(await run([])).toBe(0);
  expect(out).toMatch(/login[^]*create +Create it[^]*request-upload/);
});

it("publishes a folder: text in the call, other files uploaded, hidden files left out", async () => {
  mkdirSync(join(folder, "css"));
  writeFileSync(join(folder, "index.html"), "\uFEFF<h1>Hé</h1>");
  writeFileSync(join(folder, "css/a.css"), "a{}");
  writeFileSync(join(folder, "b.png"), Buffer.from([0x89, 0x50, 0, 1]));
  writeFileSync(join(folder, ".env"), "SECRET=1");
  const upload = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, { status: 201 }));

  expect(await run(["create", "Title", folder])).toBe(0);
  expect(JSON.parse(out)).toEqual({ id: "x1" });
  expect(calls[0]!.input.title).toBe("Title");
  expect(calls[0]!.input.files).toHaveLength(3);
  expect(calls[0]!.input.files).toEqual(
    expect.arrayContaining([
      { path: "index.html", content: "\uFEFF<h1>Hé</h1>" },
      { path: "css/a.css", content: "a{}" },
      { path: "b.png", upload_id: "id-b.png" },
    ]),
  );
  expect(upload).toHaveBeenCalledExactlyOnceWith("https://upload.test/b.png", expect.objectContaining({ method: "PUT" }));
  expect(err).toContain(".env");
});

it("publishes nothing if an upload fails", async () => {
  writeFileSync(join(folder, "b.png"), Buffer.from([0]));
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("expired", { status: 410 }));
  await expect(run(["create", "Title", folder])).rejects.toThrow("Uploading b.png failed (410): expired");
  expect(calls).toEqual([]);
});

it("publishes a file at a chosen path, and refuses two files at one path", async () => {
  const file = join(folder, "x.html");
  writeFileSync(file, "hi");
  await run(["create", "Title", `index.html=${file}`]);
  expect(calls[0]!.input.files).toEqual([{ path: "index.html", content: "hi" }]);
  await expect(run(["create", "Title", file, `x.html=${file}`])).rejects.toThrow("Two files would be published as x.html");
});

it("sends only a file's exact text to stdout", async () => {
  expect(await run(["read", "x1"])).toBe(0);
  expect(out).toBe("exact");
  expect(err).toContain('"size": 5');
});

it("asks before a destructive tool, and reports its error", async () => {
  await expect(run(["delete", "x1"])).rejects.toThrow("--yes");
  expect(await run(["delete", "x1"], async () => false)).toBe(1);
  expect(calls).toEqual([]);
  expect(await run(["delete", "x1", "--yes"])).toBe(1);
  expect(calls).toHaveLength(1);
  expect(err).toContain("No artifact has that ID.");
});

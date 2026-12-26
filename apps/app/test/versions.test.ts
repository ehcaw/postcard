import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { importTokenPublicKey, verifyToken } from "@postcard/shared";
import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { publish } from "../src/publish";
import { listVersions } from "../src/versions";
import { accessHeaders, mockAccessKeys } from "./access-login";
import { owner } from "./users";

async function call(name: string, args: Record<string, unknown>) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("https://usepostcard.app/mcp"), {
      requestInit: { headers: { authorization: `Bearer ${env.MCP_SECRET}` } },
      fetch: (input, init) => exports.default.fetch(new Request(input, init)),
    }),
  );
  return client.callTool({ name, arguments: args });
}

async function errorText(name: string, args: Record<string, unknown>) {
  const result = await call(name, args);
  expect(result.isError).toBe(true);
  return JSON.stringify(result.content);
}

const file = (content: string) => ({ path: "index.html", content, contentType: "text/html" });

/** Publishes an artifact with `count` versions, whose pages say v1, v2, and so on. */
async function artifactWith(count: number) {
  const first = await publish(env, owner, { title: "History", format: "html", files: [file("v1")], note: "First draft" });
  if (!first.ok) throw new Error(JSON.stringify(first));
  const versions = [first.versionId];
  while (versions.length < count) versions.push((await edit(first.artifactId, versions.at(-1)!, `v${versions.length + 1}`)).versionId);
  return { id: first.artifactId, contentId: first.contentId, versions };
}

async function edit(artifactId: string, baseVersionId: string, content: string) {
  const result = await publish(env, owner, { artifactId, baseVersionId, files: [file(content)] });
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result;
}

/** The version that the share link shows. */
async function shownVersion(id: string, contentId: string) {
  const res = await exports.default.fetch(`https://usepostcard.app/a/${id}`, { headers: await accessHeaders() });
  const token = /\/t\/([^/]+)\//.exec(await res.text())![1]!;
  const { kty, crv, x } = JSON.parse(env.TOKEN_PRIVATE_KEY);
  const verified = await verifyToken(await importTokenPublicKey(JSON.stringify({ kty, crv, x })), token, contentId);
  return verified.ok ? verified.payload.v : verified;
}

const versionRows = async (id: string) =>
  (await env.DB.prepare("SELECT id FROM versions WHERE artifact_id = ?").bind(id).all()).results.length;
const liveVersion = (id: string) =>
  env.DB.prepare("SELECT current_version_id FROM artifacts WHERE id = ?").bind(id).first("current_version_id");
const markDeleted = (id: string) => env.DB.prepare("UPDATE artifacts SET deleted_at = 1 WHERE id = ?").bind(id).run();

beforeEach(() => {
  mockAccessKeys();
});

describe("list_versions", () => {
  it("returns only this artifact's versions, newest first, and marks the live one", async () => {
    const { id, versions } = await artifactWith(2);
    await artifactWith(1);
    const result = await call("list_versions", { id: `https://usepostcard.app/a/${id}` });
    expect(result.isError).toBeFalsy();
    const created_at = expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/);
    expect(result.structuredContent).toEqual({
      versions: [
        { version: versions[1], number: 2, created_at, is_live: true },
        { version: versions[0], number: 1, note: "First draft", created_at, is_live: false },
      ],
    });
  });

  it("pages through every version once", async () => {
    const { id } = await artifactWith(5);
    const pages: number[][] = [];
    let cursor: string | undefined;
    do {
      const result = await listVersions(env.DB, owner, id, cursor, 2);
      if (!result.ok) throw new Error(result.error);
      pages.push(result.versions.map((v) => v.number));
      cursor = result.nextCursor ?? undefined;
    } while (cursor);
    expect(pages).toEqual([[5, 4], [3, 2], [1]]);
    // An exactly full last page doesn't promise another.
    expect(await listVersions(env.DB, owner, id, undefined, 5)).toMatchObject({ nextCursor: null });
  });

  it("accepts a cursor through the tool", async () => {
    const { id, versions } = await artifactWith(2);
    const result = await call("list_versions", { id, cursor: "2" });
    expect(result.structuredContent).toMatchObject({ versions: [{ version: versions[0] }] });
  });

  it("explains a bad cursor, and an unknown or deleted artifact", async () => {
    const { id } = await artifactWith(1);
    for (const cursor of ["", "0", "-1", "x", "1 OR 1"]) {
      expect(await errorText("list_versions", { id, cursor })).toMatch(/cursor isn't valid/);
    }
    expect(await errorText("list_versions", { id: "nope" })).toMatch(/No artifact/);
    expect(await errorText("list_versions", { id: "a".repeat(20) })).toMatch(/No artifact/);
    await markDeleted(id);
    expect(await errorText("list_versions", { id })).toMatch(/No artifact/);
  });
});

describe("rollback", () => {
  it("shows the old page at the same link, without a new version", async () => {
    const { id, contentId, versions } = await artifactWith(3);
    expect(await shownVersion(id, contentId)).toBe(versions[2]);

    const result = await call("rollback", { id, version: versions[0], base_version: versions[2] });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ version: versions[0], url: `https://usepostcard.app/a/${id}` });
    expect(await shownVersion(id, contentId)).toBe(versions[0]);
    expect(await versionRows(id)).toBe(3);
    const read = (await call("read", { id, path: "index.html" })).content as { text: string }[];
    expect(read[1]!.text).toBe("v1");

    // It can go forward again.
    await call("rollback", { id, version: versions[2], base_version: versions[0] });
    expect(await liveVersion(id)).toBe(versions[2]);
  });

  it("lets the next edit get a new highest number", async () => {
    const { id, versions } = await artifactWith(3);
    await call("rollback", { id, version: versions[0], base_version: versions[2] });
    expect((await edit(id, versions[0]!, "v4")).number).toBe(4);
  });

  it("refuses a stale base_version, names the live one, and changes nothing", async () => {
    const { id, versions } = await artifactWith(3);
    const error = await errorText("rollback", { id, version: versions[0], base_version: versions[1] });
    expect(error).toMatch(/Nothing changed/);
    expect(error).toContain(versions[2]);
    expect(await liveVersion(id)).toBe(versions[2]);
  });

  it("refuses unknown versions, another artifact's, and the live one", async () => {
    const { id, versions } = await artifactWith(1);
    const other = await artifactWith(1);
    const base_version = versions[0];
    for (const version of ["nope", other.versions[0]]) {
      expect(await errorText("rollback", { id, version, base_version })).toMatch(/no version with that ID/);
    }
    expect(await errorText("rollback", { id, version: base_version, base_version })).toMatch(/already live/);
    expect(await liveVersion(id)).toBe(base_version);
  });

  it("refuses unknown and deleted artifacts", async () => {
    const { id, versions } = await artifactWith(2);
    const args = { version: versions[0], base_version: versions[1] };
    expect(await errorText("rollback", { id: "nope", ...args })).toMatch(/No artifact/);
    await markDeleted(id);
    expect(await errorText("rollback", { id, ...args })).toMatch(/No artifact/);
    expect(await liveVersion(id)).toBe(versions[1]);
  });
});

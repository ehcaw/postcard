import {
  MAX_FILE_BYTES,
  MAX_UPLOAD_BYTES_PER_DAY,
  MAX_UPLOAD_BYTES_PER_DAY_OVERALL,
  MAX_UPLOADS_PER_CALL,
  blobKey,
  manifestKey,
  randomId,
  uploadKey,
  type Manifest,
} from "@postcard/shared";
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uploadContentType } from "../src/content-type";
import { DAY_MS } from "../src/day";
import { sha256Hex } from "../src/hash";
import { publish, type PublishFile } from "../src/publish";
import { requestUploads } from "../src/uploads";
import type { User } from "../src/users";
import { connect } from "./mcp-client";
import { grant, newUser, owner } from "./users";

const PHOTO = new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x80, 0x0a]);
const MINUTE = 60 * 1000;
const page = { path: "index.html", content: "<img src=photo.jpg>", contentType: "text/html" };
const files = (n: number, size = 1) => Array.from({ length: n }, (_, i) => ({ filename: `${i}.png`, size }));
const uploaded = (path: string, uploadId: string): PublishFile => ({
  path, content: { uploadId }, contentType: uploadContentType(path),
});

async function request(size = PHOTO.length, user: User = owner): Promise<string> {
  const result = await requestUploads(env.DB, user, [{ filename: "photo.jpg", size }]);
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.uploads[0]!.id;
}

const put = (id: string, bytes: Uint8Array = PHOTO, init: RequestInit = {}) =>
  exports.default.fetch(
    new Request(`https://usepostcard.app/upload/${id}`, {
      method: "PUT", body: bytes, headers: { "content-length": String(bytes.length) }, ...init,
    }),
  );

async function upload(bytes = PHOTO, user = owner): Promise<string> {
  const id = await request(bytes.length, user);
  expect((await put(id, bytes)).status).toBe(201);
  return id;
}

const create = (more: PublishFile[], user = owner, format = "html") =>
  publish(env, user, { title: "Test", format, files: [page, ...more] });

const hashOf = async (id: string) =>
  (await env.DB.prepare("SELECT hash FROM uploads WHERE id = ?").bind(id).first<{ hash: string | null }>())!.hash;

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM uploads").run();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("through MCP", () => {
  type Requested = { uploads: { filename: string; upload_id: string; upload_url: string; expires_at: string }[] };

  it("publishes a page with a photo from disk, then edits it with another", async () => {
    const client = await connect();
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
      return result.structuredContent;
    };
    const send = async () => {
      const { uploads } = (await call("request_upload", {
        files: [{ filename: "photo.jpg", size: PHOTO.length }],
      })) as Requested;
      const [one] = uploads;
      expect(one!.upload_url).toBe(`https://usepostcard.app/upload/${one!.upload_id}`);
      expect(Date.parse(one!.expires_at)).toBeGreaterThan(Date.now() + 14 * MINUTE);
      expect((await put(one!.upload_id)).status).toBe(201);
      return one!.upload_id;
    };

    const made = (await call("create", {
      title: "Photo",
      files: [{ path: "index.html", content: "<img src=photo.jpg>" }, { path: "photo.jpg", upload_id: await send() }],
    })) as { id: string; version: string };
    const row = await env.DB.prepare("SELECT content_id FROM artifacts WHERE id = ?")
      .bind(made.id)
      .first<{ content_id: string }>();
    const stored = async (version: string, path: string) => {
      const manifest = await (await env.FILES.get(manifestKey(row!.content_id, version)))!.json<Manifest>();
      const entry = manifest.files[path]!;
      const blob = await env.FILES.get(blobKey(row!.content_id, entry.hash));
      return { type: entry.contentType, size: entry.size, bytes: new Uint8Array(await blob!.arrayBuffer()) };
    };
    const photo = { type: "image/jpeg", size: PHOTO.length, bytes: PHOTO };
    expect(await stored(made.version, "photo.jpg")).toEqual(photo);

    const edited = (await call("edit", {
      id: made.id, base_version: made.version, files: [{ path: "two.jpg", upload_id: await send() }],
    })) as { version: string };
    expect(await stored(edited.version, "photo.jpg")).toEqual(photo);
    expect(await stored(edited.version, "two.jpg")).toEqual(photo);
  });

  it("needs exactly one of content and upload_id", async () => {
    const result = await (await connect()).callTool({
      name: "create",
      arguments: {
        title: "x", files: [{ path: "index.html" }, { path: "a.css", content: "", upload_id: "x" }],
      },
    });
    expect(result.isError).toBe(true);
    const text = JSON.stringify(result.content);
    expect(text).toMatch(/index\.html: needs content, or an upload_id/);
    expect(text).toMatch(/a\.css: has both content and upload_id/);
  });

  it("explains a refused request", async () => {
    const result = await (await connect()).callTool({
      name: "request_upload", arguments: { files: [{ filename: "a.md", size: 0 }] },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/a\.md: HTML and Markdown.*a\.md: size must be/);
  });
});

describe("requesting uploads", () => {
  it("is refused without can_create", async () => {
    expect(await requestUploads(env.DB, await newUser(), files(1))).toEqual({ ok: false, error: "cannot-create" });
  });

  it("lets an editor without can_create upload into the artifact they edit, and a viewer not", async () => {
    const made = await create([]);
    if (!made.ok) throw new Error(made.error);
    const [editor, viewer] = [await newUser(), await newUser()];
    await grant(made.artifactId, editor, "editor");
    await grant(made.artifactId, viewer);
    expect(await requestUploads(env.DB, viewer, files(1))).toEqual({ ok: false, error: "cannot-create" });

    const id = await upload(PHOTO, editor);
    const edited = await publish(env, editor, {
      artifactId: made.artifactId,
      baseVersionId: made.versionId,
      files: [uploaded("photo.jpg", id)],
    });
    expect(edited).toMatchObject({ ok: true });
  });

  it("limits the number of files and their sizes", async () => {
    expect(await requestUploads(env.DB, owner, files(MAX_UPLOADS_PER_CALL, MAX_FILE_BYTES))).toMatchObject({ ok: true });
    for (const bad of [files(0), files(MAX_UPLOADS_PER_CALL + 1), files(1, 0), files(1, 1.5), files(1, MAX_FILE_BYTES + 1)]) {
      expect(await requestUploads(env.DB, owner, bad)).toMatchObject({ ok: false, error: "invalid" });
    }
  });

  it("limits the bytes asked for per UTC day, for each account", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2030, 0, 2, 23) });
    const [user, other] = [await newUser({ canCreate: true }), await newUser({ canCreate: true })];
    const most = files(MAX_UPLOADS_PER_CALL, MAX_FILE_BYTES);
    const calls = MAX_UPLOAD_BYTES_PER_DAY / (MAX_UPLOADS_PER_CALL * MAX_FILE_BYTES);
    for (let i = 0; i < calls - 1; i++) expect(await requestUploads(env.DB, user, most)).toMatchObject({ ok: true });
    expect(await requestUploads(env.DB, user, files(MAX_UPLOADS_PER_CALL, MAX_FILE_BYTES - 1))).toMatchObject({ ok: true });

    const left = MAX_UPLOADS_PER_CALL;
    expect(await requestUploads(env.DB, user, files(1, left + 1))).toEqual({
      ok: false, error: "daily-limit", scope: "account", bytesLeft: left, resetsAt: Date.UTC(2030, 0, 3),
    });
    expect(await requestUploads(env.DB, user, files(1, left))).toMatchObject({ ok: true });
    expect(await requestUploads(env.DB, user, files(1))).toMatchObject({ ok: false, bytesLeft: 0 });
    expect(await requestUploads(env.DB, other, files(1))).toMatchObject({ ok: true });

    vi.setSystemTime(Date.UTC(2030, 0, 3));
    expect(await requestUploads(env.DB, user, files(1))).toMatchObject({ ok: true });
  });

  it("limits the bytes of all accounts together", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2031, 0, 2) });
    const most = files(MAX_UPLOADS_PER_CALL, MAX_FILE_BYTES);
    const total = MAX_UPLOADS_PER_CALL * MAX_FILE_BYTES;
    for (let used = 0; used < MAX_UPLOAD_BYTES_PER_DAY_OVERALL; ) {
      const user = await newUser({ canCreate: true });
      for (let mine = 0; mine < MAX_UPLOAD_BYTES_PER_DAY; mine += total, used += total) {
        expect(await requestUploads(env.DB, user, most)).toMatchObject({ ok: true });
      }
    }
    expect(await requestUploads(env.DB, await newUser({ canCreate: true }), files(1))).toMatchObject({
      ok: false, error: "daily-limit", scope: "everyone", bytesLeft: 0,
    });
  });
});

describe("sending a file", () => {
  it("stores it with its hash", async () => {
    const id = await upload();
    expect(await hashOf(id)).toBe(await sha256Hex(PHOTO));
    expect(new Uint8Array(await (await env.FILES.get(uploadKey(id)))!.arrayBuffer())).toEqual(PHOTO);
  });

  it("streams the body, hashing and storing it as it arrives", async () => {
    const id = await request();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of [PHOTO.slice(0, 2), PHOTO.slice(2, 5), PHOTO.slice(5)]) controller.enqueue(chunk);
        controller.close();
      },
    });
    const res = await put(id, PHOTO, { body: stream, headers: { "content-length": String(PHOTO.length) } });
    expect(res.status).toBe(201);
    expect(await hashOf(id)).toBe(await sha256Hex(PHOTO));
    expect(new Uint8Array(await (await env.FILES.get(uploadKey(id)))!.arrayBuffer())).toEqual(PHOTO);
  });

  it("refuses a stream whose Content-Length is the wrong size, before reading it", async () => {
    const id = await request();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(PHOTO);
        controller.close();
      },
    });
    const res = await put(id, PHOTO, { body: stream, headers: { "content-length": String(PHOTO.length + 1) } });
    expect(res.status).toBe(400);
    expect(await env.FILES.head(uploadKey(id))).toBeNull();
    expect(await hashOf(id)).toBeNull();
    expect((await put(id)).status).toBe(201);
  });

  it("refuses a used link, and keeps the first file", async () => {
    const id = await upload();
    const other = PHOTO.map((byte) => byte ^ 1);
    expect((await put(id, other)).status).toBe(409);
    // Even if D1 missed that the first file was sent.
    await env.DB.prepare("UPDATE uploads SET hash = NULL WHERE id = ?").bind(id).run();
    expect((await put(id, other)).status).toBe(409);
    expect(await hashOf(id)).toBeNull();
    expect(new Uint8Array(await (await env.FILES.get(uploadKey(id)))!.arrayBuffer())).toEqual(PHOTO);
    // The same file finishes it.
    expect((await put(id)).status).toBe(201);
    expect(await hashOf(id)).toBe(await sha256Hex(PHOTO));
  });

  it("refuses an expired link", async () => {
    const id = await request();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 15 * MINUTE });
    expect((await put(id)).status).toBe(410);
    expect(await env.FILES.head(uploadKey(id))).toBeNull();
  });

  it("refuses a wrong size, but the right file can still follow", async () => {
    const id = await request();
    expect((await put(id, PHOTO.slice(1))).status).toBe(400);
    expect((await put(id, new Uint8Array(PHOTO.length + 1))).status).toBe(400);
    expect(await env.FILES.head(uploadKey(id))).toBeNull();
    expect((await put(id)).status).toBe(201);
  });

  it("refuses unknown links, other methods, and a missing length", async () => {
    expect((await put(randomId())).status).toBe(404);
    expect((await put("nope/x")).status).toBe(404);
    const id = await request();
    const get = await put(id, PHOTO, { method: "GET", body: null });
    expect([get.status, get.headers.get("allow")]).toEqual([405, "PUT"]);
    // A stream made here has no known length, so it is sent in chunks.
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(PHOTO);
        controller.close();
      },
    });
    expect((await put(id, PHOTO, { body: stream, headers: {} })).status).toBe(411);
  });
});

describe("publishing uploads", () => {
  const issue = async (result: ReturnType<typeof create>) => {
    const refused = await result;
    if (refused.ok || refused.error !== "invalid") throw new Error(JSON.stringify(refused));
    return refused.issues.map(({ message }) => message).join("\n");
  };
  const artifacts = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM artifacts").first<{ n: number }>())!.n;

  it("refuses other people's uploads like ones that don't exist", async () => {
    const theirs = await upload(PHOTO, await newUser({ canCreate: true }));
    const unknown = randomId();
    const before = await artifacts();
    expect((await issue(create([uploaded("a.jpg", theirs)]))).replace(theirs, "ID")).toBe(
      (await issue(create([uploaded("a.jpg", unknown)]))).replace(unknown, "ID"),
    );
    expect(await artifacts()).toBe(before);
  });

  it("refuses files that weren't sent, or were deleted since", async () => {
    expect(await issue(create([uploaded("a.jpg", await request())]))).toMatch(/hasn't been sent/);
    const id = await upload();
    await env.FILES.delete(uploadKey(id));
    const before = await artifacts();
    expect(await issue(create([uploaded("a.jpg", id)]))).toMatch(/no longer stored/);
    expect(await artifacts()).toBe(before);
  });

  it("accepts an upload more than once, after its link has expired", async () => {
    const id = await upload();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + DAY_MS / 2 });
    expect(await create([uploaded("a.jpg", id), uploaded("b.jpg", id)])).toMatchObject({ ok: true });
    expect(await create([uploaded("a.jpg", id)])).toMatchObject({ ok: true });
  });

  it("refuses HTML and Markdown, whatever the upload was called", async () => {
    const id = await upload();
    for (const path of ["b.html", "b.HTM", "b.md"]) {
      expect(await issue(create([uploaded(path, id)]))).toMatch(/can't be uploaded/);
    }
  });

  it("limits the uploads per call, and counts them toward the version's size", async () => {
    const id = await upload();
    const many = (n: number) => Array.from({ length: n }, (_, i) => uploaded(`${i}.jpg`, id));
    expect(await create(many(MAX_UPLOADS_PER_CALL))).toMatchObject({ ok: true });
    expect(await issue(create(many(MAX_UPLOADS_PER_CALL + 1)))).toMatch(/21 uploaded files in one call/);

    const large = await upload(new Uint8Array(MAX_FILE_BYTES));
    const five = Array.from({ length: 5 }, (_, i) => uploaded(`${i}.mp4`, large));
    expect(await issue(create(five))).toMatch(/26214\d\d\d/);
    expect(await create(five.slice(1))).toMatchObject({ ok: true });
  });
});

it("uploadContentType knows Office files, and doesn't guess", () => {
  expect(uploadContentType("a/Report.DOCX")).toBe(
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  );
  expect(uploadContentType("a.css")).toBe("text/css; charset=utf-8");
  expect(uploadContentType("a.xyz")).toBe("application/octet-stream");
  expect(uploadContentType("a.constructor")).toBe("application/octet-stream");
});

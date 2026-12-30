import {
  CONTENT_CSP,
  blobKey,
  deletedKey,
  importTokenPrivateKey,
  manifestKey,
  signToken,
  type Manifest,
} from "@postcard/shared";
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";

const A = "humble-dolphin";
const B = "brave-otter";
const V1 = "v1v1v1v1v1v1v1v1v1v1";
const V2 = "v2v2v2v2v2v2v2v2v2v2";

let privateKey: CryptoKey;
const token = (contentId: string, versionId: string, ttl?: number) =>
  signToken(privateKey, contentId, versionId, ttl === undefined ? {} : { ttl });
const fetchUrl = (url: string, init?: RequestInit) => exports.default.fetch(url, init);

function expectSecurityHeaders(res: Response) {
  expect(res.headers.get("content-security-policy")).toBe(CONTENT_CSP);
  expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
}

async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Writes a version the way publish() does: blobs, then the manifest. */
async function putVersion(contentId: string, versionId: string, files: Record<string, [string, string]>) {
  const manifest: Manifest = { files: {} };
  for (const [path, [content, contentType]] of Object.entries(files)) {
    const hash = await sha256Hex(content);
    await env.FILES.put(blobKey(contentId, hash), content);
    manifest.files[path] = { hash, size: new TextEncoder().encode(content).byteLength, contentType };
  }
  await env.FILES.put(manifestKey(contentId, versionId), JSON.stringify(manifest));
}

beforeAll(async () => {
  privateKey = await importTokenPrivateKey(inject("tokenPrivateKey"));
  await putVersion(A, V1, {
    "index.html": ["<h1>A v1</h1>", "text/html; charset=utf-8"],
    "css/site.css": ["body{}", "text/css"],
    "docs/index.html": ["<p>docs</p>", "text/html; charset=utf-8"],
    "a b.txt": ["spaced", "text/plain"],
    "café.txt": ["unicode", "text/plain"],
    "data.txt": ["0123456789", "text/plain"],
  });
  await putVersion(A, V2, { "index.html": ["<h1>A v2</h1>", "text/html; charset=utf-8"] });
  await putVersion(B, V1, { "index.html": ["<h1>B secret</h1>", "text/html; charset=utf-8"] });
});

describe("serving files", () => {
  it("serves a file with its manifest content type and security headers", async () => {
    const res = await fetchUrl(`https://${A}.pointer.ink/t/${await token(A, V1)}/index.html`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<h1>A v1</h1>");
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("content-length")).toBe("13");
    expect(res.headers.get("cache-control")).toMatch(/^private, max-age=(3599|3600), immutable$/);
    expectSecurityHeaders(res);
  });

  it("serves nested paths and folder indexes", async () => {
    const t = await token(A, V1);
    const css = await fetchUrl(`https://${A}.pointer.ink/t/${t}/css/site.css`);
    expect(css.status).toBe(200);
    expect(css.headers.get("content-type")).toBe("text/css");
    expect(await (await fetchUrl(`https://${A}.pointer.ink/t/${t}/`)).text()).toBe("<h1>A v1</h1>");
    expect(await (await fetchUrl(`https://${A}.pointer.ink/t/${t}/docs/`)).text()).toBe("<p>docs</p>");
  });

  it("decodes percent-encoded paths", async () => {
    const t = await token(A, V1);
    expect(await (await fetchUrl(`https://${A}.pointer.ink/t/${t}/a%20b.txt`)).text()).toBe("spaced");
    expect(await (await fetchUrl(`https://${A}.pointer.ink/t/${t}/caf%C3%A9.txt`)).text()).toBe("unicode");
  });

  it("serves the version named in the token, not the latest", async () => {
    const v1 = await fetchUrl(`https://${A}.pointer.ink/t/${await token(A, V1)}/index.html`);
    const v2 = await fetchUrl(`https://${A}.pointer.ink/t/${await token(A, V2)}/index.html`);
    expect(await v1.text()).toBe("<h1>A v1</h1>");
    expect(await v2.text()).toBe("<h1>A v2</h1>");
    // V2 has no stylesheet.
    expect((await fetchUrl(`https://${A}.pointer.ink/t/${await token(A, V2)}/css/site.css`)).status).toBe(404);
  });

  it("caps caching at the token's remaining lifetime", async () => {
    const res = await fetchUrl(`https://${A}.pointer.ink/t/${await token(A, V1, 120)}/index.html`);
    expect(res.headers.get("cache-control")).toMatch(/^private, max-age=(119|120), immutable$/);
  });

  it("answers HEAD without a body", async () => {
    const res = await fetchUrl(`https://${A}.pointer.ink/t/${await token(A, V1)}/index.html`, { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
    expectSecurityHeaders(res);
  });

  it("supports byte ranges", async () => {
    const url = `https://${A}.pointer.ink/t/${await token(A, V1)}/data.txt`;
    const res = await fetchUrl(url, { headers: { range: "bytes=2-5" } });
    expect(res.status).toBe(206);
    expect(await res.text()).toBe("2345");
    expect(res.headers.get("content-range")).toBe("bytes 2-5/10");

    const suffix = await fetchUrl(url, { headers: { range: "bytes=-3" } });
    expect(suffix.status).toBe(206);
    expect(await suffix.text()).toBe("789");
    expect(suffix.headers.get("content-range")).toBe("bytes 7-9/10");
  });

  it("answers 304 to a matching If-None-Match", async () => {
    const url = `https://${A}.pointer.ink/t/${await token(A, V1)}/index.html`;
    const etag = (await fetchUrl(url)).headers.get("etag")!;
    const res = await fetchUrl(url, { headers: { "if-none-match": etag } });
    expect(res.status).toBe(304);
    expectSecurityHeaders(res);
  });
});

describe("refusing requests", () => {
  it("rejects a token for one artifact on another's hostname", async () => {
    const res = await fetchUrl(`https://${B}.pointer.ink/t/${await token(A, V1)}/index.html`);
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("wrong content");
    expectSecurityHeaders(res);
  });

  it("returns 404 for a version that doesn't exist", async () => {
    const res = await fetchUrl(`https://${A}.pointer.ink/t/${await token(A, "bogusversion")}/index.html`);
    expect(res.status).toBe(404);
  });

  it("rejects expired, altered, and malformed tokens with 403", async () => {
    const expired = await signToken(privateKey, A, V1, { now: Math.floor(Date.now() / 1000) - 7200 });
    const valid = await token(A, V1);
    const [body, sig] = valid.split(".") as [string, string];
    const altered = `${body}.${(sig[0] === "A" ? "B" : "A") + sig.slice(1)}`;
    for (const [t, reason] of [[expired, "expired"], [altered, "bad signature"], ["nodot", "malformed"]] as const) {
      const res = await fetchUrl(`https://${A}.pointer.ink/t/${t}/index.html`);
      expect(res.status, reason).toBe(403);
      expect(await res.text()).toContain(reason);
      expectSecurityHeaders(res);
    }
  });

  it("returns 404 with security headers for unknown and invalid paths", async () => {
    const t = await token(A, V1);
    const paths = [
      "missing.html",
      "css/",
      "lib/%2E%2E%2Findex.html",
      "%2E%2E/index.html",
      "css//site.css",
      "%25",
      "%E0%A4%A",
      "__proto__",
      "constructor",
      "hasOwnProperty",
    ];
    for (const path of paths) {
      const res = await fetchUrl(`https://${A}.pointer.ink/t/${t}/${path}`);
      expect(res.status, path).toBe(404);
      expectSecurityHeaders(res);
    }
  });

  it("returns 404 without a path after the token, or for hosts outside the content domain", async () => {
    const t = await token(A, V1);
    expect((await fetchUrl(`https://${A}.pointer.ink/t/${t}`)).status).toBe(404);
    expect((await fetchUrl(`https://${A}.example.com/t/${t}/index.html`)).status).toBe(404);
    expect((await fetchUrl(`https://pointer.ink/t/${t}/index.html`)).status).toBe(404);
    expect((await fetchUrl(`https://x.${A}.pointer.ink/t/${t}/index.html`)).status).toBe(404);
  });

  it("returns 500 with security headers when a manifest names a missing blob", async () => {
    const C = "cccccccccccccccccccc";
    const manifest: Manifest = { files: { "index.html": { hash: "0".repeat(64), size: 1, contentType: "text/html" } } };
    await env.FILES.put(manifestKey(C, V1), JSON.stringify(manifest));
    const res = await fetchUrl(`https://${C}.pointer.ink/t/${await token(C, V1)}/index.html`);
    expect(res.status).toBe(500);
    expectSecurityHeaders(res);
  });

  it("refuses writes on /t/", async () => {
    const res = await fetchUrl(`https://${A}.pointer.ink/t/${await token(A, V1)}/index.html`, { method: "POST", body: "x" });
    expect(res.status).toBe(405);
    expectSecurityHeaders(res);
  });
});

describe("deleted artifacts", () => {
  const html: [string, string] = ["<h1>x</h1>", "text/html"];
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("refuses an unexpired token, for every version and file", async () => {
    const name = "gone-heron";
    await putVersion(name, V1, { "index.html": html });
    await putVersion(name, V2, { "index.html": html });
    await env.FILES.put(deletedKey(name), "");
    for (const [version, path] of [[V1, "index.html"], [V2, ""], [V1, "missing.html"]] as const) {
      const res = await fetchUrl(`https://${name}.pointer.ink/t/${await token(name, version)}/${path}`);
      expect(res.status).toBe(410);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expectSecurityHeaders(res);
    }
    // Others are still served.
    expect((await fetchUrl(`https://${A}.pointer.ink/t/${await token(A, V1)}/`)).status).toBe(200);
  });

  it("stops serving within a minute of the marker, even while requests keep coming", async () => {
    const name = "late-heron";
    await putVersion(name, V1, { "index.html": html });
    const url = `https://${name}.pointer.ink/t/${await token(name, V1)}/index.html`;
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    const first = await fetchUrl(url);
    expect(first.status).toBe(200);
    const headers = { "if-none-match": first.headers.get("etag")! };

    await env.FILES.put(deletedKey(name), "");
    // Remembered. Being asked again must not extend the minute.
    clock.mockReturnValue(start + 59_000);
    expect((await fetchUrl(url)).status).toBe(200);
    clock.mockReturnValue(start + 60_000);
    expect((await fetchUrl(url)).status).toBe(410);
    expect((await fetchUrl(url, { headers })).status).toBe(410);
  });
});

describe("caching", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("serves a file again from the edge cache once R2 has read it", async () => {
    const name = "cached-heron";
    await putVersion(name, V1, { "index.html": ["<h1>cached</h1>", "text/html"] });
    const url = `https://${name}.pointer.ink/t/${await token(name, V1)}/index.html`;
    expect(await (await fetchUrl(url)).text()).toBe("<h1>cached</h1>");
    // Let the background cache writes finish, then take the blob away from R2.
    await new Promise((resolve) => setTimeout(resolve, 50));
    await env.FILES.delete(blobKey(name, await sha256Hex("<h1>cached</h1>")));
    const again = await fetchUrl(url);
    expect(again.status).toBe(200);
    expect(await again.text()).toBe("<h1>cached</h1>");
  });

  it("refuses a deleted artifact even when its file is cached", async () => {
    const name = "cached-gone-heron";
    await putVersion(name, V1, { "index.html": ["<h1>x</h1>", "text/html"] });
    const url = `https://${name}.pointer.ink/t/${await token(name, V1)}/index.html`;
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    expect((await fetchUrl(url)).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await env.FILES.put(deletedKey(name), "");
    clock.mockReturnValue(start + 60_000);
    expect((await fetchUrl(url)).status).toBe(410);
  });

  it("answers HEAD and a matching If-None-Match without reading the blob", async () => {
    const C = "dddddddddddddddddddd";
    const hash = "1".repeat(64);
    const manifest: Manifest = { files: { "index.html": { hash, size: 7, contentType: "text/html" } } };
    await env.FILES.put(manifestKey(C, V1), JSON.stringify(manifest));
    const url = `https://${C}.pointer.ink/t/${await token(C, V1)}/index.html`;
    const head = await fetchUrl(url, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("7");
    expect(head.headers.get("etag")).toBe(`"${hash}"`);
    const notModified = await fetchUrl(url, { headers: { "if-none-match": `W/"x", "${hash}"` } });
    expect(notModified.status).toBe(304);
  });

  it("serves the whole file when If-Range names another version of it", async () => {
    const url = `https://${A}.pointer.ink/t/${await token(A, V1)}/data.txt`;
    const res = await fetchUrl(url, { headers: { range: "bytes=2-5", "if-range": '"stale"' } });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("0123456789");
    const etag = res.headers.get("etag")!;
    const ranged = await fetchUrl(url, { headers: { range: "bytes=2-5", "if-range": etag } });
    expect(ranged.status).toBe(206);
    expect(await ranged.text()).toBe("2345");
  });
});

describe("service workers", () => {
  it("refuses a service worker script, but serves the same file to a page", async () => {
    const url = `https://${A}.pointer.ink/t/${await token(A, V1)}/data.txt`;
    const refused = await fetchUrl(url, { headers: { "service-worker": "script" } });
    expect(refused.status).toBe(403);
    expectSecurityHeaders(refused);
    expect((await fetchUrl(url)).status).toBe(200);
  });
});

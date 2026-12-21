import { CONTENT_CSP, signProtoToken } from "@shard/shared";
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

const KEY = "test-key";
const hour = () => Math.floor(Date.now() / 1000) + 3600;
const get = (url: string) => exports.default.fetch(url);

function expectSecurityHeaders(res: Response) {
  expect(res.headers.get("content-security-policy")).toBe(CONTENT_CSP);
  expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
}

describe("content Worker", () => {
  it("answers /health with security headers", async () => {
    const res = await get("https://abc.pointer.ink/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, service: "content" });
    expectSecurityHeaders(res);
  });

  it("returns 404 with security headers for unknown paths", async () => {
    const res = await get("https://abc.pointer.ink/index.html");
    expect(res.status).toBe(404);
    expectSecurityHeaders(res);
  });

  it("reads R2 locally", async () => {
    await env.FILES.put("c/test/blobs/abc", "<p>hi</p>");
    const object = await env.FILES.get("c/test/blobs/abc");
    expect(await object?.text()).toBe("<p>hi</p>");
  });

  it("has no D1 binding", () => {
    expect("DB" in env).toBe(false);
  });
});

describe("signed paths (ticket 3 prototype)", () => {
  beforeAll(async () => {
    await env.FILES.put("proto/index.html", "<h1>hi</h1>", { httpMetadata: { contentType: "text/html; charset=utf-8" } });
    await env.FILES.put("proto/lib/util.js", "export {}", { httpMetadata: { contentType: "text/javascript" } });
  });

  it("serves a file for a valid token on the matching host", async () => {
    const token = await signProtoToken(KEY, { c: "abc", v: "proto", exp: hour() });
    const res = await get(`https://abc.pointer.ink/t/${token}/index.html`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await res.text()).toBe("<h1>hi</h1>");
    expectSecurityHeaders(res);
  });

  it("serves nested paths", async () => {
    const token = await signProtoToken(KEY, { c: "abc", v: "proto", exp: hour() });
    const res = await get(`https://abc.pointer.ink/t/${token}/lib/util.js`);
    expect(res.status).toBe(200);
  });

  it("rejects a token for another artifact's hostname", async () => {
    const token = await signProtoToken(KEY, { c: "abc", v: "proto", exp: hour() });
    const res = await get(`https://xyz.pointer.ink/t/${token}/index.html`);
    expect(res.status).toBe(403);
    expectSecurityHeaders(res);
  });

  it("rejects an expired token", async () => {
    const token = await signProtoToken(KEY, { c: "abc", v: "proto", exp: Math.floor(Date.now() / 1000) - 1 });
    const res = await get(`https://abc.pointer.ink/t/${token}/index.html`);
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("expired");
  });

  it("rejects an altered token", async () => {
    const token = await signProtoToken(KEY, { c: "abc", v: "proto", exp: hour() });
    const [, sig] = token.split(".");
    const forged = btoa(JSON.stringify({ c: "abc", v: "proto", exp: hour() + 999 })).replace(/=+$/, "");
    const res = await get(`https://abc.pointer.ink/t/${forged}.${sig}/index.html`);
    expect(res.status).toBe(403);
  });

  it("rejects a token signed with another key", async () => {
    const token = await signProtoToken("other-key", { c: "abc", v: "proto", exp: hour() });
    const res = await get(`https://abc.pointer.ink/t/${token}/index.html`);
    expect(res.status).toBe(403);
  });

  it("refuses unsafe and unknown paths with 404", async () => {
    const token = await signProtoToken(KEY, { c: "abc", v: "proto", exp: hour() });
    // "lib/../x" never arrives as such: URL parsing resolves dot segments first.
    for (const path of ["missing.html", "lib/%2E%2E%2Findex.html", ".hidden", "lib//util.js", "a%20b.txt", ""]) {
      const res = await get(`https://abc.pointer.ink/t/${token}/${path}`);
      expect(res.status, path).toBe(404);
      expectSecurityHeaders(res);
    }
  });

  it("refuses hosts outside the content domain", async () => {
    const token = await signProtoToken(KEY, { c: "abc", v: "proto", exp: hour() });
    const res = await get(`https://abc.example.com/t/${token}/index.html`);
    expect(res.status).toBe(404);
  });

  it("refuses writes", async () => {
    const res = await exports.default.fetch("https://abc.pointer.ink/t/x/index.html", { method: "PUT", body: "x" });
    expect(res.status).toBe(405);
    expectSecurityHeaders(res);
  });
});

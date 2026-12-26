import { CONTENT_CSP } from "@postcard/shared";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const get = (url: string) => exports.default.fetch(url);

function expectSecurityHeaders(res: Response) {
  expect(res.headers.get("content-security-policy")).toBe(CONTENT_CSP);
  expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("x-robots-tag")).toBe("noindex");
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

  it("refuses writes", async () => {
    const res = await exports.default.fetch("https://abc.pointer.ink/t/x/index.html", { method: "PUT", body: "x" });
    expect(res.status).toBe(405);
    expectSecurityHeaders(res);
  });
});

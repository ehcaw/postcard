import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

describe("content Worker", () => {
  it("answers /health", async () => {
    const res = await exports.default.fetch("http://abc.pointer.test/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, service: "content" });
  });

  it("returns 404 for unknown paths", async () => {
    const res = await exports.default.fetch("http://abc.pointer.test/index.html");
    expect(res.status).toBe(404);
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

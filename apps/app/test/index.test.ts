import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

describe("app Worker", () => {
  it("answers /health", async () => {
    const res = await exports.default.fetch("http://postcard.test/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, service: "app" });
  });

  it("shows the front page to everyone, and lets search engines list it", async () => {
    const res = await exports.default.fetch("https://usepostcard.app/");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("x-robots-tag")).toBeNull();
    const html = await res.text();
    expect(html).toContain("https://usepostcard.app/mcp");
    const scripts = [...html.matchAll(/<script>([^]*?)<\/script>/g)].map((m) => m[1]!);
    expect(scripts).toHaveLength(1);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(scripts[0])));
    expect(res.headers.get("content-security-policy")).toContain(`script-src 'sha256-${btoa(String.fromCharCode(...digest))}'`);
  });

  it("returns 404 for unknown paths", async () => {
    const res = await exports.default.fetch("http://postcard.test/nope");
    expect(res.status).toBe(404);
  });

  it("writes and reads R2 locally", async () => {
    await env.FILES.put("c/test/blobs/abc", "hello", {
      httpMetadata: { contentType: "text/plain" },
    });
    const object = await env.FILES.get("c/test/blobs/abc");
    expect(await object?.text()).toBe("hello");
    expect(object?.httpMetadata?.contentType).toBe("text/plain");
  });

  it("queries D1 locally", async () => {
    await env.DB.exec("create table if not exists t (id text primary key, n integer)");
    await env.DB.prepare("insert into t (id, n) values (?, ?)").bind("a", 1).run();
    const row = await env.DB.prepare("select n from t where id = ?").bind("a").first<{ n: number }>();
    expect(row?.n).toBe(1);
  });
});

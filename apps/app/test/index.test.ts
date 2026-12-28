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

  it("serves the tab icon and link preview that its pages name", async () => {
    const html = await (await exports.default.fetch("https://usepostcard.app/")).text();
    const preview = /<meta property="og:image" content="([^"]+)">/.exec(html)![1]!;
    expect(preview).toBe("https://usepostcard.app/_brand/link-preview.png");
    const icons = [...html.matchAll(/<link rel="(?:icon|apple-touch-icon)"[^>]* href="([^"]+)">/g)].map((m) => m[1]!);
    expect(icons).toHaveLength(3);
    for (const path of [...icons, preview]) {
      const res = await exports.default.fetch(new URL(path, "https://usepostcard.app").href);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe(path.endsWith(".svg") ? "image/svg+xml" : "image/png");
      expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(100);
    }
  });

  it("describes the CLI to AuthKit, with its own address as the client ID", async () => {
    const url = "https://usepostcard.app/oauth/cli.json"; // Also in packages/cli/src/login.ts.
    const res = await exports.default.fetch(url);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ client_id: url, redirect_uris: ["http://127.0.0.1/callback"] });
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

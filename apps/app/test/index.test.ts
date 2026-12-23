import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { accessHeaders, mockAccessKeys } from "./access-login";

describe("app Worker", () => {
  it("answers /health", async () => {
    const res = await exports.default.fetch("http://shard.test/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, service: "app" });
  });

  it("returns 404 for unknown paths", async () => {
    const res = await exports.default.fetch("http://shard.test/nope");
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

describe("prototype wrapper /a/proto (ticket 3)", () => {
  beforeEach(() => {
    mockAccessKeys();
  });

  it("embeds a signed, sandboxed iframe on the artifact's subdomain", async () => {
    const res = await exports.default.fetch("https://shard.wache.dev/a/proto?c=abc&ttl=60", { headers: await accessHeaders() });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain("frame-src https://*.pointer.ink");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    const html = await res.text();
    const src = /<iframe src="([^"]+)" sandbox="([^"]+)"/.exec(html);
    expect(src?.[1]).toMatch(/^https:\/\/abc\.pointer\.ink\/p\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\/index\.html$/);
    expect(src?.[2]).toBe("allow-scripts allow-same-origin allow-forms allow-popups allow-downloads");
  });

  it("rejects content ids that aren't DNS-safe", async () => {
    const res = await exports.default.fetch("https://shard.wache.dev/a/proto?c=Bad.Host", { headers: await accessHeaders() });
    expect(res.status).toBe(400);
  });
});

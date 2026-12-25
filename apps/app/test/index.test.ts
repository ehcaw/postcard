import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

describe("app Worker", () => {
  it("answers /health", async () => {
    const res = await exports.default.fetch("http://postcard.test/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, service: "app" });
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

import { importTokenPublicKey, verifyToken } from "@postcard/shared";
import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { publish } from "../src/publish";
import { accessHeaders, accessJwt, mockAccessKeys, otherPair } from "./access-login";
import { owner } from "./users";

const open = (path: string, headers: Record<string, string>, method = "GET") =>
  exports.default.fetch(`https://usepostcard.app${path}`, { headers, method });

async function create(title = "My page") {
  const result = await publish(
    { DB: env.DB, FILES: env.FILES },
    owner,
    { title, format: "html", files: [{ path: "index.html", content: "<h1>hi</h1>", contentType: "text/html" }] },
  );
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result;
}

let keysFetch: ReturnType<typeof mockAccessKeys>;
beforeEach(() => {
  keysFetch = mockAccessKeys();
});

describe("wrapper page /a/<id>", () => {
  it("shows the live version in a sandboxed iframe with a valid token", async () => {
    const artifact = await create();
    const res = await open(`/a/${artifact.artifactId}`, await accessHeaders());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-security-policy")).toContain("frame-src https://*.pointer.ink blob: data:;");
    const html = await res.text();
    expect(html).toContain("<title>My page</title>");
    expect(html).toContain('name="viewport"');
    expect(html).toContain('sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"');

    const src = new URL(/<iframe src="([^"]+)"/.exec(html)![1]!);
    expect(src.hostname).toBe(`${artifact.contentId}.pointer.ink`);
    const [, t, token, file] = src.pathname.split("/");
    expect([t, file]).toEqual(["t", "index.html"]);
    const { kty, crv, x } = JSON.parse(env.TOKEN_PRIVATE_KEY);
    const publicKey = await importTokenPublicKey(JSON.stringify({ kty, crv, x }));
    expect(await verifyToken(publicKey, token!, artifact.contentId)).toMatchObject({
      ok: true,
      payload: { v: artifact.versionId },
    });
  });

  it("escapes the title", async () => {
    const { artifactId } = await create(`</title><script>alert("x")</script>`);
    const html = await (await open(`/a/${artifactId}`, await accessHeaders())).text();
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)");
  });

  it("returns the not-found page for unknown, malformed, and deleted artifacts", async () => {
    const { artifactId } = await create();
    await env.DB.prepare("UPDATE artifacts SET deleted_at = 1 WHERE id = ?").bind(artifactId).run();
    for (const path of ["/a", "/a/", "/a/nope", `/a/${"z".repeat(20)}`, `/a/${artifactId}`, `/a/${artifactId}/x`]) {
      const res = await open(path, await accessHeaders());
      expect(res.status, path).toBe(404);
      expect(await res.text()).toContain("Artifact not found");
    }
  });

  it("refuses writes", async () => {
    expect((await open("/a/x", { ...(await accessHeaders()), origin: "https://usepostcard.app" }, "POST")).status).toBe(405);
  });
});

describe("Access login check", () => {
  const now = Math.floor(Date.now() / 1000);

  it("refuses a request with no login, before looking anything up", async () => {
    const { artifactId } = await create();
    const res = await open(`/a/${artifactId}`, {});
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("My page");
    expect(keysFetch).not.toHaveBeenCalled();
  });

  it.each<[string, () => Promise<string>]>([
    ["garbage", async () => "a.b.c"],
    ["an expired login", () => accessJwt({ exp: now - 10 })],
    ["a login with no expiry", () => accessJwt({ exp: undefined })],
    ["a login that isn't valid yet", () => accessJwt({ nbf: now + 3600 })],
    ["another Access application", () => accessJwt({ aud: ["other"] })],
    ["another team", () => accessJwt({ iss: "https://evil.cloudflareaccess.com" })],
    ["another signing key", () => accessJwt({}, { key: otherPair.privateKey })],
    ["an unknown key ID", () => accessJwt({}, { header: { kid: "k2" } })],
    ["alg none", () => accessJwt({}, { header: { alg: "none" } })],
    ["altered claims", async () => {
      const [h, , s] = (await accessJwt()).split(".");
      const [, body] = (await accessJwt({ exp: now + 99999 })).split(".");
      return `${h}.${body}.${s}`;
    }],
  ])("refuses %s", async (_name, jwt) => {
    expect((await open("/a/x", { "cf-access-jwt-assertion": await jwt() })).status).toBe(403);
  });

  it("caches keys, and limits refetches for unknown key IDs", async () => {
    await open("/a/x", await accessHeaders());
    await open("/a/x", await accessHeaders());
    for (let i = 0; i < 3; i++) await open("/a/x", await accessHeaders({}, { header: { kid: `bad${i}` } }));
    expect(keysFetch).toHaveBeenCalledTimes(1);
  });

  it("fails closed when the keys can't be loaded", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    keysFetch.mockImplementation(async () => new Response("no", { status: 500 }));
    expect((await open("/a/x", await accessHeaders())).status).toBe(503);
  });
});

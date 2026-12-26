import { importTokenPublicKey, verifyToken } from "@postcard/shared";
import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { publish } from "../src/publish";
import { startSession } from "../src/sessions";
import { accessHeaders, accessJwt, mockAccessKeys, otherPair } from "./access-login";
import { grant, newUser, owner } from "./users";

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

  it("has a strict policy, and fonts that load without signing in", async () => {
    const res = await open("/a/nope", {});
    expect(res.headers.get("content-security-policy")).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; frame-src https://*.pointer.ink blob: data:; " +
        "base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    );
    // Every URL in the page's CSS, so a renamed font in the theme is noticed here.
    const urls = [...(await res.text()).matchAll(/url\("([^"]+)"\)/g)].map((m) => m[1]!);
    expect(urls.sort()).toEqual([
      "/_theme/aileron-italic.woff2", "/_theme/aileron-regular.woff2", "/_theme/aileron-semibold.woff2",
      "/_theme/aileron-semibolditalic.woff2", "/_theme/paper-mono.woff2",
    ]);
    for (const url of urls) {
      const font = await open(url, {});
      expect(font.headers.get("content-type")).toBe("font/woff2");
      expect(new TextDecoder().decode((await font.arrayBuffer()).slice(0, 4))).toBe("wOF2");
    }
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

describe("visibility", () => {
  const setVisibility = (id: string, visibility: string) =>
    env.DB.prepare("UPDATE artifacts SET visibility = ? WHERE id = ?").bind(visibility, id).run();
  const signedIn = async (user: { id: string }) => ({
    cookie: (await startSession(env.DB, user.id, "session_x")).split(";")[0]!,
  });
  /** Everything a visitor can see, without the ID they asked for. */
  const seen = async (id: string, headers: Record<string, string>) => {
    const res = await open(`/a/${id}`, headers);
    return { status: res.status, headers: [...res.headers], body: (await res.text()).replaceAll(id, "ID") };
  };

  it.each<[string, () => Promise<Record<string, string>>, number]>([
    ["signed out", async () => ({}), 403],
    ["signed in without access", async () => signedIn(await newUser()), 404],
  ])("hides whether a private artifact exists: %s", async (_name, login, status) => {
    const headers = await login();
    const missing = await seen("z".repeat(20), headers);
    expect(missing.status).toBe(status);
    expect(missing.headers).toContainEqual(["x-robots-tag", "noindex"]);

    const [secret, deleted, deletedPublic, empty] = [await create(), await create(), await create(), await create()];
    await setVisibility(deletedPublic.artifactId, "public");
    await env.DB.prepare("UPDATE artifacts SET deleted_at = 1 WHERE id IN (?, ?)")
      .bind(deleted.artifactId, deletedPublic.artifactId).run();
    await setVisibility(empty.artifactId, "public");
    await env.DB.prepare("UPDATE artifacts SET current_version_id = NULL WHERE id = ?").bind(empty.artifactId).run();
    for (const { artifactId } of [secret, deleted, deletedPublic, empty]) {
      expect(await seen(artifactId, headers)).toEqual(missing);
    }

    // A malformed ID differs only in having no way back to it after signing in.
    const malformed = await seen("nope", headers);
    expect({ ...malformed, body: "" }).toEqual({ ...missing, body: "" });
    expect(malformed.body).not.toContain("return_to");
  });

  it.each(["unlisted", "public"])("opens %s artifacts signed out", async (visibility) => {
    const { artifactId } = await create();
    await setVisibility(artifactId, visibility);
    const res = await open(`/a/${artifactId}`, {});
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<iframe");
    expect(html).not.toContain("<form");
  });

  it("keeps all but public artifacts out of search engines", async () => {
    const { artifactId } = await create();
    for (const [visibility, robots] of [["private", "noindex"], ["unlisted", "noindex"], ["public", null]] as const) {
      await setVisibility(artifactId, visibility);
      const res = await open(`/a/${artifactId}`, await signedIn(owner));
      expect(res.status).toBe(200);
      expect(res.headers.get("x-robots-tag"), visibility).toBe(robots);
    }
  });

  it("shows the account and a way to sign out", async () => {
    const { artifactId } = await create();
    const user = await newUser();
    await grant(artifactId, user);
    const html = await (await open(`/a/${artifactId}`, await signedIn(user))).text();
    expect(html).toContain("<iframe");
    expect(html).toContain(`${user.id}@example.com`);
    expect(html).toContain('<form method="post" action="/auth/logout">');
  });

  it("never opens a private artifact when a lookup fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { artifactId } = await create();
    const headers = await signedIn(await newUser());
    vi.spyOn(env.DB, "prepare").mockImplementation(() => {
      throw new Error("D1 is down");
    });
    const { handleArtifactRoute } = await import("../src/wrapper");
    const url = new URL(`https://usepostcard.app/a/${artifactId}`);
    const res = await handleArtifactRoute(new Request(url, { headers }), url, env);
    vi.restoreAllMocks();
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("<iframe");
  });
});

describe("Access login check", () => {
  const now = Math.floor(Date.now() / 1000);

  it("refuses a private artifact with no login", async () => {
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

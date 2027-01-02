import { importTokenPublicKey, verifyToken } from "@postcard/shared";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { publish } from "../src/publish";
import { signJwt } from "./jwt";
import { grant, newUser, owner, signedIn } from "./users";

const open = (path: string, headers: Record<string, string>, method = "GET") =>
  exports.default.fetch(`https://usepostcard.app${path}`, { headers, method });

async function create(title = "My page", format = "html") {
  const result = await publish(
    { DB: env.DB, FILES: env.FILES },
    owner,
    {
      title,
      format,
      files: [{ path: format === "html" ? "index.html" : "index.md", content: "<h1>hi</h1>", contentType: "text/plain" }],
    },
  );
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result;
}

describe("wrapper page /a/<id>", () => {
  it("gives slideshows and animations the arrow keys, but leaves the focus alone for other formats", async () => {
    for (const [format, focused] of [["slides", true], ["animation", true], ["markdown", false], ["html", false]] as const) {
      const { artifactId } = await create("T", format);
      const html = await (await open(`/a/${artifactId}`, await signedIn(owner))).text();
      expect(/<iframe [^>]* allow="focus-without-user-activation" autofocus>/.test(html), format).toBe(focused);
    }
  });

  it("shows the live version in a sandboxed iframe with a valid token", async () => {
    const artifact = await create();
    const res = await open(`/a/${artifact.artifactId}`, await signedIn(owner));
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
      "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self'; frame-src https://*.pointer.ink blob: data:; " +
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

  it("allows only its own script", async () => {
    const { artifactId } = await create();
    const res = await open(`/a/${artifactId}`, await signedIn(owner));
    const scripts = [...(await res.text()).matchAll(/<script>([^]*?)<\/script>/g)].map((m) => m[1]!);
    expect(scripts).toHaveLength(1);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(scripts[0])));
    const hash = btoa(String.fromCharCode(...digest));
    expect(res.headers.get("content-security-policy")).toContain(`; script-src 'sha256-${hash}';`.slice(1));
  });

  it("opens in the chosen mode, and ignores anything else in the cookie", async () => {
    const { artifactId } = await create();
    for (const [value, mode] of [["dark", "dark"], ["light", "light"], ["", null], [`"><script>`, null]] as const) {
      const headers = await signedIn(owner);
      const html = await (await open(`/a/${artifactId}`, { ...headers, cookie: `${headers.cookie}; __Host-theme=${value}` })).text();
      expect(html).toContain(mode ? `<html lang="en" data-theme="${mode}">` : `<html lang="en">`);
      expect(/<iframe [^>]* name="([^"]*)"/.exec(html)?.[1]).toBe(mode ? `theme-${mode}` : undefined);
    }
  });

  it("passes the page's hash on to an animation's iframe", async () => {
    const animation = await create("Animation", "animation");
    const animationHtml = await (await open(`/a/${animation.artifactId}`, await signedIn(owner))).text();
    expect(animationHtml).toContain("location.hash");
    // Later changes navigate the frame without a history entry or a reload.
    expect(animationHtml).toContain("contentWindow.location.replace(next)");
    expect(animationHtml).toContain('location.hash || "#"');
    const page = await create();
    const pageHtml = await (await open(`/a/${page.artifactId}`, await signedIn(owner))).text();
    expect(pageHtml).not.toContain("location.hash");
  });

  it("shows the logo, linked to the dashboard for the creator", async () => {
    const { artifactId } = await create();
    const html = await (await open(`/a/${artifactId}`, await signedIn(owner))).text();
    expect(html).toMatch(/<header><a class="logo" href="\/dashboard" aria-label="Your artifacts"[^>]*><svg [^]*?<\/svg><\/a><h1>/);
  });

  it("escapes the title", async () => {
    const { artifactId } = await create(`</title><script>alert("x")</script>`);
    const html = await (await open(`/a/${artifactId}`, await signedIn(owner))).text();
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)");
  });

  it("returns the not-found page for unknown, malformed, and deleted artifacts", async () => {
    const { artifactId } = await create();
    await env.DB.prepare("UPDATE artifacts SET deleted_at = 1 WHERE id = ?").bind(artifactId).run();
    for (const path of ["/a", "/a/", "/a/nope", `/a/${"z".repeat(20)}`, `/a/${artifactId}`, `/a/${artifactId}/x`]) {
      const res = await open(path, await signedIn(owner));
      expect(res.status, path).toBe(404);
      expect(await res.text()).toContain("Artifact not found");
    }
  });

  it("refuses writes", async () => {
    expect((await open("/a/x", { ...(await signedIn(owner)), origin: "https://usepostcard.app" }, "POST")).status).toBe(405);
  });
});

describe("visibility", () => {
  const setVisibility = (id: string, visibility: string) =>
    env.DB.prepare("UPDATE artifacts SET visibility = ? WHERE id = ?").bind(visibility, id).run();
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

  it("ignores a Cloudflare Access login", async () => {
    const { artifactId } = await create();
    const jwt = await signJwt({ iss: "https://team.cloudflareaccess.com", aud: ["x"], exp: Date.now() });
    const res = await open(`/a/${artifactId}`, { "cf-access-jwt-assertion": jwt, cookie: `CF_Authorization=${jwt}` });
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("My page");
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

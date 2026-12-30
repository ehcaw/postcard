import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { canDraw, cardPng, cardSvg, versionLine, wrap } from "../src/og";
import { publish } from "../src/publish";
import { owner, signedIn } from "./users";

const open = (path: string, headers: Record<string, string> = {}, method = "GET") =>
  exports.default.fetch(`https://usepostcard.app${path}`, { headers, method });

async function create(title = "Launch checklist", visibility = "public") {
  const result = await publish({ DB: env.DB, FILES: env.FILES }, owner, {
    title,
    format: "markdown",
    files: [{ path: "index.md", content: "# Hi", contentType: "text/plain" }],
  });
  if (!result.ok) throw new Error(JSON.stringify(result));
  await env.DB.prepare("UPDATE artifacts SET visibility = ? WHERE id = ?").bind(visibility, result.artifactId).run();
  return result;
}

const ogTag = (html: string, property: string) =>
  new RegExp(`<meta property="${property}" content="([^"]*)">`).exec(html)?.[1];

describe("wrap", () => {
  it("keeps short text on one line", () => {
    expect(wrap("Launch checklist", 68, 620, 3)).toEqual(["Launch checklist"]);
  });

  it("ends with an ellipsis after whole words when the text doesn't fit", () => {
    const lines = wrap("one two three four five six seven eight nine ten eleven twelve thirteen", 68, 400, 2);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/^[a-z ]+[a-z]…$/);
    expect("one two three four five six seven eight nine ten eleven twelve thirteen").toContain(lines.join(" ").replace("…", ""));
  });

  it("breaks a word that is too long for a line", () => {
    const lines = wrap("x".repeat(80), 68, 620, 3);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join("").replace("…", "")).toMatch(/^x+$/);
  });
});

describe("the picture", () => {
  it("can draw Latin titles only", () => {
    expect(canDraw("Café “menu” — 2026…")).toBe(true);
    expect(canDraw("会议记录")).toBe(false);
  });

  it("escapes the title", () => {
    const svg = cardSvg({ title: `<script>&"`, format: "html", meta: "Version 1" });
    expect(svg).toContain("&lt;script&gt;&amp;&quot;");
    expect(svg).not.toContain("<script>");
  });

  it("is a 1200 by 630 PNG", async () => {
    const png = await cardPng({ title: "Launch checklist", format: "sheet", meta: "Version 3" });
    const view = new DataView(png.buffer, png.byteOffset);
    expect([...png.slice(1, 4)].map((c) => String.fromCharCode(c)).join("")).toBe("PNG");
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([1200, 630]);
  });

  it("dates versions in UTC", () => {
    expect(versionLine(7, Date.UTC(2026, 11, 28, 23, 59))).toBe("Version 7 · Updated Dec 28, 2026");
  });
});

describe("/_og/<id>/<version id>.png", () => {
  it("is linked from public and unlisted artifacts, which crawlers can open signed out", async () => {
    for (const visibility of ["public", "unlisted"]) {
      const { artifactId, versionId } = await create("Launch checklist", visibility);
      const html = await (await open(`/a/${artifactId}`)).text();
      const image = ogTag(html, "og:image");
      expect(image, visibility).toBe(`https://usepostcard.app/_og/${artifactId}/${versionId}.png`);
      expect(ogTag(html, "og:title")).toBe("Launch checklist");
      expect(ogTag(html, "og:description")).toMatch(/^Document · Version 1 · Updated /);
      expect(ogTag(html, "og:image:alt")).toBe("Document: Launch checklist");

      const res = await open(new URL(image!).pathname);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/png");
      expect(res.headers.get("cache-control")).toBe("public, max-age=86400");
      expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(1000);
    }
  });

  it("is not linked from a private artifact, and refuses to draw one", async () => {
    const { artifactId, versionId } = await create("Secret plans", "private");
    const html = await (await open(`/a/${artifactId}`, await signedIn(owner))).text();
    expect(html).not.toContain("og:image");
    expect((await open(`/_og/${artifactId}/${versionId}.png`)).status).toBe(404);
  });

  it("stops answering once the artifact is made private, even after it was drawn", async () => {
    const { artifactId, versionId } = await create("Soon private");
    expect((await open(`/_og/${artifactId}/${versionId}.png`)).status).toBe(200);
    await env.DB.prepare("UPDATE artifacts SET visibility = 'private' WHERE id = ?").bind(artifactId).run();
    expect((await open(`/_og/${artifactId}/${versionId}.png`)).status).toBe(404);
  });

  it("draws only the live version", async () => {
    const { artifactId } = await create();
    expect((await open(`/_og/${artifactId}/v_not_live.png`)).status).toBe(404);
    expect((await open(`/_og/nope/nope.png`)).status).toBe(404);
  });

  it("uses our own picture for a title the font can't draw", async () => {
    const { artifactId } = await create("会议记录");
    const html = await (await open(`/a/${artifactId}`)).text();
    expect(ogTag(html, "og:image")).toBe("https://usepostcard.app/_brand/link-preview.png");
  });
});

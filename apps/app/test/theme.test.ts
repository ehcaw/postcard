import { MAX_FILES_PER_CREATE, blobKey, manifestKey, type Manifest } from "@postcard/shared";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { linkTheme, THEME_PATHS } from "../src/theme";
import css from "../src/theme/theme.css";
import { findWarnings, MAX_WARNINGS } from "../src/warnings";
import { connect } from "./mcp-client";

const FONTS = [
  "aileron-italic.woff2", "aileron-regular.woff2", "aileron-semibold.woff2", "aileron-semibolditalic.woff2",
  "paper-mono.woff2",
];
const LINK = `<script src="_theme/theme.js"></script>
<link rel="stylesheet" href="_theme/theme.css">`;
const VIEWPORT = `<meta name="viewport" content="width=device-width, initial-scale=1">`;

type Result = {
  isError?: boolean;
  content: { text: string }[];
  structuredContent?: { id: string; version: string; warnings: string[] };
};

async function create(args: Record<string, unknown>): Promise<Result> {
  const client = await connect();
  return (await client.callTool({ name: "create", arguments: { title: "x", ...args } })) as Result;
}

async function published(result: Result) {
  const { id, version } = result.structuredContent!;
  const row = await env.DB.prepare("SELECT content_id FROM artifacts WHERE id = ?").bind(id).first<{ content_id: string }>();
  const { files } = await (await env.FILES.get(manifestKey(row!.content_id, version)))!.json<Manifest>();
  const body = async (path: string) => (await env.FILES.get(blobKey(row!.content_id, files[path]!.hash)))!;
  return { files, body };
}

describe("theme", () => {
  it("is copied into the version and linked by default", async () => {
    const { files, body } = await published(await create({ files: [{ path: "index.html", content: "<h1>hi</h1>" }] }));
    expect(Object.keys(files).sort()).toEqual([
      ...FONTS.map((name) => `_theme/${name}`), "_theme/fonts-license.txt", "_theme/theme.css", "_theme/theme.js", "index.html",
    ].sort());
    expect(await (await body("index.html")).text()).toContain(LINK);
    expect(await (await body("_theme/theme.css")).text()).toBe(css);
    for (const name of FONTS) {
      const font = new Uint8Array(await (await body(`_theme/${name}`)).arrayBuffer());
      expect(new TextDecoder().decode(font.slice(0, 4))).toBe("wOF2");
      expect(files[`_theme/${name}`]!.contentType).toBe("font/woff2");
    }
  });

  it("adds the animation player's files, without counting them toward a limit", async () => {
    const input = [
      { path: "index.md", content: "<!-- 1s -->\n# Hi" },
      ...Array.from({ length: MAX_FILES_PER_CREATE - 1 }, (_, i) => ({ path: `f${i}.txt`, content: "x" })),
    ];
    const result = await published(await create({ format: "animation", files: input }));
    expect(result.files["_theme/animation.css"]!.contentType).toBe("text/css; charset=utf-8");
    expect(result.files["_theme/animation.js"]!.contentType).toBe("text/javascript; charset=utf-8");
    const js = await (await result.body("_theme/animation.js")).text();
    expect(js).toContain("DOMContentLoaded");
    expect(js).toContain("setTimeout(refreshAnimations, 0)");
    expect(js).toContain('addEventListener("hashchange", applyHash)');
    expect(THEME_PATHS.has("_theme/animation.css")).toBe(true);
    expect(THEME_PATHS.has("_theme/animation.js")).toBe(true);
  });

  it("leaves the page alone with theme none", async () => {
    const { files, body } = await published(
      await create({ theme: "none", files: [{ path: "index.html", content: "<h1>hi</h1>" }] }),
    );
    expect(Object.keys(files)).toEqual(["index.html"]);
    expect(await (await body("index.html")).text()).toBe("<h1>hi</h1>");
  });

  it("keeps its folder to itself", async () => {
    const files = [{ path: "index.html", content: "" }, { path: "_theme/theme.css", content: "" }];
    const result = await create({ files });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/_theme\/theme\.css: _theme\/ is reserved/);
  });

  it("only refers to files and variables that exist", () => {
    const urls = [...css.matchAll(/url\("(?!data:)([^"]+)"\)/g)].map((m) => m[1]);
    expect(urls.sort()).toEqual(FONTS);
    const defined = new Set([...css.matchAll(/(--s-[a-z-]+):/g)].map((m) => m[1]));
    defined.add("--s-col"); // Set by the page. The theme has a fallback.
    for (const [, name] of css.matchAll(/var\((--s-[a-z-]+)/g)) expect(defined).toContain(name);
  });
});

describe("linkTheme", () => {
  it("goes first in <head>, so the page's own styles win", () => {
    const source = `<!-- a <head> --><!DOCTYPE html>\n<html lang="en" data-x="a>b">\n<head>\n${VIEWPORT}<style>h1{}</style></head><header>x</header>`;
    expect(linkTheme("index.html", source)).toBe(source.replace("<head>\n", `<head>\n${LINK}\n`).replace(`a ${"<head>"}\n${LINK}\n`, "a <head>"));
  });

  it("adds a doctype and viewport if they are missing", () => {
    expect(linkTheme("index.html", "\ufeff<h1>hi</h1>")).toBe(`<!doctype html>\n${VIEWPORT}\n${LINK}\n<h1>hi</h1>`);
  });

  it("doesn't mistake <header> for <head>", () => {
    expect(linkTheme("index.html", "<!doctype html><header>x</header>")).toBe(
      `<!doctype html>\n${VIEWPORT}\n${LINK}\n<header>x</header>`,
    );
  });

  it("adds only the script to a page from before there was one", () => {
    const old = LINK.split("\n")[1]!;
    const page = `<!doctype html>\n${VIEWPORT}\n${old}\n<p>x`;
    const linked = linkTheme("index.html", page);
    expect(linked.split("_theme/theme.css")).toHaveLength(2);
    expect(linked).toContain(`<script src="_theme/theme.js"></script>`);
    expect(linkTheme("index.html", linked)).toBe(linked);
  });

  it("uses a relative link from subfolders, and skips fragments", () => {
    expect(linkTheme("a/b/page.html", "<!doctype html><p>x")).toContain(`href="../../_theme/theme.css"`);
    expect(linkTheme("parts/menu.html", "<li>x</li>")).toBe("<li>x</li>");
  });

  it("is quick on a large page", () => {
    const started = performance.now();
    linkTheme("index.html", "<!--".repeat(250_000));
    linkTheme("index.html", `<html ${"a='".repeat(300_000)}`);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("warnings", () => {
  const warn = (content: string, path = "index.html") => findWarnings([{ path, content }]);

  it("are returned by create, naming the CDN's URL", async () => {
    const url = "https://cdn.jsdelivr.net/npm/chart.js";
    const result = await create({ files: [{ path: "index.html", content: `<script src="${url}"></script>` }] });
    expect(result.structuredContent!.warnings).toEqual([expect.stringContaining(`index.html: ${url} is blocked`)]);
  });

  it.each<[string, string, string]>([
    ["a stylesheet", `<link rel="stylesheet" href="https://x.test/a.css">`, "https://x.test/a.css is blocked"],
    ["a protocol-relative image", `<img src="//x.test/a.png">`, "//x.test/a.png is blocked"],
    ["srcset", `<img srcset="a.png 1x, https://x.test/2.png 2x">`, "https://x.test/2.png is blocked"],
    ["an inline style", `<p style="background:url(&quot;https://x.test/b.png&quot;)">`, "https://x.test/b.png is blocked"],
    ["a CSS import", `<style>@import url('https://x.test/f?family=A');</style>`, "https://x.test/f?family=A is blocked"],
    ["fetch", `<script>const r = await fetch("https://x.test/api")</script>`, "https://x.test/api is blocked"],
    ["a module import", `<script type="module">import {a} from 'https://x.test/m.js'</script>`, "https://x.test/m.js is blocked"],
    ["an import map", `<script type="importmap">{"imports":{"three":"https://x.test/three.js"}}</script>`, "https://x.test/three.js is blocked"],
    ["a root-relative script", `<script src="/app.js"></script>`, "/app.js won't work"],
    ["a root-relative link", `<a href="/about.html">x</a>`, "/about.html won't work"],
    ["a root-relative fetch", `<script>fetch('/data.json')</script>`, "/data.json won't work"],
    ["an attribute without quotes", `<img src=//x.test/a.png>`, "//x.test/a.png is blocked"],
    ["an attribute that starts with a space", `<a href = " /about.html">x</a>`, "/about.html won't work"],
    ["a link in the same tab", `<a href="https://x.test">x</a>`, "the link to https://x.test won't open"],
  ])("find %s", async (_name, html, expected) => {
    expect(await warn(html)).toEqual([expect.stringContaining(`index.html: ${expected}`)]);
  });

  it("find URLs in CSS, JS and SVG files", async () => {
    expect(await warn(`@import "https://x.test/a.css";`, "a.css")).toHaveLength(1);
    expect(await warn(`a{background:url(/img/a.svg)}`, "a.css")).toHaveLength(1);
    expect(await warn(`import "https://x.test/a.js"`, "a.js")).toHaveLength(1);
    expect(await warn(`<svg><image href="https://x.test/a.png"/></svg>`, "a.svg")).toHaveLength(1);
  });

  it.each<[string, string, string?]>([
    ["relative paths", `<link rel="stylesheet" href="css/a.css"><script src="./a.js"></script><img src="data:image/png;base64,//8A">`],
    ["links in a new tab", `<a href="https://x.test" target="_blank">x</a><a href="#top">y</a><a href="mailto:a@x.test">z</a>`],
    ["URLs in text", `<p>See https://x.test and /etc/hosts</p><pre>&lt;script src="https://x.test"&gt;</pre>`],
    ["SVG namespaces", `<svg xmlns="http://www.w3.org/2000/svg"></svg><script>document.createElementNS("http://www.w3.org/2000/svg","g")</script>`],
    ["HTML comments", `<!-- <script src="https://x.test/a.js"></script> -->`],
    ["metadata", `<link rel="canonical" href="https://x.test"><script type="application/ld+json">{"@context":"https://schema.org"}</script>`],
    ["CSS comments and namespaces", `@namespace url(http://www.w3.org/1999/xhtml); /* url(https://x.test) */`, "a.css"],
    ["links kept as data", `const links = [{ href: "https://x.test" }]; const half = a / b / c;`, "a.js"],
    ["the theme's own CSS", css, "theme.css"],
  ])("don't mention %s", async (_name, content, path) => {
    expect(await warn(content, path)).toEqual([]);
  });

  it("are quick to look for in a large page", async () => {
    const started = performance.now();
    await warn(`=${" ".repeat(500_000)}x`);
    await warn("= '".repeat(150_000));
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("are listed once, and capped", async () => {
    const tag = (n: number) => `<img src="https://x.test/${n}.png">`;
    expect(await warn(tag(1) + tag(1))).toHaveLength(1);
    const many = await warn(Array.from({ length: MAX_WARNINGS + 5 }, (_, n) => tag(n)).join(""));
    expect(many).toHaveLength(MAX_WARNINGS + 1);
    expect(many.at(-1)).toBe("and 5 more like these");
  });
});

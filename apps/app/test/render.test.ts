import { MAX_FILES_PER_CREATE, MAX_MARKDOWN_BYTES_PER_CALL, blobKey, manifestKey, type Manifest } from "@postcard/shared";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { publish, type PublishFile, type PublishResult } from "../src/publish";
import { renderFiles, type Format } from "../src/render";
import { rollback } from "../src/versions";
import { connect } from "./mcp-client";
import { owner } from "./users";

const storage = { DB: env.DB, FILES: env.FILES };
type Ok = Extract<PublishResult, { ok: true }>;

const md = (path: string, content: string): PublishFile => ({ path, content, contentType: "text/markdown; charset=utf-8" });

function render(source: string, path = "index.md", format: Format = "markdown"): string {
  const issues: { message: string }[] = [];
  const [page] = renderFiles(format, [{ path, bytes: new TextEncoder().encode(source) }], issues);
  expect(issues).toEqual([]);
  return page!.content;
}

function expectOk(result: PublishResult): Ok {
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result;
}

function messages(result: PublishResult): string {
  if (result.ok || result.error !== "invalid") throw new Error(`expected issues: ${JSON.stringify(result)}`);
  return result.issues.map(({ path, message }) => `${path}: ${message}`).join("\n");
}

const create = (files: PublishFile[], format = "markdown") => publish(storage, owner, { title: "T", format, files });
const edit = (base: Ok, changes: { edits?: { path: string; oldText: string; newText: string }[]; files?: PublishFile[]; deletePaths?: string[] }) =>
  publish(storage, owner, { artifactId: base.artifactId, baseVersionId: base.versionId, ...changes });

async function filesOf({ contentId, versionId }: Ok) {
  const { files: manifest } = await (await env.FILES.get(manifestKey(contentId, versionId)))!.json<Manifest>();
  return {
    manifest,
    paths: Object.keys(manifest).sort(),
    text: async (path: string) => (await env.FILES.get(blobKey(contentId, manifest[path]!.hash)))!.text(),
  };
}

describe("rendering Markdown", () => {
  it("makes a whole page, with the theme and a title", () => {
    const page = render("\ufeff# Hello *big* & small\n\nText");
    expect(page).toMatch(/^<!doctype html>/);
    expect(page).toContain(`<link rel="stylesheet" href="_theme/theme.css">`);
    expect(page).toContain("<title>Hello big &amp; small</title>");
    expect(page).toContain(`<h1 id="hello-big--small">Hello <em>big</em> &amp; small</h1>`);
    expect(render("Text", "a/b/c<d.md")).toContain(`href="../../_theme/theme.css"`);
    expect(render("Text", "a/b/c<d.md")).toContain("<title>a/b/c&lt;d.md</title>");
  });

  it("gives every heading its own ID", () => {
    const ids = [...render("# A\n# A\n# A-1\n# A\n# Été 2\n# !").matchAll(/<h1(?: id="([^"]*)")?>/g)].map((m) => m[1]);
    expect(ids).toEqual(["a", "a-1", "a-1-1", "a-2", "été-2", undefined]);
  });

  it("opens external links in a new tab, and points links to .md files at their pages", () => {
    const page = render("[a](https://x.test/y.md) [b](docs/b.md#part) [c](c.md?x) [d](#d) [e](mailto:e.md) [f](f.mdx) <https://g.test>");
    expect(page).toContain(`<a target="_blank" rel="noopener" href="https://x.test/y.md">a</a>`);
    expect(page).toContain(`<a href="docs/b.html#part">b</a>`);
    expect(page).toContain(`<a href="c.html?x">c</a>`);
    expect(page).toContain(`<a href="#d">d</a>`);
    expect(page).toContain(`<a href="mailto:e.md">e</a>`);
    expect(page).toContain(`<a href="f.mdx">f</a>`);
    expect(page).toContain(`<a target="_blank" rel="noopener" href="https://g.test">`);
  });

  it("aligns table columns, and keeps HTML", () => {
    const page = render("|a|b|\n|---|--:|\n|1|2|\n\n<script>go()</script>");
    expect(page).toContain(`<th style="text-align:right">b</th>`);
    expect(page).toContain(`<td style="text-align:right">2</td>`);
    expect(page).toContain("<td>1</td>");
    expect(page).toContain("<script>go()</script>");
  });

  it("keeps code with a | in a table, and task lists", () => {
    expect(render("|a|\n|--|\n|`x \\| y`|")).toContain("<td><code>x | y</code></td>");
    expect(render("`x \\| y`")).toContain("<code>x \\| y</code>");
    const page = render("- [ ] a\n- [x] b\n\n1. [x] c\n\n2. d");
    expect(page).toContain(`<li><input type="checkbox" disabled> a</li>`);
    expect(page).toContain(`<li><input type="checkbox" checked disabled> b</li>`);
    expect(page).toMatch(/<li>\s*<p><input type="checkbox" checked disabled> c<\/p>/);
  });

  it("gives IDs to headings with links, and leaves headings in HTML alone", () => {
    const page = render("<h2>Raw</h2>\n\n## [One](https://x.test) `two`\n\n## [Three](a.md)");
    expect(page).toContain("<h2>Raw</h2>");
    expect(page).toContain(`<h2 id="one-two"><a target="_blank" rel="noopener" href="https://x.test">One</a> <code>two</code></h2>`);
    expect(page).toContain(`<h2 id="three"><a href="a.html">Three</a></h2>`);
    expect(page).toContain("<title>One two</title>");
  });

  it("doesn't change scripts and comments, and keeps a link's own target", () => {
    const script = `<script>\nx = '<a href="b.md">'\n</script>`;
    const comment = `<!-- <a href="b.md"> -->`;
    const page = render(`${script}\n\n${comment}\n\n<a href="https://x.test" target="_top">x</a>`);
    expect(page).toContain(script);
    expect(page).toContain(comment);
    expect(page).toContain(`<a href="https://x.test" target="_top">x</a>`);
  });

  it("survives hostile Markdown", async () => {
    const size = MAX_MARKDOWN_BYTES_PER_CALL;
    for (const part of [">", "[", "<!-- ", "<script>", `<a href=""`, "_a*", "a@b.", "a\0"]) {
      expect(render(part.repeat(size / part.length))).toContain("</html>");
    }
    expectOk(await create([md("index.md", ">".repeat(50_000))]));
  });
});

describe("markdown artifacts", () => {
  it("stores each page next to its source, and names the source", async () => {
    const files = await filesOf(expectOk(await create([md("index.md", "# Home"), md("docs/a.md", "# A"), { path: "x.txt", content: "x", contentType: "text/plain" }])));
    expect(files.paths).toEqual(["docs/a.html", "docs/a.md", "index.html", "index.md", "x.txt"]);
    expect(files.manifest["docs/a.html"]).toMatchObject({ source: "docs/a.md", contentType: "text/html; charset=utf-8" });
    expect(files.manifest["index.md"]).not.toHaveProperty("source");
    expect(await files.text("index.md")).toBe("# Home");
    expect(await files.text("index.html")).toContain("Home</h1>");
  });

  it("needs index.md, and refuses hand-written pages and other spellings of .md", async () => {
    expect(messages(await create([md("a.md", "x")]))).toContain("index.md: every version needs index.md");
    const issues = messages(await create([md("index.md", "x"), md("index.html", "x"), md("b.HTM", "x"), md("c.MD", "x")]));
    expect(issues).toMatch(/index\.html: .*Send a \.md file/);
    expect(issues).toMatch(/b\.HTM: .*Send a \.md file/);
    expect(issues).toMatch(/c\.MD: .*lowercase/);
  });

  it("limits the Markdown in one call, but doesn't count the pages as files", async () => {
    const half = "x".repeat(MAX_MARKDOWN_BYTES_PER_CALL / 2);
    expectOk(await create([md("index.md", half), md("a.md", half)]));
    expect(messages(await create([md("index.md", half), md("a.md", `${half}x`)]))).toMatch(/bytes of Markdown/);
    const many = Array.from({ length: MAX_FILES_PER_CREATE }, (_, i) => md(i ? `${i}.md` : "index.md", "x"));
    expect((await filesOf(expectOk(await create(many)))).paths).toHaveLength(MAX_FILES_PER_CREATE * 2);
  });

  it("refuses a page path that is too long", async () => {
    const path = `${"a/".repeat(126)}b.md`;
    expect(path).toHaveLength(256);
    expect(messages(await create([md("index.md", "x"), md(path, "x")]))).toMatch(/b\.md: its page can't be made/);
  });

  it("renders only what an edit changes, and removes the pages of deleted sources", async () => {
    const first = expectOk(await create([md("index.md", "one"), md("a.md", "A"), md("b.md", "B")]));
    const before = await filesOf(first);
    const second = expectOk(
      await edit(first, { edits: [{ path: "index.md", oldText: "one", newText: "two" }], files: [md("c.md", "C")], deletePaths: ["a.md"] }),
    );
    const after = await filesOf(second);
    expect(after.paths).toEqual(["b.html", "b.md", "c.html", "c.md", "index.html", "index.md"]);
    expect(await after.text("index.html")).toContain("<p>two</p>");
    expect(after.manifest["b.html"]).toEqual(before.manifest["b.html"]);
    expect(second.changed.map(({ path, source }) => [path, source])).toEqual([
      ["index.md", undefined], ["c.md", undefined], ["index.html", "index.md"], ["c.html", "c.md"],
    ]);
  });

  it("refuses to change a page by hand", async () => {
    const base = expectOk(await create([md("index.md", "one")]));
    const rendered = /index\.html: this file is rendered from index\.md/;
    expect(messages(await edit(base, { edits: [{ path: "index.html", oldText: "one", newText: "two" }] }))).toMatch(rendered);
    expect(messages(await edit(base, { files: [md("index.html", "x")] }))).toMatch(rendered);
    expect(messages(await edit(base, { deletePaths: ["index.html"] }))).toMatch(rendered);
    expect(messages(await edit(base, { files: [md("new.html", "x")] }))).toMatch(/new\.html: .*Send a \.md file/);
    expect(messages(await edit(base, { deletePaths: ["index.md"] }))).toMatch(/every version needs index\.md/);
  });

  it("leaves .md files in html artifacts alone", async () => {
    const base = expectOk(await create([md("index.html", "<p>x"), md("a.md", "A"), md("B.MD", "B")], "html"));
    expect((await filesOf(base)).paths).toEqual(["B.MD", "a.md", "index.html"]);
    const next = expectOk(await edit(base, { files: [md("a.md", "AA"), md("a.html", "<p>own")] }));
    expect(await (await filesOf(next)).text("a.html")).toBe("<p>own");
  });
});

describe("markdown through the tools", () => {
  const call = async (name: string, args: Record<string, unknown>) =>
    (await connect({ versionNegotiation: { mode: "legacy" } })).callTool({ name, arguments: args });

  it("creates, reads, lists, and edits", async () => {
    const created = await call("create", {
      title: "Notes", format: "markdown",
      files: [{ path: "index.md", content: "# Notes\n\none\n\n![x](https://x.test/x.png)" }],
    });
    expect(created.isError).toBeFalsy();
    const { id, version, warnings } = created.structuredContent as { id: string; version: string; warnings: string[] };
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^index\.md: /);

    const [block] = (await call("read", { id })).content as { text: string }[];
    const read = JSON.parse(block!.text) as { format: string; files: { path: string; rendered_from?: string }[] };
    expect(read.format).toBe("markdown");
    expect(read.files.find((f) => f.path === "index.html")).toMatchObject({ rendered_from: "index.md" });
    expect(read.files.find((f) => f.path === "index.md")).not.toHaveProperty("rendered_from");
    expect(read.files.some((f) => f.path === "_theme/theme.css")).toBe(true);
    const { artifacts } = (await call("list", {})).structuredContent as { artifacts: { id: string; format: string }[] };
    expect(artifacts.find((a) => a.id === id)?.format).toBe("markdown");

    const edited = await call("edit", { id, base_version: version, edits: [{ path: "index.md", old_text: "one", new_text: "two" }] });
    expect(edited.isError).toBeFalsy();
    expect(JSON.stringify(await call("read", { id, path: "index.html" }))).toContain("<p>two</p>");
  });

  it("refuses theme none", async () => {
    const result = await call("create", { title: "T", format: "markdown", theme: "none", files: [{ path: "index.md", content: "x" }] });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/only works with format/);
  });
});

describe("rendering slides", () => {
  /** What is inside each slide, on one line. */
  const slides = (source: string) =>
    [...render(source, "index.md", "slides").matchAll(/<section>\n([^]*?)\n<\/section>/g)].map((m) => m[1]!.replaceAll("\n", " "));

  it("starts a slide at each --- line, whatever is above it", () => {
    expect(slides("\ufeffa\n---\nb\r\n--- \r\nc")).toEqual(["<p>a</p>", "<p>b</p>", "<p>c</p>"]);
    expect(slides("- a\n---\n> b\n---\nc")).toEqual(["<ul> <li>a</li> </ul>", "<blockquote> <p>b</p> </blockquote>", "<p>c</p>"]);
    const [table, after] = slides("|a|\n|--|\n|1|\n---\nb");
    expect(table).toMatch(/^<table>.*<td>1<\/td> <\/tr> <\/tbody> <\/table>$/);
    expect(after).toBe("<p>b</p>");
  });

  it("leaves out empty slides, and keeps other lines", () => {
    expect(slides("---\na\n\n---\n\n---\n***\n\n----\n---")).toEqual(["<p>a</p>", "<hr> <hr>"]);
    expect(slides("---\n\n---")).toEqual([]);
  });

  it("doesn't split code, scripts, or comments", () => {
    expect(slides("```\n---\na\n---\n```\n---\nb")).toEqual(["<pre><code>--- a --- </code></pre>", "<p>b</p>"]);
    for (const html of ["<!-- a\n---\nb -->", "<script>\n---\n</script>", "<pre>\na\n---\n</pre>"]) {
      expect(slides(`${html}\n\n---\nb`)).toEqual([html.replaceAll("\n", " "), "<p>b</p>"]);
    }
  });

  it("makes one page, with its own CSS and script", () => {
    const page = render("# One\n---\n## One\n[x](https://x.test)", "index.md", "slides");
    expect(page).toContain("<title>One</title>");
    expect(page).toContain(`<h2 id="one-1">One</h2>`);
    expect(page).toContain(`<a target="_blank" rel="noopener" href="https://x.test">`);
    expect(page).toMatch(/theme\.css">\n<link rel="stylesheet" href="_theme\/slides\.css">\n<script src="_theme\/slides\.js"><\/script>/);
  });

  it("survives hostile Markdown", () => {
    for (const part of ["---\n", "a\n---\n", "<!-- ", "<pre>\n---\n", "```\n---\n"]) {
      expect(render(part.repeat(MAX_MARKDOWN_BYTES_PER_CALL / part.length), "index.md", "slides")).toContain("</html>");
    }
  });
});

describe("slides artifacts", () => {
  it("has one source, and refuses hand-written pages", async () => {
    expect(messages(await create([md("a.txt", "x")], "slides"))).toContain("every version needs index.md");
    const issues = messages(await create([md("index.md", "x"), md("b.md", "x"), md("index.html", "x")], "slides"));
    expect(issues).toMatch(/b\.md: a slides artifact has one \.md file/);
    expect(issues).toMatch(/index\.html: a slides artifact can't have its own HTML/);
  });

  it("stores its CSS and script, and writes them again with each edit", async () => {
    const first = expectOk(await create([md("index.md", "one\n---\ntwo")], "slides"));
    const files = await filesOf(first);
    expect(files.paths).toEqual(["_theme/slides.css", "_theme/slides.js", "index.html", "index.md"]);
    expect(files.manifest["_theme/slides.js"]!.contentType).toBe("text/javascript; charset=utf-8");

    // As if it was published before the script changed.
    const key = manifestKey(first.contentId, first.versionId);
    files.manifest["_theme/slides.js"] = files.manifest["index.md"]!;
    await env.FILES.put(key, JSON.stringify({ files: files.manifest }));
    const second = await filesOf(expectOk(await edit(first, { edits: [{ path: "index.md", oldText: "two", newText: "2" }] })));
    expect(await second.text("_theme/slides.js")).toContain("DOMContentLoaded");
    expect(await second.text("index.html")).toContain("<p>2</p>");
  });

  it("works through the tools, without warnings about its own script", async () => {
    const client = await connect({ versionNegotiation: { mode: "legacy" } });
    const files = [{ path: "index.md", content: "# Deck\n---\n## Two" }];
    const created = await client.callTool({ name: "create", arguments: { title: "Deck", format: "slides", files } });
    expect(created.structuredContent).toMatchObject({ warnings: [] });
  });
});

describe("rendering animations", () => {
  /** Each scene's start, length, and rendered HTML. */
  const scenes = (source: string) =>
    [
      ...render(source, "index.md", "animation").matchAll(
        /<section class="scene" data-scene="(\d+)" data-start="([^"]+)" data-duration="([^"]+)"[^>]*>([^]*?)<\/section>/g,
      ),
    ].map((m) => ({ start: m[2]!, duration: m[3]!, html: m[4]! }));

  const issuesFor = (source: string) => {
    const issues: { path?: string; message: string }[] = [];
    renderFiles("animation", [{ path: "index.md", bytes: new TextEncoder().encode(source) }], issues);
    return issues;
  };

  it("splits scenes, defaults to 5 seconds, and writes starts and lengths", () => {
    const found = scenes("<!-- 6s -->\n# One\n---\n<!-- 1.5s -->\n## Two\n---\n## Three");
    expect(found.map(({ start, duration }) => [start, duration])).toEqual([
      ["0", "6"],
      ["6", "1.5"],
      ["7.5", "5"],
    ]);
    expect(found[0]!.html).toContain("<h1 id=\"one\">One</h1>");
    expect(found[1]!.html).toContain("<h2 id=\"two\">Two</h2>");
    expect(found[2]!.html).toContain("<h2 id=\"three\">Three</h2>");
  });

  it("takes a length after blank lines, and leaves ordinary comments alone", () => {
    const found = scenes("<!-- intro: keep short -->\n<p>a</p>\n---\n\n<!-- 3s -->\n<p>b</p>");
    expect(found.map(({ start, duration }) => [start, duration])).toEqual([
      ["0", "5"],
      ["5", "3"],
    ]);
    expect(found[0]!.html).toContain("<!-- intro: keep short -->");
  });

  it("doesn't take a length from an indented code block", () => {
    const found = scenes("    <!-- 6s -->\n\na\n---\n   <!-- 2s -->\nb");
    expect(found.map(({ duration }) => duration)).toEqual(["5", "2"]);
    expect(found[0]!.html).toContain("&lt;!-- 6s --&gt;");
    expect(issuesFor("    <!-- 0s -->\n\na")).toEqual([]);
  });

  it("keeps @import and @charset outside @scope", () => {
    const page = render(
      '<style>@charset "utf-8";\n@import "a;b.css";\n/* note */ .bar { color: red; }</style>\n\na',
      "index.md",
      "animation",
    );
    expect(page).toContain('<style>@charset "utf-8";\n@import "a;b.css";\n/* note */ \n@scope (.scene[data-scene="0"]) {\n.bar { color: red; }\n}');
  });

  it("keeps @layer statements before an @import outside @scope, but not @layer blocks", () => {
    const page = render('<style>@layer base, theme;\n@import "a.css" layer(base);\n@layer base { .bar { color: red; } }</style>\n\na', "index.md", "animation");
    expect(page).toContain('<style>@layer base, theme;\n@import "a.css" layer(base);\n\n@scope (.scene[data-scene="0"]) {\n@layer base { .bar { color: red; } }\n}');
  });

  it("leaves out empty scenes, and doesn't split code, scripts, or comments", () => {
    expect(scenes("---\n\n---\n\n---")).toEqual([]);
    const found = scenes("```\n---\n<!-- 2s -->\n```\n\n---\n<!-- 3s -->\nb");
    expect(found).toHaveLength(2);
    expect(found.map(({ start, duration }) => [start, duration])).toEqual([
      ["0", "5"],
      ["5", "3"],
    ]);
    expect(found[0]!.html).toContain("---");
    expect(found[0]!.html).toContain("&lt;!-- 2s --&gt;");
    expect(found[0]!.html).not.toContain("\n\n---");
    for (const html of ["<!-- a\n---\nb -->", "<script>\n---\n</script>", "<pre>\na\n---\n</pre>"]) {
      const split = scenes(`${html}\n\n---\n<!-- 2s -->\nb`);
      expect(split, html).toHaveLength(2);
      expect(split[1]!.duration, html).toBe("2");
      expect(split[0]!.html, html).toContain("---");
    }
  });

  it("refuses a wrong scene length, naming the scene and its line in index.md", () => {
    const cases: [string, number, number][] = [
      ["<!-- 0s -->\na", 1, 1],
      ["a\n---\n<!-- 61s -->\nb", 2, 3],
      ["<!-- 6 -->\na", 1, 1],
      ["a\n---\n<!-- -2s -->\nb", 2, 3],
      ["a\n\n---\n<!-- 1.5 -->\nb", 2, 4],
      ["a\n---\n\n<!-- 61s -->\nb", 2, 4],
    ];
    for (const [source, scene, line] of cases) {
      const issues = issuesFor(source);
      expect(issues, source).toHaveLength(1);
      expect(issues[0]!.path, source).toBe("index.md");
      expect(issues[0]!.message, source).toContain(`scene ${scene} (line ${line})`);
    }
  });

  it("enforces the per-scene, scene-count, and total-time limits", () => {
    expect(scenes("<!-- 60s -->\na")[0]!.duration).toBe("60");

    const fifty = Array.from({ length: 50 }, (_, i) => `<!-- 6s -->\nscene ${i}`).join("\n---\n");
    const all = scenes(fifty);
    expect(all).toHaveLength(50);
    expect(all[49]).toMatchObject({ start: "294", duration: "6" });

    const tooMany = issuesFor(`${fifty}\n---\n<!-- 1s -->\nlast`);
    expect(tooMany).toHaveLength(1);
    expect(tooMany[0]!.message).toContain("scene 51");

    const tooLong = Array.from({ length: 6 }, (_, i) => `<!-- 51s -->\nscene ${i}`).join("\n---\n");
    const total = issuesFor(tooLong);
    expect(total).toHaveLength(1);
    expect(total[0]!.message).toContain("scene 6");
    expect(total[0]!.message).toContain("5 minutes");
  });

  it("wraps each scene's styles in @scope for that scene, and leaves scripts alone", () => {
    const page = render(
      "<!-- 2s -->\n<style>.bar { color: red; }</style>\n<p class=\"bar\">a</p>\n" +
        "---\n<style>.bar { color: blue; }</style>\n<p class=\"bar\">b</p>\n" +
        "---\n<script>const x = '<style>.bad { color: green; }</style>';</script>",
      "index.md",
      "animation",
    );
    expect(page).toContain('@scope (.scene[data-scene="0"]) {\n.bar { color: red; }\n}');
    expect(page).toContain('@scope (.scene[data-scene="1"]) {\n.bar { color: blue; }\n}');
    expect(page.match(/@scope /g)).toHaveLength(2);
    expect(page).not.toContain('@scope (.scene[data-scene="2"])');
  });

  it("makes one page, with the player linked and the stage around the scenes", () => {
    const page = render("<!-- 6s -->\n# One\n---\n## One\n[x](https://x.test)", "index.md", "animation");
    expect(page).toContain("<title>One</title>");
    expect(page).toContain(`<main class="animation-page">`);
    expect(page).toContain(`<div class="stage">`);
    expect(page).toContain(`<div class="scenes">`);
    expect(page).toContain(`<h2 id="one-1">One</h2>`);
    expect(page).toContain(`<a target="_blank" rel="noopener" href="https://x.test">`);
    expect(page).toMatch(
      /theme\.css">\n<link rel="stylesheet" href="_theme\/animation\.css">\n<script src="_theme\/animation\.js"><\/script>/,
    );
  });
});

describe("animation artifacts", () => {
  it("has one source, refuses hand-written pages, and limits Markdown", async () => {
    expect(messages(await create([md("a.txt", "x")], "animation"))).toContain("every version needs index.md");
    const issues = messages(await create([md("index.md", "x"), md("b.md", "x"), md("index.html", "x")], "animation"));
    expect(issues).toMatch(/b\.md: an animation artifact has one \.md file/);
    expect(issues).toMatch(/index\.html: an animation artifact can't have its own HTML/);
    expect(messages(await create([md("index.md", "x".repeat(MAX_MARKDOWN_BYTES_PER_CALL + 1))], "animation"))).toMatch(
      /bytes of Markdown/,
    );
  });

  it("stores its CSS and script, writes them again, edits a scene's length, and rolls back", async () => {
    const first = expectOk(
      await create(
        [md("index.md", "<!-- 2s -->\n# One\n---\n<!-- 3s -->\n# Two\n---\n<!-- 4s -->\n# Three")],
        "animation",
      ),
    );
    const files = await filesOf(first);
    expect(files.paths).toEqual(["_theme/animation.css", "_theme/animation.js", "index.html", "index.md"]);
    expect(files.manifest["_theme/animation.js"]!.contentType).toBe("text/javascript; charset=utf-8");
    const page1 = await files.text("index.html");
    expect(page1).toContain('data-start="0" data-duration="2"');
    expect(page1).toContain('data-start="2" data-duration="3"');
    expect(page1).toContain('data-start="5" data-duration="4"');

    // As if it was published before the player changed.
    const key = manifestKey(first.contentId, first.versionId);
    files.manifest["_theme/animation.js"] = files.manifest["index.md"]!;
    await env.FILES.put(key, JSON.stringify({ files: files.manifest }));
    const second = expectOk(await edit(first, { edits: [{ path: "index.md", oldText: "<!-- 3s -->", newText: "<!-- 6s -->" }] }));
    const after = await filesOf(second);
    expect(await after.text("_theme/animation.js")).toContain("DOMContentLoaded");
    const page2 = await after.text("index.html");
    expect(page2).toContain('data-start="2" data-duration="6"');
    expect(page2).toContain('data-start="8" data-duration="4"');

    expect(await rollback(env.DB, owner, first.artifactId, first.versionId, second.versionId)).toEqual({ ok: true });
    const live = await env.DB.prepare("SELECT current_version_id FROM artifacts WHERE id = ?")
      .bind(first.artifactId)
      .first<{ current_version_id: string }>();
    expect(live?.current_version_id).toBe(first.versionId);
  });

  it("works through the tools, without warnings about its own script", async () => {
    const client = await connect({ versionNegotiation: { mode: "legacy" } });
    const files = [{ path: "index.md", content: "<!-- 2s -->\n# One\n---\n<!-- 2s -->\n## Two\n---\n## Three" }];
    const created = await client.callTool({ name: "create", arguments: { title: "Motion", format: "animation", files } });
    expect(created.structuredContent).toMatchObject({ warnings: [] });
  });
});

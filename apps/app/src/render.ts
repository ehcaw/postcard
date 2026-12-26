/**
 * Rendering source files to HTML at publish time (DESIGN.md, "Formats").
 *
 * The output is stored next to its source, and its manifest entry names the source.
 * Agents only ever change the source.
 */
import { ENTRY_PATH, type ManifestEntry } from "@postcard/shared";
import { marked, Renderer, type Tokens } from "marked";
import { escapeHtml } from "./page";
import type { Issue } from "./publish";
import { THEME_CSS_PATH } from "./theme";

export const FORMATS = ["html", "markdown"] as const;
export type Format = (typeof FORMATS)[number];

/** The file that an artifact of this format must have. */
export const sourceEntry = (format: Format) => (format === "markdown" ? "index.md" : ENTRY_PATH);

const isSource = (path: string) => path.endsWith(".md");
const outputPath = (source: string) => source.replace(/\.md$/, ".html");

/**
 * Checks the paths a call names, so that a rendered file is never written by hand.
 * `base` has the files of the version being edited.
 */
export function checkSourcePaths(
  format: Format,
  paths: Iterable<string>,
  base: ReadonlyMap<string, ManifestEntry> = new Map(),
): Issue[] {
  if (format !== "markdown") return [];
  const issues: Issue[] = [];
  for (const path of new Set(paths)) {
    const source = base.get(path)?.source;
    if (source) issues.push({ path, message: `this file is rendered from ${source}. Change that file instead` });
    else if (/\.html?$/i.test(path)) {
      issues.push({ path, message: "a markdown artifact can't have its own HTML files. Send a .md file, which can contain HTML" });
    } else if (/\.md$/i.test(path) && !isSource(path)) {
      // Otherwise a.md and a.MD would render to the same file.
      issues.push({ path, message: "the extension must be .md, in lowercase" });
    }
  }
  return issues;
}

export type RenderedFile = { path: string; content: string; contentType: string; source: string };

/** Renders the sources among these files. Adds an issue for each one that can't be rendered. */
export function renderFiles(format: Format, files: { path: string; bytes: Uint8Array }[], issues: Issue[]): RenderedFile[] {
  if (format !== "markdown") return [];
  const rendered: RenderedFile[] = [];
  for (const { path, bytes } of files) {
    if (!isSource(path)) continue;
    try {
      const content = renderMarkdown(path, new TextDecoder().decode(bytes));
      rendered.push({ path: outputPath(path), content, contentType: "text/html; charset=utf-8", source: path });
    } catch (err) {
      // The parser is recursive, so thousands of nested quotes or lists overflow the stack.
      if (!(err instanceof RangeError)) throw err;
      issues.push({ path, message: "the Markdown is nested too deeply to render" });
    }
  }
  return rendered;
}

/**
 * Leaves other files' URLs alone, except that links to Markdown files point to their pages.
 * HTML in the source is kept, scripts included: an html artifact can run the same ones.
 *
 * The output must stay plain elements. `edit` keeps a version's old theme files, so it
 * can't rely on a class that the theme got later.
 */
class PageRenderer extends Renderer {
  /** The first heading's text, as HTML. */
  title = "";
  /** IDs in use, each with the last number added to it. */
  private readonly ids = new Map<string, number>();

  /** With an ID like GitHub's, so that a table of contents works. */
  override heading({ tokens, depth }: Tokens.Heading): string {
    const html = this.parser.parseInline(tokens);
    const text = html.replace(/<[^>]*>/g, "").trim();
    this.title ||= text;
    const slug = text
      .replace(/&[#\w]+;/g, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, "")
      .replaceAll(" ", "-");
    let id = slug;
    let n = this.ids.get(slug) ?? 0;
    while (this.ids.has(id)) id = `${slug}-${++n}`;
    this.ids.set(slug, n).set(id, this.ids.get(id) ?? 0);
    return `<h${depth}${id ? ` id="${id}"` : ""}>${html}</h${depth}>\n`;
  }

  override link(token: Tokens.Link): string {
    if (/^(?:https?:)?\/\//i.test(token.href)) {
      return super.link(token).replace(/^<a /, `<a target="_blank" rel="noopener" `);
    }
    const isRelative = !/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(token.href);
    return super.link(isRelative ? { ...token, href: token.href.replace(/\.md(?=$|[?#])/, ".html") } : token);
  }

  /** The theme's CSS would win over an align attribute. */
  override tablecell(token: Tokens.TableCell): string {
    return super.tablecell(token).replace(/^(<t[hd]) align="(\w+)"/, `$1 style="text-align:$2"`);
  }
}

function renderMarkdown(path: string, source: string): string {
  // A new renderer for each page, because heading IDs only have to differ within one.
  const renderer = new PageRenderer();
  const body = marked.parse(source, { async: false, gfm: true, renderer });
  const up = "../".repeat(path.split("/").length - 1);
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${up}${THEME_CSS_PATH}">
<title>${renderer.title || escapeHtml(path)}</title>
</head>
<body>
${body}</body>
</html>
`;
}

/**
 * Rendering source files to HTML at publish time (DESIGN.md, "Formats").
 *
 * The output is stored next to its source, and its manifest entry names the source.
 * Agents only ever change the source.
 */
import { ENTRY_PATH, type ManifestEntry } from "@postcard/shared";
import { init, mdToHtml, type ParseFlags } from "md4w";
import { escapeHtml } from "./page";
import type { Issue } from "./publish";
import { sheetToHtml } from "./sheet";
import {
  ANIMATION_CSS_PATH,
  ANIMATION_JS_PATH,
  SHEET_CSS_PATH,
  SHEET_JS_PATH,
  SLIDES_CSS_PATH,
  SLIDES_JS_PATH,
  THEME_CSS_PATH,
  THEME_JS_PATH,
} from "./theme";

export const FORMATS = ["html", "markdown", "slides", "sheet", "animation"] as const;
export type Format = (typeof FORMATS)[number];

/** The extension of the files that are rendered. An unknown format, which publish.ts refuses, has none. */
const SOURCE_EXTENSIONS: { [format in Format]?: string } = { markdown: ".md", slides: ".md", sheet: ".csv", animation: ".md" };

/** The file that an artifact of this format must have. */
export function sourceEntry(format: Format): string {
  const extension = SOURCE_EXTENSIONS[format];
  return extension ? `index${extension}` : ENTRY_PATH;
}

/** If this file is rendered. */
export function isSource(format: Format, path: string): boolean {
  const extension = SOURCE_EXTENSIONS[format];
  return extension !== undefined && path.endsWith(extension);
}
const outputPath = (source: string) => source.replace(/\.\w+$/, ".html");

/**
 * Checks the paths a call names, so that a rendered file is never written by hand.
 * `base` has the files of the version being edited.
 */
export function checkSourcePaths(
  format: Format,
  paths: Iterable<string>,
  base: ReadonlyMap<string, ManifestEntry> = new Map(),
): Issue[] {
  const extension = SOURCE_EXTENSIONS[format];
  if (!extension) return [];
  const issues: Issue[] = [];
  const article = format === "animation" ? "an" : "a";
  for (const path of new Set(paths)) {
    const source = base.get(path)?.source;
    if (source) issues.push({ path, message: `this file is rendered from ${source}. Change that file instead` });
    else if (/\.html?$/i.test(path)) {
      const instead = format === "sheet" ? "Send index.csv" : "Send a .md file, which can contain HTML";
      issues.push({ path, message: `${article} ${format} artifact can't have its own HTML files. ${instead}` });
    } else if (!path.toLowerCase().endsWith(extension)) continue;
    else if (format !== "markdown" && path !== sourceEntry(format)) {
      const advice =
        format === "sheet"
          ? "Publish another table as its own artifact"
          : format === "animation"
            ? "Put every scene in it"
            : "Put every slide in it";
      issues.push({ path, message: `${article} ${format} artifact has one ${extension} file, ${sourceEntry(format)}. ${advice}` });
    } else if (!isSource(format, path)) {
      // Otherwise a.md and a.MD would render to the same file.
      issues.push({ path, message: "the extension must be .md, in lowercase" });
    }
  }
  return issues;
}

export type RenderedFile = { path: string; content: string; contentType: string; source: string };

/** Renders the sources among these files. Adds an issue for each one that can't be rendered. */
export function renderFiles(format: Format, files: { path: string; bytes: Uint8Array }[], issues: Issue[]): RenderedFile[] {
  const rendered: RenderedFile[] = [];
  for (const { path, bytes } of files) {
    if (!isSource(format, path)) continue;
    let content: string;
    if (format === "sheet") {
      const table = sheetToHtml(path, bytes, issues);
      if (table === null) continue;
      content = pageOf(path, "", SHEET_HEAD, table);
    } else if (format === "animation") {
      const body = toAnimation(bytes, path, issues);
      if (body === null) continue;
      content = finishPage(path, body, ANIMATION_HEAD);
    } else {
      const body = format === "slides" ? toSlides(bytes) : toHtml(bytes);
      if (body === null) {
        issues.push({ path, message: "this Markdown can't be rendered" });
        continue;
      }
      content = finishPage(path, body, format === "slides" ? SLIDES_HEAD : "");
    }
    rendered.push({ path: outputPath(path), content, contentType: "text/html; charset=utf-8", source: path });
  }
  return rendered;
}

/** GitHub's Markdown, without the parser's other extras, such as "#heading" without a space. */
const PARSE_FLAGS: (keyof typeof ParseFlags)[] = [
  "TABLES", "STRIKETHROUGH", "TASKLISTS",
  "PERMISSIVE_URL_AUTO_LINKS", "PERMISSIVE_WWW_AUTO_LINKS", "PERMISSIVE_EMAIL_AUTO_LINKS",
];
let parserReady = false;

/**
 * The parser is C compiled to WebAssembly. JavaScript ones take several times longer until
 * the Worker has run them for a while, and most publishes don't get that far (DESIGN.md, "Rendering cost").
 */
function toHtml(markdown: Uint8Array): string | null {
  // In Workers this isn't async, whatever its type says.
  if (!parserReady) init();
  parserReady = true;
  if (markdown[0] === 0xef && markdown[1] === 0xbb && markdown[2] === 0xbf) markdown = markdown.subarray(3);
  try {
    const html = mdToHtml(markdown, { parseFlags: PARSE_FLAGS });
    if (!html.includes("\\|")) return html;
    // The parser leaves the backslash in code in a table, where "|" can't be written without one.
    return html.replace(/<t[hd]\b.*?<\/t[hd]>/g, (cell) => cell.replaceAll("\\|", "|"));
  } catch (err) {
    if (!(err instanceof WebAssembly.RuntimeError || err instanceof RangeError)) throw err;
    parserReady = false; // It stopped halfway, so its memory can't be trusted.
    return null;
  }
}

const SHEET_HEAD = `<link rel="stylesheet" href="${SHEET_CSS_PATH}">\n<script defer src="${SHEET_JS_PATH}"></script>\n`;
const SLIDES_HEAD = `<link rel="stylesheet" href="${SLIDES_CSS_PATH}">\n<script src="${SLIDES_JS_PATH}"></script>\n`;
const ANIMATION_HEAD = `<link rel="stylesheet" href="${ANIMATION_CSS_PATH}">\n<script src="${ANIMATION_JS_PATH}"></script>\n`;

/**
 * Stands in for each "---" line while parsing. Markdown would make the text above such a line a heading.
 * This is a kind of HTML that ends a paragraph or list, and that comes out escaped in code, so the
 * parser decides what is code. The line break before it ends a table.
 */
const BREAK = "\n<?postcard-slide?>";
const BREAK_IN_CODE = "\n&lt;?postcard-slide?&gt;";
/** A slide break, or HTML in which "---" isn't one. An element that never ends matches to the end. */
const BREAKS = /<(script|style|pre|textarea)(?=[\s/>])[^]*?(?:<\/\1|$)|<!--[^]*?(?:-->|$)|<\?postcard-slide\?>/gi;

/** Renders Markdown with a slide after each "---" line. Slides with nothing in them are left out. */
function toSlides(markdown: Uint8Array): string | null {
  const source = new TextDecoder().decode(markdown).replace(/^---[ \t]*$/gm, BREAK);
  const html = toHtml(new TextEncoder().encode(source));
  if (html === null) return null;
  const slides: string[] = [];
  let start = 0;
  const add = (end: number) => {
    const slide = html.slice(start, end).replaceAll(BREAK_IN_CODE, "---").replaceAll(BREAK, "---").trim();
    if (slide) slides.push(`<section>\n${slide}\n</section>\n`);
  };
  for (const match of html.matchAll(BREAKS)) {
    if (!match[0].startsWith("<?")) continue;
    // The line break before it belongs to the slide, so BREAK is only left where it isn't a break.
    add(match.index);
    start = match.index + match[0].length;
  }
  add(html.length);
  return `<main class="slides">\n${slides.join("")}</main>\n`;
}

const DEFAULT_SCENE_SECONDS = 5;
const MAX_SCENE_SECONDS = 60;
const MAX_SCENES = 50;
const MAX_ANIMATION_SECONDS = 300;
const SCENE_DURATION = /^(?:\d+(?:\.\d+)?|\.\d+)s$/;
/**
 * A comment on a line by itself, such as <!-- 6s --> or an ordinary note. Indented 4 spaces or more
 * it is a code block in Markdown, not a comment.
 */
const LENGTH_COMMENT = /^ {0,3}<!--([^]*?)-->\s*$/;
/** A comment that looks like a length, including ones that are refused, such as 0s or 61s. */
const LENGTH_LIKE = /^\s*[-+]?(?:\d+(?:\.\d+)?|\.\d+)\s*(?:s|sec|secs|seconds)?\s*$/i;
/** A scene break marker, carrying the line of its "---" line in index.md. */
const SCENE_BREAK = (line: number) => `\n<?postcard-scene-${line}?>`;
/** A scene break, or HTML in which "---" isn't one. An element that never ends matches to the end. */
const SCENE_BREAKS = /<(script|style|pre|textarea)(?=[\s/>])[^]*?(?:<\/\1|$)|<!--[^]*?(?:-->|$)|<\?postcard-scene-(\d+)\?>/gi;
/** Scene break markers in the parsed HTML, including ones that code escaped. */
const RESTORE_SCENE_BREAK = /\n?(?:&lt;\?postcard-scene-(\d+)\?&gt;|<\?postcard-scene-(\d+)\?>)/g;
/**
 * @charset and @import rules at the start of a stylesheet, which can't go inside @scope, with the
 * @layer statements that may come before an @import.
 */
const LEADING_IMPORTS = /^(?:\s+|\/\*[^]*?\*\/|@(?:charset|import)\b(?:[^;"']|"[^"]*"|'[^']*')*;|@layer\b[^;{"']*;)*/i;
/** Style blocks in one scene, with the same rule for protecting code and comments as TAGS. */
const SCENE_STYLES = /<(script|style|pre|textarea)(?=[\s/>])[^]*?(?:<\/\1|$)|<!--[^]*?(?:-->|$)/gi;

/** Replaces each "---" line with a marker that remembers its line number. */
function markSceneBreaks(source: string): string {
  let marked = "";
  let last = 0;
  let line = 1;
  for (const match of source.matchAll(/^---[ \t]*$/gm)) {
    const at = match.index;
    for (let i = last; i < at; i++) if (source.charCodeAt(i) === 10) line++;
    marked += source.slice(last, at) + SCENE_BREAK(line);
    last = at + match[0].length;
  }
  return marked + source.slice(last);
}

/**
 * Wraps each <style> in a scene in @scope, so its rules only apply to that scene.
 * @scope doesn't scope @keyframes, @property or @font-face, which are global anyway.
 */
function scopeSceneStyles(html: string, scene: number): string {
  const scope = `@scope (.scene[data-scene="${scene}"])`;
  return html.replace(SCENE_STYLES, (block, tag: string | undefined) => {
    if (tag?.toLowerCase() !== "style") return block;
    const openEnd = block.indexOf(">");
    if (openEnd < 0) return block;
    const closeAt = block.toLowerCase().lastIndexOf("</style");
    const contentEnd = closeAt > openEnd ? closeAt : block.length;
    const content = block.slice(openEnd + 1, contentEnd);
    if (!content.trim()) return block;
    // @import only works at the top of a stylesheet, so it stays outside, and applies to the whole page.
    const imports = LEADING_IMPORTS.exec(content)![0];
    const rules = content.slice(imports.length);
    if (!rules.trim()) return block;
    return `${block.slice(0, openEnd + 1)}${imports}\n${scope} {\n${rules}\n}\n${block.slice(contentEnd)}`;
  });
}

/** Renders Markdown split into scenes with lengths, as one animation page. */
function toAnimation(markdown: Uint8Array, path: string, issues: Issue[]): string | null {
  let source = new TextDecoder().decode(markdown);
  if (source.charCodeAt(0) === 0xfeff) source = source.slice(1);
  const prepared = markSceneBreaks(source);
  const html = toHtml(new TextEncoder().encode(prepared));
  if (html === null) {
    issues.push({ path, message: "this Markdown can't be rendered" });
    return null;
  }

  /** The rendered HTML and starting line in index.md of each scene. */
  const found: { html: string; line: number }[] = [];
  let start = 0;
  let startLine = 1;
  const add = (end: number) => {
    const scene = html.slice(start, end).replace(RESTORE_SCENE_BREAK, "---").trim();
    if (scene) found.push({ html: scene, line: startLine });
  };
  for (const match of html.matchAll(SCENE_BREAKS)) {
    const breakLine = match[2];
    if (breakLine === undefined) continue;
    add(match.index);
    start = match.index + match[0].length;
    startLine = Number(breakLine) + 1;
  }
  add(html.length);

  const lines = source.split("\n");
  const lineOf = (number: number) => (lines[number - 1] ?? "").replace(/\r$/, "");
  /** The first line with anything on it, from a scene's starting line on. */
  const firstContentLine = (from: number): number => {
    for (let number = from; number <= lines.length; number++) {
      if (lineOf(number).trim() !== "") return number;
    }
    return from;
  };
  const starts: number[] = [];
  const durations: number[] = [];
  let total = 0;
  let firstError: Issue | null = null;

  for (const [index, scene] of found.entries()) {
    const number = index + 1;
    const line = firstContentLine(scene.line);
    if (number > MAX_SCENES) {
      firstError ??= { path, message: `scene ${number} (line ${line}): an animation has at most ${MAX_SCENES} scenes` };
      break;
    }
    const comment = LENGTH_COMMENT.exec(lineOf(line));
    let seconds = DEFAULT_SCENE_SECONDS;
    if (comment && LENGTH_LIKE.test(comment[1]!)) {
      const text = comment[1]!.trim();
      if (!SCENE_DURATION.test(text)) {
        firstError ??= { path, message: `scene ${number} (line ${line}): the length must be seconds, like <!-- 6s -->` };
        continue;
      }
      seconds = Number(text.slice(0, -1));
    }
    if (!(seconds > 0) || seconds > MAX_SCENE_SECONDS) {
      firstError ??= {
        path,
        message: `scene ${number} (line ${line}): a scene must be longer than 0 and at most ${MAX_SCENE_SECONDS} seconds`,
      };
      continue;
    }
    if (total + seconds > MAX_ANIMATION_SECONDS + 1e-9) {
      firstError ??= {
        path,
        message: `scene ${number} (line ${line}): the animation would be longer than ${MAX_ANIMATION_SECONDS / 60} minutes`,
      };
      break;
    }
    starts.push(total);
    durations.push(seconds);
    total += seconds;
  }
  if (firstError) {
    issues.push(firstError);
    return null;
  }

  const sections = found.map((scene, index) => {
    const inner = scopeSceneStyles(scene.html, index);
    return (
      `<section class="scene" data-scene="${index}" data-start="${starts[index]}" data-duration="${durations[index]}" ` +
      `aria-label="Scene ${index + 1} of ${found.length}">\n` +
      `<div class="scene-inner">\n${inner}\n</div>\n</section>\n`
    );
  });
  return `<main class="animation-page">\n<div class="stage">\n<div class="scenes">\n${sections.join("")}</div>\n</div>\n</main>\n`;
}

/**
 * The tags that finishPage looks at. Scripts, styles and comments match whole, so that nothing
 * inside them does. One that never ends matches to the end, so that many of them can't make this slow.
 */
const TAGS = new RegExp(
  `<(?:${[
    String.raw`(script|style)(?=[\s/>])[^]*?(?:</\1|$)`,
    String.raw`!--[^]*?(?:-->|$)`,
    String.raw`h([1-6])>`,
    String.raw`(t[hd]) align="(\w+)"`,
    String.raw`a href="([^"]*)"([^>]*)`,
    String.raw`li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox"([^>]*)>(<p>)?`,
    String.raw`(a) class="anchor" aria-hidden="true" id="[^"]*" href="[^"]*"></a>`,
  ].join("|")})`,
  "gi",
);

/**
 * Turns the parser's HTML into a page. HTML in the source is kept, scripts included: an html
 * artifact can run the same ones.
 *
 * The output must stay plain elements. `edit` keeps a version's old theme files, so it
 * can't rely on a class that the theme got later. Slides and sheets can, because their own CSS and
 * script are written again each time. `head` links those.
 */
function finishPage(path: string, html: string, head: string): string {
  let title = "";
  /** The page's body in pieces, and how much of `html` is in them. */
  const body: string[] = [];
  let done = 0;
  /** The last heading: its level, the piece with its tag, and where its contents start in `html`. */
  let heading: { level: string; piece: number; start: number } | null = null;
  /** Heading IDs in use, each with the last number added to it. */
  const ids = new Map<string, number>();

  for (const match of html.matchAll(TAGS)) {
    const [tag, , level, cell, align, href, attributes, checkbox, p = "", anchor] = match;
    let replacement: string;
    if (level) replacement = tag;
    else if (cell) replacement = `<${cell} style="text-align:${align}"`; // The theme's CSS would win over align.
    else if (href !== undefined) replacement = linkTag(href, attributes!);
    else if (checkbox !== undefined) replacement = `<li>${p}<input type="checkbox"${checkbox}> `;
    else if (anchor && heading) replacement = "";
    else continue;

    // The parser puts a space before its anchor.
    body.push(html.slice(done, anchor ? match.index - 1 : match.index), replacement);
    done = match.index + tag.length;
    if (level) heading = { level, piece: body.length - 1, start: done };
    else if (anchor && heading) {
      // The parser ends each Markdown heading with this anchor. Its IDs repeat, so the heading gets ours.
      const text = html.slice(heading.start, match.index).replace(/<[^>]*>/g, "").trim();
      const id = uniqueId(text, ids);
      if (id) body[heading.piece] = `<h${heading.level} id="${id}">`;
      title ||= text;
      heading = null;
    }
  }
  body.push(html.slice(done));
  return pageOf(path, title, head, body.join(""));
}

/** `title`, `head` and `body` are HTML. */
function pageOf(path: string, title: string, head: string, body: string): string {
  const up = "../".repeat(path.split("/").length - 1);
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<script src="${up}${THEME_JS_PATH}"></script>
<link rel="stylesheet" href="${up}${THEME_CSS_PATH}">
${head}<title>${title || escapeHtml(path)}</title>
</head>
<body>
${body}</body>
</html>
`;
}

/** An ID like GitHub's, so that a table of contents works. `text` is HTML without tags. */
function uniqueId(text: string, ids: Map<string, number>): string {
  const slug = text
    .replace(/&[#\w]+;/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, "")
    .replaceAll(" ", "-");
  let id = slug;
  let n = ids.get(slug) ?? 0;
  while (ids.has(id)) id = `${slug}-${++n}`;
  ids.set(slug, n).set(id, ids.get(id) ?? 0);
  return id;
}

/** Opens other sites in a new tab, and points links to Markdown files at their pages. */
function linkTag(href: string, attributes: string): string {
  if (/^(?:https?:)?\/\//i.test(href)) {
    // HTML in the source may have its own target.
    const newTab = /\starget\s*=/i.test(attributes) ? "" : `target="_blank" rel="noopener" `;
    return `<a ${newTab}href="${href}"${attributes}`;
  }
  const isRelative = !/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(href);
  return `<a href="${isRelative ? href.replace(/\.md(?=$|[?#])/, ".html") : href}"${attributes}`;
}

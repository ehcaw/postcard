/**
 * The default theme (DESIGN.md, "No internet access"; look and classes: docs/theme.md).
 *
 * Its files are copied into every version that uses it, so changing the theme
 * later never alters a published page.
 */
import { ENTRY_PATH } from "@postcard/shared";
import { sha256Hex } from "./hash";
import type { Issue, PublishFile } from "./publish";
import type { Format } from "./render";
import aileronItalic from "./theme/aileron-italic.woff2";
import aileronRegular from "./theme/aileron-regular.woff2";
import aileronSemiBold from "./theme/aileron-semibold.woff2";
import aileronSemiBoldItalic from "./theme/aileron-semibolditalic.woff2";
import licenseText from "./theme/fonts-license.txt";
import paperMono from "./theme/paper-mono.woff2";
import animationCss from "./theme/animation.css";
import animationJs from "./theme/animation.js";
import sheetCss from "./theme/sheet.css";
import sheetJs from "./theme/sheet.js";
import slidesCss from "./theme/slides.css";
import slidesJs from "./theme/slides.js";
import css from "./theme/theme.css";
import themeJs from "./theme/theme.js";

export const THEMES = ["default", "none"] as const;
export type Theme = (typeof THEMES)[number];

/** Where the theme goes inside an artifact. Pages can't use this folder themselves. */
export const THEME_FOLDER = "_theme/";

const encoder = new TextEncoder();

/** The theme's fonts by file name. Our own pages use them too (page.ts). */
export const FONTS: Readonly<Record<string, ArrayBuffer>> = {
  "aileron-regular.woff2": aileronRegular,
  "aileron-italic.woff2": aileronItalic,
  "aileron-semibold.woff2": aileronSemiBold,
  "aileron-semibolditalic.woff2": aileronSemiBoldItalic,
  "paper-mono.woff2": paperMono,
};

/** Follows the light and dark button in the wrapper page. */
export const THEME_JS_PATH = `${THEME_FOLDER}theme.js`;
export const THEME_SCRIPT: PublishFile = {
  path: THEME_JS_PATH, content: encoder.encode(themeJs), contentType: "text/javascript; charset=utf-8",
};

// All as bytes, so the theme doesn't use up the page's own text limit. Built once, not per publish.
const THEME_FILES: readonly PublishFile[] = [
  { path: `${THEME_FOLDER}theme.css`, content: encoder.encode(css), contentType: "text/css; charset=utf-8" },
  THEME_SCRIPT,
  ...Object.entries(FONTS).map(([name, font]) => ({
    path: `${THEME_FOLDER}${name}`, content: new Uint8Array(font), contentType: "font/woff2",
  })),
  { path: `${THEME_FOLDER}fonts-license.txt`, content: encoder.encode(licenseText), contentType: "text/plain; charset=utf-8" },
];

/** A version with this file has the theme. */
export const THEME_CSS_PATH = `${THEME_FOLDER}theme.css`;

export const SLIDES_CSS_PATH = `${THEME_FOLDER}slides.css`;
export const SLIDES_JS_PATH = `${THEME_FOLDER}slides.js`;

export const SHEET_CSS_PATH = `${THEME_FOLDER}sheet.css`;
export const SHEET_JS_PATH = `${THEME_FOLDER}sheet.js`;

export const ANIMATION_CSS_PATH = `${THEME_FOLDER}animation.css`;
export const ANIMATION_JS_PATH = `${THEME_FOLDER}animation.js`;

const cssAndJs = (cssPath: string, css: string, jsPath: string, js: string) => [
  { path: cssPath, content: encoder.encode(css), contentType: "text/css; charset=utf-8" },
  { path: jsPath, content: encoder.encode(js), contentType: "text/javascript; charset=utf-8" },
];

/** What a format needs besides the theme. Written each time its source is rendered, so they always match the page. */
export const FORMAT_FILES: { readonly [format in Format]?: readonly { path: string; content: Uint8Array; contentType: string }[] } = {
  slides: cssAndJs(SLIDES_CSS_PATH, slidesCss, SLIDES_JS_PATH, slidesJs),
  sheet: cssAndJs(SHEET_CSS_PATH, sheetCss, SHEET_JS_PATH, sheetJs),
  animation: cssAndJs(ANIMATION_CSS_PATH, animationCss, ANIMATION_JS_PATH, animationJs),
};

/** Our own files, which don't count toward file limits. */
export const THEME_PATHS: ReadonlySet<string> = new Set([...THEME_FILES, ...Object.values(FORMAT_FILES).flat()].map((file) => file.path));

// Theme files never change while an isolate lives. Hash each one once, on its first publish.
const themeContents = new WeakSet<Uint8Array>();
for (const file of [...THEME_FILES, ...Object.values(FORMAT_FILES).flat()]) {
  if (file.content instanceof Uint8Array) themeContents.add(file.content);
}
const themeHashes = new WeakMap<Uint8Array, Promise<string>>();

/** The cached hash of one of the theme's files, or null for any other bytes. */
export function cachedThemeHash(content: Uint8Array): Promise<string> | null {
  if (!themeContents.has(content)) return null;
  let hash = themeHashes.get(content);
  if (!hash) {
    hash = sha256Hex(content);
    themeHashes.set(content, hash);
  }
  return hash;
}

const isTheme = (path: string) => path.startsWith(THEME_FOLDER);
const isHtml = (path: string) => /\.html?$/i.test(path);

export function checkThemePaths(files: { path: string }[]): Issue[] {
  return files
    .filter((file) => isTheme(file.path))
    .map(({ path }) => ({ path, message: `${THEME_FOLDER} is reserved for the theme. Use another folder` }));
}

/** Adds the theme's files, and links them from every page. */
export function applyTheme(files: PublishFile[]): PublishFile[] {
  return [...linkPages(files), ...THEME_FILES];
}

/** Links the theme from every page, for a version that already has the theme's files. Older ones need THEME_SCRIPT too. */
export function linkPages(files: PublishFile[]): PublishFile[] {
  return files.map((file) =>
    isHtml(file.path) && typeof file.content === "string"
      ? { ...file, content: linkTheme(file.path, file.content) }
      : file,
  );
}

const ATTRIBUTES = `(?:\\s(?:[^>"']|"[^"]*"|'[^']*')*)?`;
/** Everything up to where <head>'s contents start, whether or not the tags are written out. */
const PREAMBLE = new RegExp(
  `^(?:\\s|<!--[\\s\\S]*?-->|<!doctype[^>]*>|<html${ATTRIBUTES}>|<head${ATTRIBUTES}>)*`,
  "i",
);

/**
 * Links the theme first in <head>, so the page's own styles come later and win.
 * Leaves out HTML fragments other than index.html: a script probably loads those into a page.
 * A page that has the link already, such as one that was read and sent back, doesn't get another.
 */
export function linkTheme(path: string, source: string): string {
  const html = source.replace(/^\ufeff/, "");
  const preamble = PREAMBLE.exec(html)![0];
  const withoutComments = preamble.replace(/<!--[\s\S]*?-->/g, "");
  if (path !== ENTRY_PATH && withoutComments.trim() === "") return source;

  const up = "../".repeat(path.split("/").length - 1);
  // Without a doctype, browsers use quirks mode. Without a viewport, phones show a tiny desktop page.
  const doctype = /<!doctype/i.test(withoutComments) ? "" : "<!doctype html>\n";
  const viewport = /<meta\s[^>]*viewport/i.test(html)
    ? ""
    : `<meta name="viewport" content="width=device-width, initial-scale=1">\n`;
  const href = `href="${up}${THEME_CSS_PATH}"`;
  const link = html.includes(href) ? "" : `<link rel="stylesheet" ${href}>\n`;
  const src = `src="${up}${THEME_JS_PATH}"`;
  // Before the stylesheet, which a script after it would wait for.
  const script = html.includes(src) ? "" : `<script ${src}></script>\n`;
  const head = viewport + script + link;
  const added = head && /\S$/.test(preamble) ? `\n${head}` : head;
  return doctype + preamble + added + html.slice(preamble.length);
}

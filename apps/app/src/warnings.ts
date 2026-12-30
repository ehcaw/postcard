/**
 * Finds URLs that won't work in an artifact: ones on other sites, which the
 * content security policy blocks, and root-relative ones, which lose the token
 * (DESIGN.md, "Viewing an artifact" and "No internet access").
 *
 * These are hints for the agent, not a security check. A URL that a script
 * builds while running isn't found, and is still blocked.
 */
import type { TextFile } from "./publish";

type Report = (kind: "blocked" | "root" | "link", url: string) => void;

export const MAX_WARNINGS = 20;
const MAX_URL_LENGTH = 200;

const EXTERNAL = /^(?:(?:https?|wss?):)?\/\//i;
const isRoot = (url: string) => url.startsWith("/") && !url.startsWith("//");

/** An external or root-relative URL inside code, up to its closing quote, bracket or space. */
const URL_IN_CODE = String.raw`((?:(?:https?|wss?):)?\/\/[^"'\x60)\s]+|\/[^"'\x60)\s/][^"'\x60)\s]*)`;
const CSS_URL = new RegExp(String.raw`(?:url\(\s*["']?|@import\s+["'])${URL_IN_CODE}`, "gi");
const JS_URL = new RegExp(
  // Calls that load something, then import statements, then element.src = "...".
  String.raw`(?:\b(?:fetch|import|importScripts|Worker|SharedWorker|WebSocket|EventSource|Audio)\(\s*|\.open\(\s*["'][A-Za-z]+["']\s*,\s*|\bfrom\s*|\bimport\s*|\.src\s*=\s*)["'\x60]${URL_IN_CODE}`,
  "g",
);
const LOADING_RELS = /\b(?:stylesheet|icon|apple-touch-icon|preload|modulepreload|prefetch|manifest)\b/i;

/**
 * Anything in HTML that could lead to a warning. Most rendered pages have nothing, and this
 * finds that out for much less CPU than parsing them. It must match all that scanHtml reports:
 * each URL starts its attribute, except in srcset and code. Links and scripts written by render.ts are fine.
 */
const WORTH_SCANNING =
  /(?<!<a target="_blank" rel="noopener" href)=\s*(?:["']\s*)?(?:(?:https?|wss?):)?\/|srcset|url\(|<style|<script(?! src="(?:\.\.\/)*_theme\/(?:theme|slides|sheet|animation)\.js">)/i;

export async function findWarnings(files: TextFile[]): Promise<string[]> {
  const warnings = new Set<string>();
  for (const { path, content, source } of files) {
    if (source?.endsWith(".csv")) continue; // Its cells are only text.
    const report: Report = (kind, url) => {
      const short = url.length > MAX_URL_LENGTH ? `${url.slice(0, MAX_URL_LENGTH)}…` : url;
      warnings.add(`${source ?? path}: ${EXPLAIN[kind](short)}`);
    };
    const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
    if (["html", "htm", "svg"].includes(extension)) {
      if (WORTH_SCANNING.test(content)) await scanHtml(content, report);
    }
    else if (extension === "css") scanCss(content, report);
    else if (["js", "mjs"].includes(extension)) scanJs(content, report);
  }
  const all = [...warnings];
  if (all.length <= MAX_WARNINGS) return all;
  return [...all.slice(0, MAX_WARNINGS), `and ${all.length - MAX_WARNINGS} more like these`];
}

const EXPLAIN = {
  blocked: (url: string) => `${url} is blocked, because artifacts have no internet access. Put it in the artifact's own files.`,
  root: (url: string) => `${url} won't work, because it starts with "/". Use a relative path.`,
  link: (url: string) => `the link to ${url} won't open. Add target="_blank".`,
};

function check(url: string | null, report: Report): void {
  const trimmed = url?.trim() ?? "";
  if (EXTERNAL.test(trimmed)) report("blocked", trimmed);
  else if (isRoot(trimmed)) report("root", trimmed);
}

function scanCss(css: string, report: Report): void {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@namespace[^;]*;/gi, "");
  for (const [, url] of code.matchAll(CSS_URL)) check(url!, report);
}

function scanJs(js: string, report: Report): void {
  for (const [, url] of js.matchAll(JS_URL)) check(url!, report);
}

/** Import maps are the usual way to load libraries from a CDN as modules. */
function scanImportMap(json: string, report: Report): void {
  for (const [, url] of json.matchAll(/:\s*"([^"]*)"/g)) check(url!, report);
}

async function scanHtml(html: string, report: Report): Promise<void> {
  /** Text arrives in chunks, so it is collected until the element's text ends. */
  const collect = (scan: (text: string) => void) => {
    let buffer = "";
    return (chunk: Text) => {
      buffer += chunk.text;
      if (!chunk.lastInTextNode) return;
      scan(buffer);
      buffer = "";
    };
  };
  let scriptType = "";

  // Calling a handler costs far more CPU than matching a selector, and most URLs in a page
  // are fine. So the selectors for common attributes only pick URLs that could be a problem.
  const rewriter = new HTMLRewriter()
    .on('[src^="/"], [src^=" "], [src*="//"]', { element: (el) => check(el.getAttribute("src"), report) })
    .on("[poster]", { element: (el) => check(el.getAttribute("poster"), report) })
    .on("object[data]", { element: (el) => check(el.getAttribute("data"), report) })
    .on("[srcset]", {
      element(el) {
        for (const candidate of el.getAttribute("srcset")!.split(/,\s+/)) check(candidate.trim().split(/\s/)[0]!, report);
      },
    })
    .on('[style*="url(" i]', { element: (el) => scanCss(el.getAttribute("style")!.replaceAll("&quot;", '"'), report) })
    .on("link[href]", {
      element(el) {
        if (LOADING_RELS.test(el.getAttribute("rel") ?? "")) check(el.getAttribute("href"), report);
      },
    })
    .on("image, use", {
      element: (el) => check(el.getAttribute("href") ?? el.getAttribute("xlink:href"), report),
    })
    .on('a[href^="/"], a[href^=" "], a[href*="//"]:not([target="_blank" i]), area[href^="/"], area[href*="//"]', {
      element(el) {
        const url = el.getAttribute("href")!.trim();
        if (isRoot(url)) report("root", url);
        else if (EXTERNAL.test(url) && el.getAttribute("target")?.toLowerCase() !== "_blank") report("link", url);
      },
    })
    .on("style", { text: collect((css) => scanCss(css, report)) })
    .on("script", {
      element(el) {
        scriptType = (el.getAttribute("type") ?? "").trim().toLowerCase();
      },
      text: collect((text) => {
        if (scriptType === "importmap") scanImportMap(text, report);
        else if (scriptType === "" || scriptType === "module" || scriptType.endsWith("javascript")) scanJs(text, report);
      }),
    });
  // The handlers run as the output is read. Discard the chunks as they come instead of buffering the page.
  const output = rewriter.transform(new Response(html));
  await output.body?.pipeTo(new WritableStream());
}

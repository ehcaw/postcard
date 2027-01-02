/** The HTML shell of our own pages. Only the wrapper page and the front page have a script. The look is the artifacts' theme (docs/theme.md). */
import { APP_ORIGIN, wrapperCsp } from "@postcard/shared";
import { BRAND } from "./brand";
import { FONTS } from "./theme";
import css from "./theme/theme.css";

/** Both are outside /a/, so they load for everyone even if Cloudflare Access is put in front of that. */
const FONT_FOLDER = "/_theme/";
const BRAND_FOLDER = "/_brand/";

const ASSETS = new Map<string, string | ArrayBuffer>([
  ...Object.entries(FONTS).map(([name, bytes]) => [FONT_FOLDER + name, bytes] as const),
  ...Object.entries(BRAND).map(([name, body]) => [BRAND_FOLDER + name, body] as const),
]);
const ASSET_TYPES: Record<string, string> = { woff2: "font/woff2", svg: "image/svg+xml", png: "image/png" };

/** The font or brand file at this path, or null if there is none. */
export function assetResponse(path: string): Response | null {
  const asset = ASSETS.get(path);
  if (!asset) return null;
  return new Response(asset, {
    headers: {
      "content-type": ASSET_TYPES[path.split(".").pop()!]!,
      "x-content-type-options": "nosniff",
      "cache-control": "public, max-age=604800",
    },
  });
}

const ICONS = `<link rel="icon" type="image/png" sizes="180x180" href="${BRAND_FOLDER}icon.png">
<link rel="icon" type="image/svg+xml" sizes="any" href="${BRAND_FOLDER}icon.svg">
<link rel="apple-touch-icon" href="${BRAND_FOLDER}icon.png">`;

/** What chat apps and social sites show for a link. They need full URLs. */
const previewTags = (title: string, description: string, image: PreviewImage) => `
<meta property="og:type" content="website">
<meta property="og:site_name" content="Postcard">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:image" content="${escapeHtml(image.url)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${escapeHtml(image.alt)}">
<meta name="twitter:card" content="summary_large_image">`;

export type PreviewImage = { url: string; alt: string };

/** Our own picture: the bridge and the logo. */
export const BRAND_PREVIEW: PreviewImage = {
  url: `${APP_ORIGIN}${BRAND_FOLDER}link-preview.png`,
  alt: "A red suspension bridge over blue water, above the Postcard logo.",
};

const THEME = css.replace(/url\("([^"/:]+\.woff2)"\)/g, `url("${FONT_FOLDER}$1")`);

/** What our own pages need on top of the theme. The front page has its own (landing.ts). */
export const STYLE = `body { display: flex; flex-direction: column; max-width: none; height: 100vh; height: 100dvh; padding: 0; font-size: 14px; }
header { display: flex; align-items: center; gap: 4px 24px; padding: 8px 16px; border-bottom: 1px solid var(--s-hairline); }
header .logo { display: flex; flex: none; margin-right: -12px; color: var(--s-ink); }
header h1 { flex: 1; min-width: 0; margin: 0; font-size: 14px; line-height: 32px; letter-spacing: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
header form { display: flex; align-items: center; gap: 12px; min-width: 0; max-width: 50%; color: var(--s-ink-muted); }
header form span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
header button { flex: none; min-height: 32px; padding: 4px 12px; }
header .mode { width: 32px; padding: 0; }
header .report { flex: none; color: var(--s-ink-muted); }
header form + .report, header form + .share, header .report + .mode, header .share + .mode { margin-left: -12px; }
#share { position: fixed; inset: 56px 16px auto auto; width: min(360px, 100vw - 32px); max-height: calc(100dvh - 72px); margin: 0; padding: 12px; overflow: auto; border: 1px solid var(--s-hairline); border-radius: var(--s-radius); background: var(--s-canvas); color: var(--s-ink); box-shadow: var(--s-shadow); outline: none; }
#share form + form { margin-top: 12px; }
#share button, #share .add input, #share select { min-height: 32px; padding: 4px 12px; font-size: 14px; line-height: 20px; }
#share select { flex: none; width: auto; padding-inline: 8px; }
#share .add, #share .end { display: flex; gap: 12px; }
#share .add input { flex: 1; min-width: 0; padding-inline: 11px; }
#share .end { justify-content: space-between; }
#share ul { max-height: 160px; margin: 0; padding: 0; overflow: auto; list-style: none; }
#share li { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 0; }
#share li + li { margin-top: 12px; }
#share li span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#share li button { flex: none; }
/* Lines of text have about 4px of empty space above and below, so their gaps are smaller to look like 12px. */
#share fieldset { margin: -4px 0 8px; padding: 0; border: 0; }
#share legend { padding: 0 0 4px; font-size: 14px; line-height: 20px; font-weight: 500; }
#share fieldset label { display: flex; align-items: center; gap: 8px; margin: 0; font-weight: 400; line-height: 20px; }
#share fieldset label + label { margin-top: 4px; }
#share fieldset input { margin: 0; }
#toast { position: fixed; inset: auto 0 24px; width: fit-content; max-width: calc(100vw - 32px); margin: 0 auto; padding: 8px 16px; border: 0; border-radius: var(--s-radius); background: var(--s-ink); color: var(--s-canvas); overflow-wrap: anywhere; }
iframe { flex: 1; min-height: 0; width: 100%; border: 0; background: light-dark(#fff, var(--s-canvas)); }
main { margin: auto; padding: 24px; width: 100%; max-width: 520px; overflow-wrap: anywhere; }
main h1 { font-size: 26px; }
main p { margin: 0 0 16px; color: var(--s-ink-soft); }
main form { margin-top: 24px; }
main form.report label:has(input) { display: flex; align-items: baseline; gap: 8px; font-weight: 400; }
main form.report textarea { display: block; width: 100%; margin-bottom: 16px; }
/* Safari on iPhones zooms in on a field with smaller text. */
@media (pointer: coarse) { #share .add input { font-size: 16px; } }
@media (max-width: 600px) {
  header { flex-wrap: wrap; }
  #share { top: 88px; max-height: calc(100dvh - 104px); }
  /* The rest of the row, next to the 24px logo and its 12px gap. */
  header h1:has(+ form) { flex-basis: calc(100% - 36px); line-height: 24px; }
  header form { flex: 1; max-width: 100%; justify-content: space-between; }
}`;

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ESCAPES[c]!);

const scriptHashes = new Map<string, Promise<string>>();

/** For `scriptHash` below. Our scripts come from a few fixed strings, so cache per isolate. */
export function hashScript(script: string): Promise<string> {
  let hash = scriptHashes.get(script);
  if (!hash) {
    hash = crypto.subtle.digest("SHA-256", new TextEncoder().encode(script)).then((digest) =>
      btoa(String.fromCharCode(...new Uint8Array(digest))),
    );
    scriptHashes.set(script, hash);
  }
  return hash;
}

export type PageOptions = {
  /** Used in place of STYLE, after the theme. */
  css?: string;
  /** Text for search results and link previews. */
  description?: string;
  /** Fixes one mode. Otherwise the page follows the device. */
  mode?: "light" | "dark" | null;
  /** Adds a link preview with this picture (or ours, for `true`), the title, and the description. */
  preview?: boolean | PreviewImage;
  /** The SHA-256 of the only script in `body`, in base64. */
  scriptHash?: string;
  /** Lets that script send requests to our own origin. */
  connect?: boolean;
};

/** `title` is text; `body` is HTML. Search engines are kept out unless the caller removes X-Robots-Tag. */
export function page(env: Env, status: number, title: string, body: string, { mode, scriptHash, connect, css = STYLE, description, preview }: PageOptions = {}): Response {
  const html = `<!doctype html>
<html lang="en"${mode ? ` data-theme="${mode}"` : ""}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>${description ? `
<meta name="description" content="${escapeHtml(description)}">` : ""}${preview ? previewTags(title, description ?? "", preview === true ? BRAND_PREVIEW : preview) : ""}
${ICONS}
<style>
${THEME}
${css}
</style>
</head>
<body>
${body}
</body>
</html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": wrapperCsp(env.CONTENT_DOMAIN, scriptHash, connect),
      // Other sites get no referrer. "no-referrer" would make browsers send "Origin: null" with our own forms.
      "referrer-policy": "same-origin",
      "x-content-type-options": "nosniff",
      // Pages can hold a one-hour token or an email address.
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
    },
  });
}

/** A page with only a message. `title` and `text` are text; `extra` is HTML. */
export const message = (env: Env, status: number, title: string, text: string, extra = "") =>
  page(env, status, title, `<main class="s-center"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p>${extra}</main>`);

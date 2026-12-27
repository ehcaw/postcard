/** The HTML shell of our own pages. Only the wrapper page and the front page have a script. The look is the artifacts' theme (docs/theme.md). */
import { wrapperCsp } from "@postcard/shared";
import { FONTS } from "./theme";
import css from "./theme/theme.css";

/** Outside /a/, so the fonts load for everyone even if Cloudflare Access is put in front of that. */
const FONT_FOLDER = "/_theme/";

/** The font at this path, or null if there is none. */
export function fontResponse(path: string): Response | null {
  const name = path.startsWith(FONT_FOLDER) ? path.slice(FONT_FOLDER.length) : "";
  if (!Object.hasOwn(FONTS, name)) return null;
  return new Response(FONTS[name], {
    headers: {
      "content-type": "font/woff2",
      "x-content-type-options": "nosniff",
      "cache-control": "public, max-age=604800",
    },
  });
}

const THEME = css.replace(/url\("([^"/:]+\.woff2)"\)/g, `url("${FONT_FOLDER}$1")`);

/** What our own pages need on top of the theme. The front page has its own (landing.ts). */
const STYLE = `body { display: flex; flex-direction: column; max-width: none; height: 100vh; height: 100dvh; padding: 0; font-size: 14px; }
header { display: flex; align-items: center; gap: 4px 24px; padding: 8px 16px; border-bottom: 1px solid var(--s-hairline); }
header h1 { flex: 1; min-width: 0; margin: 0; font-size: 14px; line-height: 32px; letter-spacing: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
header form { display: flex; align-items: center; gap: 12px; min-width: 0; max-width: 50%; color: var(--s-ink-muted); }
header form span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
header button { flex: none; min-height: 32px; padding: 4px 12px; }
header .mode { width: 32px; padding: 0; }
header form + .mode { margin-left: -12px; }
iframe { flex: 1; min-height: 0; width: 100%; border: 0; background: light-dark(#fff, var(--s-canvas)); }
main { margin: auto; padding: 24px; width: 100%; max-width: 520px; overflow-wrap: anywhere; }
main h1 { font-size: 26px; }
main p { margin: 0 0 16px; color: var(--s-ink-soft); }
main form { margin-top: 24px; }
@media (max-width: 600px) {
  header { flex-wrap: wrap; }
  header h1:has(+ form) { flex-basis: 100%; line-height: 24px; }
  header form { flex: 1; max-width: 100%; justify-content: space-between; }
}`;

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ESCAPES[c]!);

/** For `scriptHash` below. */
export async function hashScript(script: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

export type PageOptions = {
  /** Used in place of STYLE, after the theme. */
  css?: string;
  /** Text for search results and link previews. */
  description?: string;
  /** Fixes one mode. Otherwise the page follows the device. */
  mode?: "light" | "dark" | null;
  /** The SHA-256 of the only script in `body`, in base64. */
  scriptHash?: string;
};

/** `title` is text; `body` is HTML. Search engines are kept out unless the caller removes X-Robots-Tag. */
export function page(env: Env, status: number, title: string, body: string, { mode, scriptHash, css = STYLE, description }: PageOptions = {}): Response {
  const html = `<!doctype html>
<html lang="en"${mode ? ` data-theme="${mode}"` : ""}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>${description ? `
<meta name="description" content="${escapeHtml(description)}">` : ""}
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
      "content-security-policy": wrapperCsp(env.CONTENT_DOMAIN, scriptHash),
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

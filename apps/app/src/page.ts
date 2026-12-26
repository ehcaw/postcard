/** The HTML shell of our own pages. They have no scripts. */
import { wrapperCsp } from "@postcard/shared";

const STYLE = `
  :root { color-scheme: light dark; --bg: #fafafa; --fg: #1a1a1a; --muted: #666; --line: #ddd; }
  @media (prefers-color-scheme: dark) { :root { --bg: #161616; --fg: #eee; --muted: #999; --line: #333; } }
  * { box-sizing: border-box; }
  body { margin: 0; height: 100vh; height: 100dvh; display: flex; flex-direction: column;
         background: var(--bg); color: var(--fg); font: 14px/1.4 system-ui, sans-serif; }
  header { padding: 8px 16px; border-bottom: 1px solid var(--line); display: flex; gap: 16px; align-items: center; }
  header h1 { flex: 1; min-width: 0; margin: 0; font-size: 15px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  iframe { flex: 1; min-height: 0; width: 100%; border: 0; background: #fff; }
  main { margin: auto; padding: 24px; max-width: 420px; text-align: center; }
  main h1 { margin: 0 0 8px; font-size: 20px; }
  main p { margin: 0; color: var(--muted); }
  main p + p, main form { margin-top: 16px; }
  a { color: inherit; }
  form { margin: 0; color: var(--muted); }
  button { font: inherit; color: var(--fg); background: none; border: 1px solid var(--line); border-radius: 6px; padding: 4px 10px; cursor: pointer; }`;

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ESCAPES[c]!);

/** `title` is text; `body` is HTML. */
export function page(env: Env, status: number, title: string, body: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${STYLE}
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
      "content-security-policy": wrapperCsp(env.CONTENT_DOMAIN),
      // Other sites get no referrer. "no-referrer" would make browsers send "Origin: null" with our own forms.
      "referrer-policy": "same-origin",
      "x-content-type-options": "nosniff",
      // Pages can hold a one-hour token or an email address.
      "cache-control": "no-store",
    },
  });
}

/** A page with only a message. `title` and `text` are text; `extra` is HTML. */
export const message = (env: Env, status: number, title: string, text: string, extra = "") =>
  page(env, status, title, `<main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p>${extra}</main>`);

/**
 * The page behind a share link, /a/<id> (DESIGN.md, "Viewing an artifact").
 *
 * It signs a fresh token on every load and shows the artifact in a sandboxed
 * iframe on the artifact's own subdomain. It has no scripts.
 */
import { ID_PATTERN, IFRAME_SANDBOX, importTokenPrivateKey, signToken, wrapperCsp } from "@shard/shared";
import { hasAccessLogin } from "./access";
import { protoWrapper } from "./proto";

const STYLE = `
  :root { color-scheme: light dark; --bg: #fafafa; --fg: #1a1a1a; --muted: #666; --line: #ddd; }
  @media (prefers-color-scheme: dark) { :root { --bg: #161616; --fg: #eee; --muted: #999; --line: #333; } }
  * { box-sizing: border-box; }
  body { margin: 0; height: 100vh; height: 100dvh; display: flex; flex-direction: column;
         background: var(--bg); color: var(--fg); font: 14px/1.4 system-ui, sans-serif; }
  header { padding: 8px 16px; border-bottom: 1px solid var(--line); }
  header h1 { margin: 0; font-size: 15px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  iframe { flex: 1; min-height: 0; width: 100%; border: 0; background: #fff; }
  main { margin: auto; padding: 24px; max-width: 420px; text-align: center; }
  main h1 { margin: 0 0 8px; font-size: 20px; }
  main p { margin: 0; color: var(--muted); }`;

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ESCAPES[c]!);

/** `title` is text; `body` is HTML. */
function page(env: Env, status: number, title: string, body: string): Response {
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
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      // The page holds a one-hour token.
      "cache-control": "no-store",
    },
  });
}

const message = (env: Env, status: number, title: string, text: string) =>
  page(env, status, title, `<main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p></main>`);

async function artifactPage(env: Env, id: string): Promise<Response> {
  const artifact = ID_PATTERN.test(id)
    ? await env.DB.prepare(
        "SELECT content_id, title, current_version_id FROM artifacts WHERE id = ? AND deleted_at IS NULL",
      )
        .bind(id)
        .first<{ content_id: string; title: string; current_version_id: string | null }>()
    : null;
  if (!artifact?.current_version_id) {
    return message(env, 404, "Artifact not found", "It may have been deleted, or the link may be incomplete.");
  }

  const key = await importTokenPrivateKey(env.TOKEN_PRIVATE_KEY);
  const token = await signToken(key, artifact.content_id, artifact.current_version_id);
  const src = `https://${artifact.content_id}.${env.CONTENT_DOMAIN}/t/${token}/index.html`;
  const title = escapeHtml(artifact.title);
  return page(
    env,
    200,
    artifact.title,
    `<header><h1>${title}</h1></header>
<iframe src="${escapeHtml(src)}" sandbox="${IFRAME_SANDBOX}" referrerpolicy="no-referrer" title="${title}"></iframe>`,
  );
}

/** Handles /a and everything under it. Nothing here runs without an Access login. */
export async function handleArtifactRoute(request: Request, url: URL, env: Env): Promise<Response> {
  try {
    if (!(await hasAccessLogin(request, env))) {
      return message(env, 403, "Sign-in needed", "Reload the page to sign in again.");
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      const res = message(env, 405, "Method not allowed", "This page can only be viewed.");
      res.headers.set("allow", "GET, HEAD");
      return res;
    }
    // Ticket 3 prototype, kept until its Safari and Firefox checks are done.
    if (url.pathname === "/a/proto") return await protoWrapper(url, env);
    return await artifactPage(env, url.pathname.slice("/a/".length).replace(/\/$/, ""));
  } catch (err) {
    console.error("wrapper page failed", err);
    return message(env, 503, "Something went wrong", "Try again in a moment.");
  }
}

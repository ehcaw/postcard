/**
 * Ticket 3 prototype wrapper: /a/proto?c=<content_id>&ttl=<seconds>
 *
 * Signs a stand-in token on every load and shows the hard-coded test page in
 * a sandboxed iframe on <content_id>.<CONTENT_DOMAIN>. Real artifacts use wrapper.ts.
 */
import { CONTENT_ID_PATTERN, IFRAME_SANDBOX, signProtoToken, wrapperCsp } from "@shard/shared";

const DEFAULT_CONTENT_ID = "proto1";
const MAX_TTL = 3600;
const MIN_TTL = 15;

export async function protoWrapper(url: URL, env: Env): Promise<Response> {
  const c = url.searchParams.get("c") ?? DEFAULT_CONTENT_ID;
  if (!CONTENT_ID_PATTERN.test(c)) {
    return new Response("bad content id\n", { status: 400, headers: { "content-type": "text/plain" } });
  }
  const ttlParam = Number(url.searchParams.get("ttl") ?? MAX_TTL);
  const ttl = Number.isFinite(ttlParam) ? Math.min(MAX_TTL, Math.max(MIN_TTL, Math.floor(ttlParam))) : MAX_TTL;
  const exp = Math.floor(Date.now() / 1000) + ttl;

  const token = await signProtoToken(env.PROTO_TOKEN_KEY, { c, v: "proto", exp });
  const src = `https://${c}.${env.CONTENT_DOMAIN}/p/${token}/index.html`;
  const other = c === DEFAULT_CONTENT_ID ? "proto2" : DEFAULT_CONTENT_ID;

  // Every value in the page is either a constant or matched [a-z0-9] / digits above,
  // and the token is base64url, so nothing here needs HTML escaping.
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Shard prototype: ${c}</title>
<style>
  :root { color-scheme: light dark; --bg: #fafafa; --fg: #1a1a1a; --muted: #666; --line: #ddd; }
  @media (prefers-color-scheme: dark) { :root { --bg: #161616; --fg: #eee; --muted: #999; --line: #333; } }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 14px/1.4 system-ui, sans-serif;
         display: flex; flex-direction: column; height: 100dvh; }
  header { padding: 8px 16px; border-bottom: 1px solid var(--line); display: flex; gap: 16px; flex-wrap: wrap; align-items: baseline; }
  header b { font-size: 15px; }
  header span, header a { color: var(--muted); }
  iframe { flex: 1; width: 100%; border: 0; background: #fff; }
</style>
</head>
<body>
<header>
  <b>Prototype &middot; ${c}</b>
  <span>token expires in ${ttl}s</span>
  <a href="/a/proto?c=${c}&amp;ttl=60">60s token</a>
  <a href="/a/proto?c=${other}">open ${other}</a>
</header>
<iframe src="${src}" sandbox="${IFRAME_SANDBOX}" referrerpolicy="no-referrer" title="Artifact ${c}"></iframe>
</body>
</html>`;

  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": wrapperCsp(env.CONTENT_DOMAIN),
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}

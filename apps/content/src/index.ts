import {
  CONTENT_ID_PATTERN,
  json,
  setContentSecurityHeaders,
  verifyProtoToken,
  type HealthBody,
} from "@shard/shared";

/** Prototype files live here in R2. Ticket 6 replaces this with manifests. */
const PROTO_PREFIX = "proto/";

/** Path segments allowed in the prototype. Ticket 4 owns the real path rules. */
const SAFE_PATH = /^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*)(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;

function withSecurityHeaders(res: Response): Response {
  const out = new Response(res.body, res);
  setContentSecurityHeaders(out.headers);
  return out;
}

function error(status: number, message: string): Response {
  return withSecurityHeaders(
    new Response(message + "\n", {
      status,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    }),
  );
}

/** The content_id is the first label of `<content_id>.<CONTENT_DOMAIN>`. */
function contentIdFromHost(hostname: string, contentDomain: string): string | null {
  const suffix = "." + contentDomain;
  if (!hostname.endsWith(suffix)) return null;
  const label = hostname.slice(0, -suffix.length);
  return CONTENT_ID_PATTERN.test(label) ? label : null;
}

async function serveSigned(url: URL, env: Env): Promise<Response> {
  // /t/<token>/<path>
  const match = /^\/t\/([^/]+)\/(.*)$/.exec(url.pathname);
  if (!match) return error(404, "not found");
  const [, token, path] = match as unknown as [string, string, string];

  const contentId = contentIdFromHost(url.hostname, env.CONTENT_DOMAIN);
  if (!contentId) return error(404, "not found");

  const result = await verifyProtoToken(env.PROTO_TOKEN_KEY, token);
  if (!result.ok) return error(403, `token ${result.reason}`);
  if (result.payload.c !== contentId) return error(403, "token is for another artifact");

  if (!SAFE_PATH.test(path)) return error(404, "not found");
  const object = await env.FILES.get(PROTO_PREFIX + path);
  if (!object) return error(404, "not found");

  const headers = new Headers();
  headers.set("content-type", object.httpMetadata?.contentType ?? "application/octet-stream");
  headers.set("etag", object.httpEtag);
  // The token is in the URL, so each page load gets fresh URLs. Private: never in a shared cache.
  headers.set("cache-control", "private, max-age=300");
  return withSecurityHeaders(new Response(object.body, { headers }));
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method !== "GET" && request.method !== "HEAD") {
      return error(405, "method not allowed");
    }

    if (url.pathname === "/health") {
      // Touch R2 so a broken binding shows up here. Reads only.
      await env.FILES.head("health");
      const body: HealthBody = { ok: true, service: "content" };
      return withSecurityHeaders(json(body));
    }

    if (url.pathname.startsWith("/t/")) return serveSigned(url, env);

    return error(404, "not found");
  },
} satisfies ExportedHandler<Env>;

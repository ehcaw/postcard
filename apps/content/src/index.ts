import { json, setContentSecurityHeaders, verifyProtoToken, type HealthBody } from "@shard/shared";
import { contentIdFromHost, errorResponse, serveFile } from "./serve";

/** Ticket 3 prototype files live here in R2. */
const PROTO_PREFIX = "proto/";

/** Path segments allowed in the prototype. */
const SAFE_PROTO_PATH = /^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*)(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;

function withSecurityHeaders(res: Response): Response {
  const out = new Response(res.body, res);
  setContentSecurityHeaders(out.headers);
  return out;
}

/**
 * Ticket 3 prototype: /p/<token>/<path>, with the stand-in HMAC token and files under proto/.
 * Kept only until the Safari and Firefox checks in DESIGN.md are done, then removed with /a/proto.
 */
async function serveProto(url: URL, env: Env): Promise<Response> {
  const match = /^\/p\/([^/]+)\/(.*)$/.exec(url.pathname);
  if (!match) return errorResponse(404, "not found");
  const [, token, path] = match as unknown as [string, string, string];

  const contentId = contentIdFromHost(url.hostname, env.CONTENT_DOMAIN);
  if (!contentId) return errorResponse(404, "not found");

  const result = await verifyProtoToken(env.PROTO_TOKEN_KEY, token);
  if (!result.ok) return errorResponse(403, `token ${result.reason}`);
  if (result.payload.c !== contentId) return errorResponse(403, "token is for another artifact");

  if (!SAFE_PROTO_PATH.test(path)) return errorResponse(404, "not found");
  const object = await env.FILES.get(PROTO_PREFIX + path);
  if (!object) return errorResponse(404, "not found");

  const headers = new Headers();
  headers.set("content-type", object.httpMetadata?.contentType ?? "application/octet-stream");
  headers.set("etag", object.httpEtag);
  headers.set("cache-control", "private, max-age=300");
  return new Response(object.body, { headers });
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);

  if (request.method !== "GET" && request.method !== "HEAD") {
    return errorResponse(405, "method not allowed");
  }

  // A service worker could answer its page's own requests, and so serve pages without our
  // security headers. Browsers always mark the request for a service worker's script.
  if (request.headers.has("service-worker")) return errorResponse(403, "service workers are not allowed");

  if (url.pathname === "/health") {
    // Touch R2 so a broken binding shows up here. Reads only.
    await env.FILES.head("health");
    const body: HealthBody = { ok: true, service: "content" };
    return json(body);
  }

  if (url.pathname.startsWith("/t/")) return serveFile(request, url, env);
  if (url.pathname.startsWith("/p/")) return serveProto(url, env);

  return errorResponse(404, "not found");
}

export default {
  async fetch(request, env): Promise<Response> {
    let res: Response;
    try {
      res = await route(request, env);
    } catch (err) {
      console.error(err);
      res = errorResponse(500, "internal error");
    }
    // Every response, including errors, gets the security headers.
    return withSecurityHeaders(res);
  },
} satisfies ExportedHandler<Env>;

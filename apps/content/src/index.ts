import { json, setContentSecurityHeaders, type HealthBody } from "@postcard/shared";
import { errorResponse, serveFile } from "./serve";

function withSecurityHeaders(res: Response): Response {
  const out = new Response(res.body, res);
  setContentSecurityHeaders(out.headers);
  return out;
}

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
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

  if (url.pathname.startsWith("/t/")) return serveFile(request, url, env, ctx);

  return errorResponse(404, "not found");
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    let res: Response;
    try {
      res = await route(request, env, ctx);
    } catch (err) {
      console.error(err);
      res = errorResponse(500, "internal error");
    }
    // Every response, including errors, gets the security headers.
    return withSecurityHeaders(res);
  },
} satisfies ExportedHandler<Env>;

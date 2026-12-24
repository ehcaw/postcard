import { json, type HealthBody } from "@postcard/shared";
import { handleMcp } from "./mcp";
import { handleArtifactRoute } from "./wrapper";

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      // Touch D1 so a broken binding shows up here.
      await env.DB.prepare("select 1").first();
      const body: HealthBody = { ok: true, service: "app" };
      return json(body);
    }

    if (url.pathname === "/a" || url.pathname.startsWith("/a/")) return handleArtifactRoute(request, url, env);

    if (url.pathname === "/mcp") return handleMcp(request, env);

    return json({ error: "not found" }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;

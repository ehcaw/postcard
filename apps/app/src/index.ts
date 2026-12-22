import { json, type HealthBody } from "@shard/shared";
import { protoWrapper } from "./proto";

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      // Touch D1 so a broken binding shows up here.
      await env.DB.prepare("select 1").first();
      const body: HealthBody = { ok: true, service: "app" };
      return json(body);
    }

    // Ticket 3 prototype. Behind Cloudflare Access like the rest of /a/*.
    if (url.pathname === "/a/proto") return protoWrapper(url, env);

    return json({ error: "not found" }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;

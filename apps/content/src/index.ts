import { json, type HealthBody } from "@shard/shared";

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      // Touch R2 so a broken binding shows up here. Reads only.
      await env.FILES.head("health");
      const body: HealthBody = { ok: true, service: "content" };
      return json(body);
    }

    // Ticket 6 adds signed-token file serving here.
    return json({ error: "not found" }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;

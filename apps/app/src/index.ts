import { json, type HealthBody } from "@postcard/shared";
import { handleConfirmRoute } from "./confirm";
import { handleDashboardRoute } from "./dashboard";
import { landingPage } from "./landing";
import { handleAuthRoute } from "./login";
import { handleLiveRoute } from "./live";
import { handleMcp } from "./mcp";
import { handleOgRoute, OG_FOLDER } from "./og";
import { METADATA_PATHS, resourceMetadata } from "./mcp-login";
import { isSameOrigin } from "./origin";
import { assetResponse, message } from "./page";
import { purgeDeleted } from "./purge";
import { handleReportRoute } from "./report-page";
import { handleUpload } from "./uploads";
import { handleShareRoute } from "./share-panel";
import { SKILL_PATHS, skillResponse } from "./skill";
import { warmUp } from "./warm-up";
import { handleArtifactRoute } from "./wrapper";

// Cloudflare finds a Durable Object's class among the exports of this file.
export { Room } from "./room";

// Not awaited, so that a warm-up that hangs can't stop the Worker from starting.
void warmUp();

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      // Touch D1 so a broken binding shows up here.
      await env.DB.prepare("select 1").first();
      const body: HealthBody = { ok: true, service: "app" };
      return json(body);
    }

    if (url.pathname === "/mcp") return handleMcp(request, env);
    if (url.pathname.startsWith("/upload/")) return handleUpload(request, url, env);
    if (METADATA_PATHS.includes(url.pathname)) return resourceMetadata(env);
    // Public and cookie-free, like /mcp and the metadata routes.
    if (SKILL_PATHS.includes(url.pathname)) return skillResponse(request);

    // Everything below uses cookies, so another site must not be able to change anything through them.
    if (request.method !== "GET" && request.method !== "HEAD" && !isSameOrigin(request, env)) {
      return message(env, 403, "Request refused", "It came from another site.");
    }

    const asset = assetResponse(url.pathname);
    if (asset) return asset;

    if (url.pathname.startsWith(OG_FOLDER)) return handleOgRoute(request, url, env, ctx);

    if (url.pathname === "/" && (request.method === "GET" || request.method === "HEAD")) return landingPage(env);

    if (url.pathname.startsWith("/auth/")) return handleAuthRoute(request, url, env);

    if (url.pathname === "/a" || url.pathname.startsWith("/a/")) return handleArtifactRoute(request, url, env);

    if (url.pathname.startsWith("/live/")) return handleLiveRoute(request, url, env);
    if (url.pathname === "/dashboard" || url.pathname.startsWith("/dashboard/")) return handleDashboardRoute(request, url, env);

    if (url.pathname.startsWith("/confirm/")) return handleConfirmRoute(request, url, env);

    if (url.pathname.startsWith("/report/")) return handleReportRoute(request, url, env);

    if (url.pathname.startsWith("/share/")) return handleShareRoute(request, url, env);

    return json({ error: "not found" }, { status: 404 });
  },

  /** Once a day (wrangler.jsonc). An error here marks the run as failed in Cloudflare's dashboard. */
  async scheduled(_controller, env): Promise<void> {
    const erased = await purgeDeleted(env);
    if (erased > 0) console.log(`erased the files of ${erased} deleted artifacts`);
  },
} satisfies ExportedHandler<Env>;

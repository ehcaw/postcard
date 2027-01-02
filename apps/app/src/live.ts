/**
 * /live/<id>: what an open artifact page asks to stay up to date (DESIGN.md, "Editing together").
 *
 * A WebSocket request connects it to the artifact's room as a viewer. A plain GET returns the live
 * version, with a fresh link to it. Both check access again, in the same way as the page itself.
 */
import { ENTRY_PATH, importTokenPrivateKey, json, signToken } from "@postcard/shared";
import { isSameOrigin } from "./origin";
import { authorize } from "./permissions";
import { isLimited, visitorIp } from "./rate-limit";
import { findSession } from "./sessions";
import { isSocketRequest, joinRoom, refuseSocket } from "./socket";

const PREFIX = "/live/";
export const livePath = (artifactId: string) => PREFIX + artifactId;

/** A link to a version's entry page, for the iframe. It works for an hour. The caller has checked access. */
export async function signedSource(env: Env, contentId: string, versionId: string): Promise<string> {
  const key = await importTokenPrivateKey(env.TOKEN_PRIVATE_KEY);
  const token = await signToken(key, contentId, versionId);
  return `https://${contentId}.${env.CONTENT_DOMAIN}/t/${token}/${ENTRY_PATH}`;
}

const answer = (status: number, body: unknown) =>
  json(body, { status, headers: { "cache-control": "no-store", "x-robots-tag": "noindex" } });

export async function handleLiveRoute(request: Request, url: URL, env: Env): Promise<Response> {
  try {
    if (request.method !== "GET") {
      const res = answer(405, { error: "method not allowed" });
      res.headers.set("allow", "GET");
      return res;
    }
    const connecting = isSocketRequest(request);
    // Browsers let any site open a WebSocket to us, with our cookies. index.ts only checks the Origin of a POST.
    if (connecting && !isSameOrigin(request, env)) return answer(403, { error: "it came from another site" });
    if (await isLimited(env.LIVE_LIMIT, visitorIp(request))) return answer(429, { error: "too many requests" });

    const id = url.pathname.slice(PREFIX.length);
    const session = await findSession(env.DB, request);
    const found = await authorize(env.DB, session?.user ?? null, "view", id);
    const version = found.ok ? found.artifact.liveVersionId : null;
    if (!found.ok || !version) {
      // One answer for all of these, so it doesn't reveal a private artifact. The page reloads to show why.
      return connecting ? refuseSocket() : answer(404, { error: "not found" });
    }

    if (connecting) {
      const behind = url.searchParams.get("version") !== version;
      return await joinRoom(env.ROOM.getByName(id), behind ? { role: "viewer", behind: "1" } : { role: "viewer" });
    }
    return answer(200, { version, src: await signedSource(env, found.artifact.contentId, version) });
  } catch (err) {
    console.error("live update failed", err);
    return answer(503, { error: "something went wrong" });
  }
}

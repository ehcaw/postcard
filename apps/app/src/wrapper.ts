/**
 * The page behind a share link, /a/<id> (DESIGN.md, "Viewing an artifact").
 *
 * It signs a fresh token on every load and shows the artifact in a sandboxed
 * iframe on the artifact's own subdomain. It has no scripts.
 */
import { ENTRY_PATH, IFRAME_SANDBOX, importTokenPrivateKey, signToken } from "@postcard/shared";
import { hasAccessLogin } from "./access";
import { accountForm, signInLink, switchForm } from "./login";
import { escapeHtml, message, page } from "./page";
import { authorize } from "./permissions";
import { findSession } from "./sessions";
import { findOwner } from "./users";

/**
 * For anyone who can't view the artifact. This knows only the URL and the login, not whether the
 * artifact exists, so a private one can't be told from a missing one.
 */
function refused(env: Env, path: string, signedIn: boolean, email: string | undefined): Response {
  if (!signedIn) {
    return message(
      env, 403, "Sign-in needed", "You need to sign in to open this page.", signInLink(path, "Sign in"),
    );
  }
  return message(
    env,
    404,
    "Artifact not found",
    "It may have been deleted, the link may be incomplete, or this account may not have access.",
    email === undefined ? "" : switchForm(email, path),
  );
}

/** Handles /a and everything under it. */
export async function handleArtifactRoute(request: Request, url: URL, env: Env): Promise<Response> {
  try {
    if (request.method !== "GET" && request.method !== "HEAD") {
      const res = message(env, 405, "Method not allowed", "This page can only be viewed.");
      res.headers.set("allow", "GET, HEAD");
      return res;
    }
    // A web login wins, so that it can be tried while Access is still on (ticket 24). Access only lets the owner in.
    const session = await findSession(env.DB, request);
    const user = session?.user ?? ((await hasAccessLogin(request, env)) ? await findOwner(env.DB) : null);

    const found = await authorize(env.DB, user, "view", url.pathname.slice("/a/".length).replace(/\/$/, ""));
    if (!found.ok || !found.artifact.liveVersionId) {
      return refused(env, url.pathname, user !== null, session?.email);
    }

    const { artifact } = found;
    const key = await importTokenPrivateKey(env.TOKEN_PRIVATE_KEY);
    const token = await signToken(key, artifact.contentId, found.artifact.liveVersionId);
    const src = `https://${artifact.contentId}.${env.CONTENT_DOMAIN}/t/${token}/${ENTRY_PATH}`;
    const title = escapeHtml(artifact.title);
    const res = page(
      env,
      200,
      artifact.title,
      `<header><h1>${title}</h1>${session ? accountForm(session.email) : ""}</header>
<iframe src="${escapeHtml(src)}" sandbox="${IFRAME_SANDBOX}" referrerpolicy="no-referrer" title="${title}"></iframe>`,
    );
    if (artifact.visibility === "public") res.headers.delete("x-robots-tag");
    return res;
  } catch (err) {
    console.error("wrapper page failed", err);
    return message(env, 503, "Something went wrong", "Try again in a moment.");
  }
}

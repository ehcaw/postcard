/**
 * The page behind a share link, /a/<id> (DESIGN.md, "Viewing an artifact").
 *
 * It signs a fresh token on every load and shows the artifact in a sandboxed
 * iframe on the artifact's own subdomain. It has no scripts.
 */
import { ENTRY_PATH, IFRAME_SANDBOX, importTokenPrivateKey, signToken } from "@postcard/shared";
import { hasAccessLogin } from "./access";
import { accountForm, signInLink } from "./login";
import { escapeHtml, message, page } from "./page";
import { authorize } from "./permissions";
import { findSession } from "./sessions";
import { findOwner, type User } from "./users";

/** `account` is HTML that shows who is signed in. */
async function artifactPage(env: Env, user: User, account: string, id: string): Promise<Response> {
  const found = await authorize(env.DB, user, "view", id);
  // Someone without access gets the same page as for an ID that doesn't exist.
  if (!found.ok || !found.artifact.liveVersionId) {
    return message(env, 404, "Artifact not found", "It may have been deleted, or the link may be incomplete.", account);
  }

  const { artifact } = found;
  const key = await importTokenPrivateKey(env.TOKEN_PRIVATE_KEY);
  const token = await signToken(key, artifact.contentId, found.artifact.liveVersionId);
  const src = `https://${artifact.contentId}.${env.CONTENT_DOMAIN}/t/${token}/${ENTRY_PATH}`;
  const title = escapeHtml(artifact.title);
  return page(
    env,
    200,
    artifact.title,
    `<header><h1>${title}</h1>${account}</header>
<iframe src="${escapeHtml(src)}" sandbox="${IFRAME_SANDBOX}" referrerpolicy="no-referrer" title="${title}"></iframe>`,
  );
}

/** Handles /a and everything under it. Nothing here runs without a login. */
export async function handleArtifactRoute(request: Request, url: URL, env: Env): Promise<Response> {
  try {
    // A web login wins, so that it can be tried while Access is still on (ticket 24). Access only lets the owner in.
    const session = await findSession(env.DB, request);
    if (!session && !(await hasAccessLogin(request, env))) {
      return message(
        env, 403, "Sign-in needed", "You need to sign in to open this page.", signInLink(url.pathname, "Sign in"),
      );
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      const res = message(env, 405, "Method not allowed", "This page can only be viewed.");
      res.headers.set("allow", "GET, HEAD");
      return res;
    }
    const user = session?.user ?? (await findOwner(env.DB));
    const account = session ? accountForm(session.email) : "";
    return await artifactPage(env, user, account, url.pathname.slice("/a/".length).replace(/\/$/, ""));
  } catch (err) {
    console.error("wrapper page failed", err);
    return message(env, 503, "Something went wrong", "Try again in a moment.");
  }
}

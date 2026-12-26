/**
 * The page where the creator confirms that more people may open an artifact, /confirm/<request id>
 * (DESIGN.md, "Visibility"). Opening it changes nothing; its button does.
 *
 * Only a web session counts here. An agent has an MCP token, which isn't one.
 */
import { shareUrl } from "./library";
import { signInLink, switchForm } from "./login";
import { appOrigin } from "./origin";
import { escapeHtml, message } from "./page";
import type { Visibility } from "./permissions";
import { findSession } from "./sessions";
import { confirmRequest, findRequest } from "./visibility";

const PREFIX = "/confirm/";

export const confirmUrl = (env: Env, requestId: string) => `${appOrigin(env)}${PREFIX}${requestId}`;

const WHO: Record<Visibility, string> = {
  private: "Only you, and people you shared it with, can open it.",
  unlisted: "Anyone with the link can open it, without signing in. Search engines are asked not to list it.",
  public: "Anyone can open it, without signing in, and search engines may list it.",
};

/** Handles everything under /confirm/. The caller has checked the Origin of a POST. */
export async function handleConfirmRoute(request: Request, url: URL, env: Env): Promise<Response> {
  try {
    const confirming = request.method === "POST";
    if (!confirming && request.method !== "GET" && request.method !== "HEAD") {
      const res = message(env, 405, "Method not allowed", "Open this page in a browser.");
      res.headers.set("allow", "GET, HEAD, POST");
      return res;
    }

    const session = await findSession(env.DB, request);
    if (!session) {
      return message(
        env, 403, "Sign-in needed", "You need to sign in to confirm this change.", signInLink(url.pathname, "Sign in"),
      );
    }

    const id = url.pathname.slice(PREFIX.length).replace(/\/$/, "");
    const found = await (confirming ? confirmRequest : findRequest)(env.DB, session.user, id);
    if (!found) {
      // One answer for all of these, so it doesn't reveal other people's requests.
      return message(
        env,
        404,
        "Nothing to confirm",
        "This link may have expired, been used, or been replaced by a newer one, or it may belong to another account.",
        switchForm(session.email, url.pathname),
      );
    }

    if (confirming) {
      return message(
        env, 200, `Now ${found.to}`, `“${found.title}” is ${found.to}. ${WHO[found.to]}`,
        `<p><a class="s-btn" href="${escapeHtml(new URL(shareUrl(found.artifactId)).pathname)}">Open it</a></p>`,
      );
    }
    return message(
      env,
      200,
      `Make this ${found.to}?`,
      `“${found.title}” is ${found.from} now.`,
      `<p>${escapeHtml(`If you make it ${found.to}: ${WHO[found.to]}`)}</p>
<p>This includes any later versions, until you change it back. If you didn't ask for this, close this page.</p>
<form method="post" action="${escapeHtml(url.pathname)}"><button class="s-btn">Make ${found.to}</button></form>`,
    );
  } catch (err) {
    console.error("confirmation page failed", err);
    return message(env, 503, "Something went wrong", "Check the artifact's visibility, then try again.");
  }
}

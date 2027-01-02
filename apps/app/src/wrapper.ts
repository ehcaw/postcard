/**
 * The page behind a share link, /a/<id> (DESIGN.md, "Viewing an artifact").
 *
 * It signs a fresh token on every load and shows the artifact in a sandboxed
 * iframe on the artifact's own subdomain. Its only script has the light and dark button and,
 * for the creator, the Share popover.
 */
import { IFRAME_SANDBOX } from "@postcard/shared";
import logo from "./brand/logo.svg";
import { signedSource } from "./live";
import { accountForm, signInLink, switchForm } from "./login";
import { canDraw, FORMAT_NAMES, ogImageUrl, versionLine } from "./og";
import { BRAND_PREVIEW, escapeHtml, hashScript, message, page, type PreviewImage } from "./page";
import { authorize, can, type Authorized } from "./permissions";
import { reportPath } from "./report-page";
import { findSession, readCookie } from "./sessions";
import { SHARE_BUTTON, sharePopover } from "./share-panel";
import shareJs from "./theme/share.js";
import toggleJs from "./theme/toggle.js";

/** Set by toggle.js, so that the page has the chosen mode from the start. */
const MODE_COOKIE = "__Host-theme";

export function chosenMode(request: Request): "light" | "dark" | null {
  const mode = readCookie(request, MODE_COOKIE);
  return mode === "light" || mode === "dark" ? mode : null;
}

export const MODE_BUTTON = `<button type="button" class="mode" aria-label="Switch between light and dark" title="Switch between light and dark"><svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22c5.52 0 10-4.48 10-10S17.52 2 12 2 2 6.48 2 12s4.48 10 10 10zm1-17.93c3.94.49 7 3.86 7 7.93s-3.06 7.44-7 7.93V4.07z" fill="currentColor"/></svg></button>`;

/** Goes to the dashboard for people who can make artifacts, and to the front page for everyone else. */
export const logoLink = (href: "/" | "/dashboard") =>
  `<a class="logo" href="${href}" aria-label="${href === "/" ? "Postcard" : "Your artifacts"}" title="${href === "/" ? "Postcard" : "Your artifacts"}">${logo.trim()}</a>`;

/** Outer links like /a/<id>#3 and /a/<id>#t=12 pass the hash to the animation inside the iframe. */
const HASH_SCRIPT = `
(() => {
  const iframe = document.querySelector("iframe");
  if (!iframe) return;
  const base = iframe.getAttribute("src").split("#")[0];
  let current = iframe.getAttribute("src");
  // Before the first load, setting src adds no history entry.
  if (location.hash) {
    current = base + location.hash;
    iframe.setAttribute("src", current);
  }
  // Later changes are same-document navigations of the frame: an empty hash becomes "#", so the
  // frame doesn't reload with its (possibly expired) token, and replace() adds no history entry.
  addEventListener("hashchange", () => {
    const next = base + (location.hash || "#");
    if (next === current) return;
    current = next;
    try {
      iframe.contentWindow.location.replace(next);
    } catch {
      iframe.setAttribute("src", next);
    }
  });
})();`;

/**
 * For anyone who can't view the artifact. `email` is undefined when signed out.
 *
 * Unless it was taken down, this uses only the URL and the login, not whether the artifact exists,
 * so a private one can't be told from a missing one. authorize() says "taken-down" only to people
 * who could view it before.
 */
export function refusedPage(env: Env, path: string, email: string | undefined, found: Authorized): Response {
  if (!found.ok && found.error === "taken-down") {
    // Only the creator gets the reason.
    const text = found.reason === undefined ? "Postcard's owner took it down." : "Postcard's owner took it down. The reason:";
    const reason = found.reason ? `<p>${escapeHtml(found.reason)}</p>` : "";
    return message(env, 410, "This page was taken down", text, reason);
  }
  if (email === undefined) {
    return message(
      env, 403, "Sign-in needed", "You need to sign in to open this page.", signInLink(path, "Sign in"),
    );
  }
  return message(
    env,
    404,
    "Artifact not found",
    "It may have been deleted, the link may be incomplete, or this account may not have access.",
    switchForm(email, path),
  );
}

/**
 * The link preview of an artifact that a chat app's crawler can open, or nothing for a private one,
 * which crawlers can't see anyway. A title the picture's font can't draw gets our own picture.
 */
async function artifactPreview(db: D1Database, id: string, artifact: Authorized & { ok: true }): Promise<{ preview?: PreviewImage; description?: string }> {
  const { title, format, visibility, liveVersionId } = artifact.artifact;
  if (visibility === "private" || !liveVersionId) return {};
  const version = await db
    .prepare("SELECT number, created_at AS createdAt FROM versions WHERE id = ?1")
    .bind(liveVersionId)
    .first<{ number: number; createdAt: number }>();
  if (!version) return {};
  const name = FORMAT_NAMES[format];
  const preview = canDraw(title) ? { url: ogImageUrl(id, liveVersionId), alt: `${name}: ${title}` } : BRAND_PREVIEW;
  return { preview, description: `${name} · ${versionLine(version.number, version.createdAt)}` };
}

/** Handles /a and everything under it. */
export async function handleArtifactRoute(request: Request, url: URL, env: Env): Promise<Response> {
  try {
    if (request.method !== "GET" && request.method !== "HEAD") {
      const res = message(env, 405, "Method not allowed", "This page can only be viewed.");
      res.headers.set("allow", "GET, HEAD");
      return res;
    }
    const id = url.pathname.slice("/a/".length).replace(/\/$/, "");
    const session = await findSession(env.DB, request);
    const found = await authorize(env.DB, session?.user ?? null, "view", id);
    if (!found.ok || !found.artifact.liveVersionId) {
      return refusedPage(env, url.pathname, session?.email, found);
    }

    const { artifact } = found;
    const src = await signedSource(env, artifact.contentId, found.artifact.liveVersionId);
    const title = escapeHtml(artifact.title);
    // Lets slides and animations take the focus, so that their keys work without a click.
    // Chromium needs the permission, or it ignores focus() in a page from another site. WebKit needs autofocus.
    const focus = artifact.format === "slides" || artifact.format === "animation" ? ` allow="focus-without-user-activation" autofocus` : "";
    const mode = chosenMode(request);
    // theme.js in the artifact reads the name.
    const name = mode ? ` name="theme-${mode}"` : "";
    const reportLink = session?.user.id === artifact.createdBy ? "" : `<a class="report" href="${reportPath(id)}">Report</a>`;
    const sharing = can(session?.user ?? null, "share", artifact);
    const script = (sharing ? toggleJs + shareJs : toggleJs) + (artifact.format === "animation" ? HASH_SCRIPT : "");
    const res = page(
      env,
      200,
      artifact.title,
      `<header>${logoLink(session && (session.user.canCreate || session.user.id === artifact.createdBy) ? "/dashboard" : "/")}<h1>${title}</h1>${session ? accountForm(session.email) : ""}${reportLink}${sharing ? SHARE_BUTTON : ""}${MODE_BUTTON}</header>${sharing ? await sharePopover(env.DB, id, artifact.visibility) : ""}
<iframe src="${escapeHtml(src)}" sandbox="${IFRAME_SANDBOX}" referrerpolicy="no-referrer" title="${title}"${name}${focus}></iframe>
<script>${script}</script>`,
      { mode, scriptHash: await hashScript(script), connect: sharing, ...(await artifactPreview(env.DB, id, found)) },
    );
    if (artifact.visibility === "public") res.headers.delete("x-robots-tag");
    return res;
  } catch (err) {
    console.error("wrapper page failed", err);
    return message(env, 503, "Something went wrong", "Try again in a moment.");
  }
}

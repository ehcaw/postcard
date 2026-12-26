/**
 * Signing in and out on the web, under /auth/ (DESIGN.md, "Web login").
 *
 * /auth/login sends the browser to WorkOS, and WorkOS sends it back to
 * /auth/callback with a code. `state` ties the two to the same browser, and
 * PKCE makes a stolen code useless.
 */
import { appOrigin } from "./origin";
import { escapeHtml, message } from "./page";
import { cookie, endSession, randomSecret, readCookie, SECRET_PATTERN, sha256, startSession } from "./sessions";
import { signInUser } from "./users";
import { authorizeUrl, exchangeCode, logoutUrl } from "./workos";

const LOGIN_COOKIE = "__Host-login";
/** Time to finish signing in. */
const LOGIN_SECONDS = 15 * 60;
const CLEAR_LOGIN = cookie(LOGIN_COOKIE, "", 0);

/** The only pages to return to after signing in. Nothing else, so a link can't use us to send people elsewhere. */
const RETURN_PATH = /^\/(?:a|confirm)\/[a-z0-9]{20}\/?$/;

/** Where to sign in and then return to `path`, or null if it isn't a page of ours. */
export const loginPath = (path: string) =>
  RETURN_PATH.test(path) ? `/auth/login?return_to=${encodeURIComponent(path)}` : null;

/** HTML: a link to sign in, or nothing if `path` isn't a page of ours. */
export function signInLink(path: string, label: string): string {
  const href = loginPath(path);
  return href ? `<p><a href="${escapeHtml(href)}">${escapeHtml(label)}</a></p>` : "";
}

/** HTML: who is signed in, and a button to sign out. */
export const accountForm = (email: string) =>
  `<form method="post" action="/auth/logout">${escapeHtml(email)} <button>Sign out</button></form>`;

const redirect = (location: string, cookies: string[]) => {
  const headers = new Headers({ location, "cache-control": "no-store", "referrer-policy": "no-referrer" });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(null, { status: 302, headers });
};

export async function handleAuthRoute(request: Request, url: URL, env: Env): Promise<Response> {
  try {
    if (!env.WORKOS_CLIENT_ID || !env.WORKOS_API_KEY) throw new Error("WORKOS_CLIENT_ID and WORKOS_API_KEY must be set");
    const route = `${request.method} ${url.pathname}`;
    if (route === "GET /auth/login") return await login(url, env);
    if (route === "GET /auth/callback") return await callback(request, url, env);
    if (route === "POST /auth/logout") return await logout(request, env);
    if (route === "GET /auth/signed-out") return message(env, 200, "Signed out", "You can close this page.");
    return message(env, 404, "Page not found", "The link may be incomplete.");
  } catch (err) {
    console.error("login failed", err);
    return message(env, 503, "Something went wrong", "Try again in a moment.");
  }
}

async function login(url: URL, env: Env): Promise<Response> {
  const returnTo = url.searchParams.get("return_to") ?? "";
  if (!RETURN_PATH.test(returnTo)) {
    return message(env, 400, "Can't sign in from here", "Open the link you were sent, and sign in from there.");
  }
  const state = randomSecret();
  const verifier = randomSecret();
  return redirect(
    authorizeUrl(env.WORKOS_CLIENT_ID, `${appOrigin(env)}/auth/callback`, state, await sha256(verifier)),
    [cookie(LOGIN_COOKIE, `${state}.${verifier}.${returnTo}`, LOGIN_SECONDS)],
  );
}

async function callback(request: Request, url: URL, env: Env): Promise<Response> {
  const [state, verifier, returnTo] = (readCookie(request, LOGIN_COOKIE) ?? "").split(".");
  const valid =
    state && verifier && returnTo &&
    SECRET_PATTERN.test(state) && SECRET_PATTERN.test(verifier) && RETURN_PATH.test(returnTo);
  if (!valid || url.searchParams.get("state") !== state) {
    // Keeps the cookie, which may belong to a sign-in that is still open in another tab.
    return message(env, 400, "Sign-in expired", "Open the link you were sent, and sign in again.");
  }

  const refuse = (status: number, title: string, text: string) => {
    const res = message(env, status, title, text, signInLink(returnTo, "Try again"));
    res.headers.append("set-cookie", CLEAR_LOGIN);
    return res;
  };
  // Without a code, WorkOS sends an error, for example when the person cancels.
  const code = url.searchParams.get("code");
  const signIn = code ? await exchangeCode(env, code, verifier) : null;
  if (!signIn) return refuse(400, "Sign-in failed", "Nothing was changed.");
  if (!signIn.emailVerified) return refuse(403, "Email not verified", "Verify your email address, then sign in again.");

  const user = await signInUser(env.DB, signIn.workosUserId, signIn.email);
  // A session that is being replaced must not stay valid.
  await endSession(env.DB, request);
  const session = await startSession(env.DB, user.id, signIn.workosSessionId);
  return redirect(returnTo, [session, CLEAR_LOGIN]);
}

/** The caller has checked the Origin. */
async function logout(request: Request, env: Env): Promise<Response> {
  const { workosSessionId, clearCookie } = await endSession(env.DB, request);
  const signedOut = `${appOrigin(env)}/auth/signed-out`;
  const next = workosSessionId ? logoutUrl(workosSessionId, signedOut) : signedOut;
  // Not a redirect, because Chrome applies the page's form-action policy to those too.
  const res = message(
    env,
    200,
    "Signing out",
    "One moment.",
    `<p><a href="${escapeHtml(next)}">Continue</a></p>`,
  );
  res.headers.set("refresh", `0; url=${next}`);
  res.headers.append("set-cookie", clearCookie);
  return res;
}

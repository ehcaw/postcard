/**
 * Signing in and out on the web, under /auth/ (DESIGN.md, "Web login").
 *
 * /auth/login sends the browser to WorkOS, and WorkOS sends it back to
 * /auth/callback with a code. `state` ties the two to the same browser, and
 * PKCE makes a stolen code useless.
 */
import { appOrigin } from "./origin";
import { escapeHtml, message } from "./page";
import { isLimited, visitorIp } from "./rate-limit";
import { cookie, endSession, randomSecret, readCookie, SECRET_PATTERN, sha256, startSession } from "./sessions";
import { signInUser } from "./users";
import { authorizeUrl, exchangeCode, logoutUrl } from "./workos";

const LOGIN_COOKIE = "__Host-login";
/** Time to finish signing in. */
const LOGIN_SECONDS = 15 * 60;
/** The page to return to after switching accounts, kept until the new sign-in is finished. */
const SWITCH_COOKIE = "__Host-switch";
const CLEAR_SWITCH = cookie(SWITCH_COOKIE, "", 0);
const CLEAR_LOGIN = cookie(LOGIN_COOKIE, "", 0);

/** The only pages to return to after signing in. Nothing else, so a link can't use us to send people elsewhere. */
const RETURN_PATH = /^\/(?:(?:a|confirm|report)\/[a-z0-9]{20}\/?|dashboard)$/;

/** Where to sign in and then return to `path`, or null if it isn't a page of ours. */
export const loginPath = (path: string) =>
  RETURN_PATH.test(path) ? `/auth/login?return_to=${encodeURIComponent(path)}` : null;

/** HTML: a link to sign in, or nothing if `path` isn't a page of ours. */
export function signInLink(path: string, label: string): string {
  const href = loginPath(path);
  return href ? `<p><a class="s-btn" href="${escapeHtml(href)}">${escapeHtml(label)}</a></p>` : "";
}

/** HTML: who is signed in, and a button to sign out. */
export const accountForm = (email: string) =>
  `<form method="post" action="/auth/logout"><span>${escapeHtml(email)}</span> <button>Sign out</button></form>`;

/** HTML: who is signed in, and buttons to switch account and return to `path`, or to sign out. */
export function switchForm(email: string, path: string): string {
  const switchButton = RETURN_PATH.test(path)
    ? `<button class="s-btn" formaction="${escapeHtml(`/auth/switch?return_to=${encodeURIComponent(path)}`)}">Switch account</button>`
    : "";
  return `<p>Signed in as ${escapeHtml(email)}</p>
<form class="s-row" method="post" action="/auth/logout">${switchButton}<button>Sign out</button></form>`;
}

const redirect = (location: string, cookies: string[]) => {
  const headers = new Headers({ location, "cache-control": "no-store", "referrer-policy": "no-referrer" });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(null, { status: 302, headers });
};

export async function handleAuthRoute(request: Request, url: URL, env: Env): Promise<Response> {
  try {
    if (!env.WORKOS_CLIENT_ID || !env.WORKOS_API_KEY) throw new Error("WORKOS_CLIENT_ID and WORKOS_API_KEY must be set");
    const route = `${request.method} ${url.pathname}`;
    const starts = route === "GET /auth/login" || route === "GET /auth/callback";
    if (starts && (await isLimited(env.LOGIN_LIMIT, visitorIp(request)))) {
      return message(env, 429, "Too many sign-ins", "Wait a minute, then open the link again.");
    }
    if (route === "GET /auth/login") return await login(url, env);
    if (route === "GET /auth/callback") return await callback(request, url, env);
    if (route === "POST /auth/logout") return await logout(request, env);
    if (route === "POST /auth/switch") return await switchAccount(request, url, env);
    if (route === "GET /auth/signed-out") return signedOut(request, env);
    return message(env, 404, "Page not found", "The link may be incomplete.");
  } catch (err) {
    console.error("login failed", err);
    return message(env, 503, "Something went wrong", "Try again in a moment.");
  }
}

const badReturnPath = (env: Env) =>
  message(env, 400, "Can't sign in from here", "Open the link you were sent, and sign in from there.");

async function login(url: URL, env: Env): Promise<Response> {
  const returnTo = url.searchParams.get("return_to") ?? "";
  if (!RETURN_PATH.test(returnTo)) return badReturnPath(env);
  const state = randomSecret();
  const verifier = randomSecret();
  const to = new URL(
    authorizeUrl(env.WORKOS_CLIENT_ID, `${appOrigin(env)}/auth/callback`, state, await sha256(verifier)),
  );
  // Asks for a sign-in even if WorkOS still has a session, for example one from an MCP login.
  if (url.searchParams.has("switch")) to.searchParams.set("max_age", "0");
  return redirect(
    to.href,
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

  const user = await signInUser(env.DB, signIn.workosUserId, signIn.email, env.OPEN_SIGNUPS === "true");
  // A session that is being replaced must not stay valid.
  await endSession(env.DB, request);
  const session = await startSession(env.DB, user.id, signIn.workosSessionId);
  return redirect(returnTo, [session, CLEAR_LOGIN, CLEAR_SWITCH]);
}

/** The caller has checked the Origin. */
async function logout(request: Request, env: Env): Promise<Response> {
  // A switch that was never finished must not turn this into a sign-in.
  return endBothSessions(request, env, "Signing out", CLEAR_SWITCH);
}

/**
 * Signs out here and at WorkOS, then goes on to sign in. Without the sign-out, WorkOS could sign the
 * same person back in. The return path is in a cookie, because WorkOS only returns to exact addresses.
 * The caller has checked the Origin.
 */
async function switchAccount(request: Request, url: URL, env: Env): Promise<Response> {
  const returnTo = url.searchParams.get("return_to") ?? "";
  if (!RETURN_PATH.test(returnTo)) return badReturnPath(env);
  return endBothSessions(request, env, "Switching account", cookie(SWITCH_COOKIE, returnTo, LOGIN_SECONDS));
}

async function endBothSessions(request: Request, env: Env, title: string, switchCookie: string): Promise<Response> {
  const { workosSessionId, clearCookie } = await endSession(env.DB, request);
  const returnTo = `${appOrigin(env)}/auth/signed-out`;
  const next = workosSessionId ? logoutUrl(workosSessionId, returnTo) : returnTo;
  // Not a redirect, because Chrome applies the page's form-action policy to those too.
  const res = message(env, 200, title, "One moment.", `<p><a href="${escapeHtml(next)}">Continue</a></p>`);
  res.headers.set("refresh", `0; url=${next}`);
  res.headers.append("set-cookie", clearCookie);
  res.headers.append("set-cookie", switchCookie);
  return res;
}

/**
 * Where WorkOS returns to after a sign-out. Goes on to sign in if the person is switching accounts.
 * Keeps the cookie, because clicking "Continue" while the sign-in page loads leads here a second time.
 */
function signedOut(request: Request, env: Env): Response {
  const signIn = loginPath(readCookie(request, SWITCH_COOKIE) ?? "");
  if (signIn) return redirect(`${signIn}&switch=1`, []);
  return message(env, 200, "Signed out", "You can close this page.");
}

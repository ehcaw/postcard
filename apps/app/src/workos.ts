/** The parts of the WorkOS API that we use (https://workos.com/docs/reference/authkit). */
import { fromBase64Url } from "@postcard/shared";

const API = "https://api.workos.com/user_management";
const TIMEOUT_MS = 10_000;

export function authorizeUrl(clientId: string, redirectUri: string, state: string, codeChallenge: string): string {
  return `${API}/authorize?${new URLSearchParams({
    response_type: "code",
    provider: "authkit",
    client_id: clientId,
    redirect_uri: redirectUri,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  })}`;
}

/** Ends the session at WorkOS too, so the next sign-in asks who you are. */
export const logoutUrl = (workosSessionId: string, returnTo: string) =>
  `${API}/sessions/logout?${new URLSearchParams({ session_id: workosSessionId, return_to: returnTo })}`;

export type Identity = { workosUserId: string; email: string; emailVerified: boolean };
export type SignIn = Identity & { workosSessionId: string };

/** Null if it isn't a WorkOS user object. */
function toIdentity(user: { id?: unknown; email?: unknown; email_verified?: unknown } | undefined): Identity | null {
  if (typeof user?.id !== "string" || typeof user.email !== "string") return null;
  return { workosUserId: user.id, email: user.email, emailVerified: user.email_verified === true };
}

/** A deleted user can still have a valid token and hit this on every call, so warn only once per isolate. */
let warnedMissingUser = false;

/**
 * Null if there is no such user, for example because they were deleted. Throws if WorkOS can't be
 * reached or answers unexpectedly.
 */
export async function getUser(env: Env, workosUserId: string): Promise<Identity | null> {
  if (!env.WORKOS_API_KEY) throw new Error("WORKOS_API_KEY must be set");
  const res = await fetch(`${API}/users/${encodeURIComponent(workosUserId)}`, {
    headers: { authorization: `Bearer ${env.WORKOS_API_KEY}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status === 404) {
    // Also what a key for the wrong WorkOS environment gives.
    if (!warnedMissingUser) {
      warnedMissingUser = true;
      console.warn("WorkOS has no user for a valid token");
    }
    return null;
  }
  if (!res.ok) throw new Error(`WorkOS user: HTTP ${res.status}`);
  const identity = toIdentity(await res.json());
  if (identity?.workosUserId !== workosUserId) throw new Error("WorkOS user: unexpected response");
  return identity;
}

/** Null if WorkOS refuses the code. Throws if WorkOS can't be reached or answers unexpectedly. */
export async function exchangeCode(env: Env, code: string, codeVerifier: string): Promise<SignIn | null> {
  const res = await fetch(`${API}/authenticate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      grant_type: "authorization_code",
      client_id: env.WORKOS_CLIENT_ID,
      client_secret: env.WORKOS_API_KEY,
      code,
      code_verifier: codeVerifier,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    const { error, code: errorCode } = await res.json<{ error?: string; code?: string }>().catch(() => ({ error: "", code: "" }));
    const reason = error || errorCode;
    if (reason === "invalid_grant" || reason === "email_verification_required") return null;
    // Anything else, such as a wrong key, is a problem on our side.
    throw new Error(`WorkOS authenticate: HTTP ${res.status} ${reason}`);
  }

  const body = await res.json<{ user?: Record<string, unknown>; access_token?: unknown }>();
  const identity = toIdentity(body.user);
  const workosSessionId = sessionIdOf(body.access_token);
  if (!identity || !workosSessionId) {
    throw new Error("WorkOS authenticate: unexpected response");
  }
  return { ...identity, workosSessionId };
}

/** Reads `sid`. The signature isn't checked, because the token came straight from WorkOS over TLS. */
function sessionIdOf(accessToken: unknown): string | null {
  if (typeof accessToken !== "string") return null;
  const bytes = fromBase64Url(accessToken.split(".")[1] ?? "");
  if (!bytes) return null;
  const { sid } = JSON.parse(new TextDecoder().decode(bytes)) as { sid?: unknown };
  return typeof sid === "string" ? sid : null;
}

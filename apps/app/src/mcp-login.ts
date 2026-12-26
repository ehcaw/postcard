/**
 * Who is calling /mcp (DESIGN.md, "MCP login").
 *
 * MCP clients sign in at WorkOS AuthKit, an OAuth server, and send its access
 * token with every call. We are only the "protected resource": we publish where
 * to sign in, and check the tokens.
 */
import { json } from "@postcard/shared";
import { verifyJwt } from "./jwt";
import { appOrigin } from "./origin";
import { findOwner, findWorkosUser, signInUser, type User } from "./users";
import { getUser } from "./workos";

/** A shorter secret is treated as a setup mistake. The docs generate 64 characters. */
const MIN_SECRET_LENGTH = 32;

/** RFC 9728 puts the resource's path at the end. */
const METADATA_PATH = "/.well-known/oauth-protected-resource/mcp";
/** Clients that ignore the 401's link may also try the path without it. */
export const METADATA_PATHS = [METADATA_PATH, "/.well-known/oauth-protected-resource"];

/** Tokens are issued for this URL. It must match the resource indicator at WorkOS exactly. */
const resourceUrl = (env: Env) => `${appOrigin(env)}/mcp`;

function issuerUrl(env: Env): string {
  if (!env.AUTHKIT_DOMAIN) throw new Error("AUTHKIT_DOMAIN must be set");
  return `https://${env.AUTHKIT_DOMAIN}`;
}

const serverProblem = (err: unknown) => {
  console.error("mcp login failed", err);
  return json({ error: "server problem, try again in a moment" }, { status: 503 });
};

/**
 * Tells clients where to sign in (RFC 9728). It names no scopes, because we have none. AuthKit then
 * still issues a refresh token, so people don't have to sign in again when the access token expires.
 */
export function resourceMetadata(env: Env): Response {
  try {
    return json({
      resource: resourceUrl(env),
      authorization_servers: [issuerUrl(env)],
      bearer_methods_supported: ["header"],
      resource_name: "Postcard",
    });
  } catch (err) {
    return serverProblem(err);
  }
}

/** The caller's account, or the response that refuses them. */
export async function authenticate(request: Request, env: Env): Promise<User | Response> {
  try {
    const token = /^Bearer +(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    // Only the owner has the secret.
    if (token && (await isSecret(token, env.MCP_SECRET))) return await findOwner(env.DB);

    const workosUserId = token ? await checkToken(token, env) : null;
    if (!workosUserId) return unauthorized(env, token !== undefined);

    const known = await findWorkosUser(env.DB, workosUserId);
    if (known) return known;

    // The first call. The token has no email address, so ask for it once.
    const identity = await getUser(env, workosUserId);
    if (!identity) return unauthorized(env, true);
    if (!identity.emailVerified) {
      return json({ error: "Your email address isn't verified. Verify it, then connect again." }, { status: 403 });
    }
    return await signInUser(env.DB, identity.workosUserId, identity.email);
  } catch (err) {
    return serverProblem(err);
  }
}

function unauthorized(env: Env, hasToken: boolean): Response {
  issuerUrl(env); // Throws if there is nowhere to sign in.
  const challenge = [
    ...(hasToken ? ['error="invalid_token"'] : []),
    `resource_metadata="${appOrigin(env)}${METADATA_PATH}"`,
  ];
  return json(
    { error: hasToken ? "invalid or expired token" : "sign in first" },
    { status: 401, headers: { "www-authenticate": `Bearer ${challenge.join(", ")}` } },
  );
}

/** The WorkOS user ID a token was issued to, or null if the token isn't valid here. */
async function checkToken(token: string, env: Env): Promise<string | null> {
  const issuer = issuerUrl(env);
  const claims = await verifyJwt(token, { issuer, audience: resourceUrl(env), keysUrl: `${issuer}/oauth2/jwks` });
  // The same issuer also signs tokens for apps and AI agents, which aren't people with an account.
  if (!claims || claims.sub_profile === "ai_agent") return null;
  return typeof claims.sub === "string" && /^user_\w+$/.test(claims.sub) ? claims.sub : null;
}

/** The secret from before there was sign-in. Goes away in ticket 24. */
async function isSecret(given: string, secret: string | undefined): Promise<boolean> {
  if (!secret) return false;
  if (secret.length < MIN_SECRET_LENGTH) {
    console.error(`MCP_SECRET is ignored, because it has fewer than ${MIN_SECRET_LENGTH} characters`);
    return false;
  }
  // Hashing gives equal lengths, which timingSafeEqual needs, and hides the secret's length.
  const digest = (text: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const [a, b] = await Promise.all([digest(given), digest(secret)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

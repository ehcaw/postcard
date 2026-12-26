/**
 * Checks the Cloudflare Access login inside the Worker (DESIGN.md, "Identity and access").
 *
 * Access already guards /a/* at the edge. This is a second layer, so a missing
 * or wrong Access rule doesn't expose artifacts. It fails closed.
 *
 * Access sends an RS256 JWT, signed with keys published by the team domain.
 */
import { verifyJwt } from "./jwt";

const HEADER = "cf-access-jwt-assertion";

type AccessConfig = { ACCESS_TEAM_DOMAIN: string; ACCESS_AUD: string };

/**
 * True if the request carries a valid Access login for this application.
 * Bad tokens return false. Throws if the config is missing or the keys can't be loaded.
 */
export async function hasAccessLogin(request: Request, config: AccessConfig): Promise<boolean> {
  const { ACCESS_TEAM_DOMAIN: teamDomain, ACCESS_AUD: audience } = config;
  if (!teamDomain || !audience) throw new Error("ACCESS_TEAM_DOMAIN and ACCESS_AUD must be set");

  const jwt = request.headers.get(HEADER);
  if (!jwt) return false;
  const issuer = `https://${teamDomain}`;
  return (await verifyJwt(jwt, { issuer, audience, keysUrl: `${issuer}/cdn-cgi/access/certs` })) !== null;
}

/**
 * Describes the command line (packages/cli) to AuthKit, which fetches this when someone signs in with
 * it. The address is also the CLI's OAuth client ID, so both must stay the same. Nothing in it is secret.
 */
import { APP_ORIGIN, json } from "@postcard/shared";

export const CLI_CLIENT_PATH = "/oauth/cli.json";

export const cliClientMetadata = () =>
  json(
    {
      client_id: `${APP_ORIGIN}${CLI_CLIENT_PATH}`,
      client_name: "Postcard CLI",
      client_uri: APP_ORIGIN,
      // On the person's own computer. The CLI adds whichever port is free.
      redirect_uris: ["http://127.0.0.1/callback"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      application_type: "native",
      token_endpoint_auth_method: "none",
    },
    { headers: { "cache-control": "public, max-age=3600" } },
  );

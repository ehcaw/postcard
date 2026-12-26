import { APP_ORIGIN } from "@postcard/shared";

/** Our own origin. DEV_ORIGIN is only set in .dev.vars, for local development. */
export const appOrigin = (env: Env) => env.DEV_ORIGIN || APP_ORIGIN;

/**
 * True if a request that may change something comes from our own pages. Browsers always send Origin
 * with a POST, so a missing one is refused as well.
 */
export const isSameOrigin = (request: Request, env: Env) => request.headers.get("origin") === appOrigin(env);

/** Security settings from DESIGN.md ("Headers"). Ticket 3 tests them in real browsers. */

export const APP_ORIGIN = "https://usepostcard.app";

/**
 * content_id, the artifact's subdomain label: a DNS label of lowercase letters,
 * digits, and single hyphens between them, at most 63 characters. Names such as
 * "humble-dolphin" (see names.ts) match, and so do older all-random IDs.
 */
export const CONTENT_ID_PATTERN = /^(?=.{1,63}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** CSP on every response from the content Worker, including errors. */
export const CONTENT_CSP = [
  "default-src 'self' 'unsafe-inline' data: blob:",
  "form-action 'none'",
  "base-uri 'none'",
  `frame-ancestors ${APP_ORIGIN}`,
].join("; ");

/** Sets the content Worker's security headers on a Headers object. */
export function setContentSecurityHeaders(headers: Headers): Headers {
  headers.set("content-security-policy", CONTENT_CSP);
  headers.set("referrer-policy", "no-referrer");
  headers.set("x-content-type-options", "nosniff");
  // These URLs expire, so they don't belong in search results.
  headers.set("x-robots-tag", "noindex");
  return headers;
}

/**
 * CSP for our own pages. They have no scripts, except the wrapper page and the front page, which have one each.
 * `scriptHash` is that script's SHA-256 in base64, so no other script can run.
 * `connect` lets it send requests to our own origin, for live updates and the Share popover. Older
 * versions of Safari don't count a WebSocket as 'self', so it is listed as well.
 *
 * Firefox and Safari treat a download of a generated file (a blob: or data: link) as a move of
 * the iframe, so frame-src must allow both. Pages opened that way inherit the artifact's policy.
 */
export function wrapperCsp(contentDomain: string, scriptHash?: string, connect = false): string {
  return [
    "default-src 'none'",
    ...(scriptHash ? [`script-src 'sha256-${scriptHash}'`] : []),
    ...(connect ? [`connect-src 'self' ${APP_ORIGIN.replace("https:", "wss:")}`] : []),
    "style-src 'unsafe-inline'",
    "font-src 'self'",
    // Browsers count the tab icon as an image.
    "img-src 'self'",
    `frame-src https://*.${contentDomain} blob: data:`,
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** The iframe sandbox. Top-level navigation stays blocked. */
export const IFRAME_SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups allow-downloads";

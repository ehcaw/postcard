/**
 * Rate limits against loops and floods (DESIGN.md, "Limits"). Cloudflare counts them separately in
 * each of its locations, and only roughly, so nothing that must be exact may depend on them.
 */

/** Whether to refuse this. Allows it if there is nothing to count by, or if the limiter fails. */
export async function isLimited(limiter: RateLimit, key: string | null): Promise<boolean> {
  if (!key) return false;
  try {
    return !(await limiter.limit({ key })).success;
  } catch (err) {
    console.error("rate limiter failed", err);
    return false;
  }
}

/** Cloudflare sets this header, and replaces one that the visitor sent. It is missing in local development. */
export const visitorIp = (request: Request) => request.headers.get("cf-connecting-ip");

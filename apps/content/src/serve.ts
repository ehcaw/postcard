/**
 * Serves one file of one artifact version (DESIGN.md, "Viewing an artifact").
 *
 * URL: https://<content_id>.<CONTENT_DOMAIN>/t/<token>/<path>
 *
 * 1. Take content_id from the hostname.
 * 2. Verify the token, and that it was signed for that content_id.
 * 3. Refuse if the artifact was deleted.
 * 4. Load the version's manifest, look up the path, and stream the blob.
 *
 * The caller adds the security headers to every response, including errors.
 */
import {
  CONTENT_ID_PATTERN,
  ENTRY_PATH,
  blobKey,
  checkPath,
  deletedKey,
  importTokenPublicKey,
  manifestKey,
  verifyToken,
  type Manifest,
  type ManifestEntry,
} from "@postcard/shared";

export function errorResponse(status: number, message: string): Response {
  return new Response(message + "\n", {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

const notFound = () => errorResponse(404, "not found");

/** The content_id is the first label of `<content_id>.<contentDomain>`. */
export function contentIdFromHost(hostname: string, contentDomain: string): string | null {
  const suffix = "." + contentDomain;
  if (!hostname.endsWith(suffix)) return null;
  const label = hostname.slice(0, -suffix.length);
  return CONTENT_ID_PATTERN.test(label) ? label : null;
}

/**
 * Turns the URL path after the token into a manifest path, or null if no file could have it.
 * "" and paths ending in "/" mean that folder's index.html.
 */
export function filePathFromUrl(rawPath: string): string | null {
  let path: string;
  try {
    path = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (path === "" || path.endsWith("/")) path += ENTRY_PATH;
  // Publishing refuses the same paths, so anything this rejects can't be in a manifest.
  return checkPath(path) === null ? path : null;
}

// Versions never change, so a manifest can be cached for the life of the isolate.
// Keyed by content_id and version_id; small, so a busy isolate doesn't grow without limit.
const MANIFEST_CACHE_SIZE = 100;
const manifestCache = new Map<string, Manifest>();

async function loadManifest(bucket: R2Bucket, contentId: string, versionId: string): Promise<Manifest | null> {
  const key = manifestKey(contentId, versionId);
  const cached = manifestCache.get(key);
  if (cached) {
    // Map keeps insertion order: move to the end, so the oldest entry is first.
    manifestCache.delete(key);
    manifestCache.set(key, cached);
    return cached;
  }
  const object = await bucket.get(key);
  if (!object) return null;
  const manifest = await object.json<Manifest>();
  manifestCache.set(key, manifest);
  if (manifestCache.size > MANIFEST_CACHE_SIZE) manifestCache.delete(manifestCache.keys().next().value!);
  return manifest;
}

// Deleting must work within a minute, so only "not deleted" is remembered, and only that long.
// Maps content_id to when it was last checked.
const DELETED_CHECK_MS = 60_000;
const DELETED_CACHE_SIZE = 1000;
const notDeletedAt = new Map<string, number>();

/** Whether the app Worker has marked this artifact as deleted. Throws if R2 fails, so nothing is served. */
async function isDeleted(bucket: R2Bucket, contentId: string): Promise<boolean> {
  // Read the clock before asking R2, so a slow answer doesn't stretch the minute.
  const now = Date.now();
  const checked = notDeletedAt.get(contentId);
  if (checked !== undefined && now - checked < DELETED_CHECK_MS) return false;
  notDeletedAt.delete(contentId);
  if (await bucket.head(deletedKey(contentId))) return true;
  notDeletedAt.set(contentId, now);
  if (notDeletedAt.size > DELETED_CACHE_SIZE) notDeletedAt.delete(notDeletedAt.keys().next().value!);
  return false;
}

function lookup(manifest: Manifest, path: string): ManifestEntry | null {
  // Own properties only, so "__proto__" or "constructor" never match.
  return Object.hasOwn(manifest.files, path) ? manifest.files[path]! : null;
}

export async function serveFile(request: Request, url: URL, env: Env): Promise<Response> {
  // /t/<token>/<path>
  const match = /^\/t\/([^/]+)\/(.*)$/.exec(url.pathname);
  if (!match) return notFound();
  const [, token, rawPath] = match as unknown as [string, string, string];

  const contentId = contentIdFromHost(url.hostname, env.CONTENT_DOMAIN);
  if (!contentId) return notFound();

  let publicKey: CryptoKey;
  try {
    publicKey = await importTokenPublicKey(env.TOKEN_PUBLIC_KEY);
  } catch {
    console.error("TOKEN_PUBLIC_KEY is missing or invalid; see docs/cloudflare-setup.md");
    return errorResponse(503, "not configured");
  }
  const now = Math.floor(Date.now() / 1000);
  const verified = await verifyToken(publicKey, token, contentId, now);
  if (!verified.ok) return errorResponse(403, `token ${verified.reason.replaceAll("_", " ")}`);
  const { v: versionId, exp } = verified.payload;

  const path = filePathFromUrl(rawPath);
  if (!path) return notFound();

  const [deleted, manifest] = await Promise.all([
    isDeleted(env.FILES, contentId),
    loadManifest(env.FILES, contentId, versionId),
  ]);
  if (deleted) return errorResponse(410, "deleted");
  if (!manifest) return notFound();
  const entry = lookup(manifest, path);
  if (!entry) return notFound();

  // R2 handles Range (needed for video in Safari) and If-None-Match.
  const object = await env.FILES.get(blobKey(contentId, entry.hash), {
    range: request.headers,
    onlyIf: request.headers,
  });
  if (!object) {
    console.error(`blob missing: ${blobKey(contentId, entry.hash)} for ${path}`);
    return errorResponse(500, "file missing");
  }

  const headers = new Headers();
  headers.set("content-type", entry.contentType);
  headers.set("etag", object.httpEtag);
  headers.set("accept-ranges", "bytes");
  // The token is in the URL, so the cache never outlives it, and each page load
  // gets fresh URLs anyway. Private: never stored in a shared cache.
  headers.set("cache-control", `private, max-age=${Math.max(0, Math.min(3600, exp - now))}`);

  // A precondition failed: R2 returns the object without a body.
  if (!("body" in object)) {
    const status = request.headers.has("if-none-match") || request.headers.has("if-modified-since") ? 304 : 412;
    return new Response(null, { status, headers });
  }

  const body = request.method === "HEAD" ? (void object.body.cancel(), null) : object.body;

  const range = object.range as { offset?: number; length?: number; suffix?: number } | undefined;
  if (range && request.headers.has("range")) {
    const offset = range.suffix !== undefined ? object.size - range.suffix : (range.offset ?? 0);
    const length = range.suffix !== undefined ? range.suffix : (range.length ?? object.size - offset);
    headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${object.size}`);
    headers.set("content-length", String(length));
    return new Response(body, { status: 206, headers });
  }

  headers.set("content-length", String(object.size));
  return new Response(body, { headers });
}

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

/**
 * Caching (DESIGN.md, "Viewing an artifact"). Three layers, all read only after the token is verified:
 * - Isolate memory: manifests, and when each artifact was last seen not deleted.
 * - Cloudflare's edge cache (caches.default), shared by every isolate in a data center: blobs and manifests,
 *   which never change, and the "not deleted" answer for at most a minute.
 * - In-flight lookups are shared, so the files a page asks for at once cost one R2 read each, not one per file.
 *
 * Edge entries are only reached through serveFile, after the token, deleted and manifest checks,
 * under keys no URL can name. They last a week, less than the 30 days before a deleted artifact's
 * files are erased, and nothing new is cached for an artifact once it is deleted.
 */
const EDGE_TTL_SECONDS = 7 * 24 * 3600;

function edgeKey(env: Env, ...parts: string[]): Request {
  return new Request(`https://${env.CONTENT_DOMAIN}/__cache/${parts.map(encodeURIComponent).join("/")}`);
}

/** The edge cache's answer, or undefined if it has none or fails. A cache failure never stops a file being served. */
async function edgeGet(key: Request): Promise<Response | undefined> {
  try {
    return await caches.default.match(key);
  } catch (err) {
    console.error("edge cache read failed", err);
    return undefined;
  }
}

function edgePut(ctx: ExecutionContext, key: Request, res: Response): void {
  ctx.waitUntil(caches.default.put(key, res).catch((err) => console.error("edge cache write failed", err)));
}

/** Runs load() once per key at a time: callers asking for the same key while it runs share its result. */
function shared<T>(inflight: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  let pending = inflight.get(key);
  if (!pending) {
    pending = load().finally(() => inflight.delete(key));
    inflight.set(key, pending);
  }
  return pending;
}

// Keyed by content_id and version_id; small, so a busy isolate doesn't grow without limit.
const MANIFEST_CACHE_SIZE = 100;
const manifestCache = new Map<string, Manifest>();
const manifestLoads = new Map<string, Promise<Manifest | null>>();

function remember<K, V>(map: Map<K, V>, key: K, value: V, size: number): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > size) map.delete(map.keys().next().value!);
}

async function loadManifest(env: Env, ctx: ExecutionContext, contentId: string, versionId: string): Promise<Manifest | null> {
  const key = manifestKey(contentId, versionId);
  const cached = manifestCache.get(key);
  if (cached) {
    // Map keeps insertion order: move to the end, so the oldest entry is first.
    remember(manifestCache, key, cached, MANIFEST_CACHE_SIZE);
    return cached;
  }
  return shared(manifestLoads, key, async () => {
    const edge = edgeKey(env, "manifest", contentId, versionId);
    const hit = await edgeGet(edge);
    let text: string;
    if (hit) {
      text = await hit.text();
    } else {
      const object = await env.FILES.get(key);
      // A missing manifest isn't remembered: publishing writes it last, so it may be about to appear.
      if (!object) return null;
      text = await object.text();
      edgePut(ctx, edge, new Response(text, { headers: { "cache-control": `public, max-age=${EDGE_TTL_SECONDS}` } }));
    }
    const manifest = JSON.parse(text) as Manifest;
    remember(manifestCache, key, manifest, MANIFEST_CACHE_SIZE);
    return manifest;
  });
}

// Deleting must work within a minute, so only "not deleted" is remembered, and only for a minute
// after R2 was asked, however many layers pass it on. Maps content_id to when R2 was asked.
const DELETED_CHECK_MS = 60_000;
const DELETED_CACHE_SIZE = 1000;
const notDeletedAt = new Map<string, number>();
const deletedChecks = new Map<string, Promise<boolean>>();
const CHECKED_AT = "x-checked-at";

/** Whether the app Worker has marked this artifact as deleted. Throws if R2 fails, so nothing is served. */
async function isDeleted(env: Env, ctx: ExecutionContext, contentId: string): Promise<boolean> {
  const fresh = (checkedAt: number) => {
    const age = Date.now() - checkedAt;
    return age >= 0 && age < DELETED_CHECK_MS;
  };
  const checked = notDeletedAt.get(contentId);
  if (checked !== undefined && fresh(checked)) return false;
  notDeletedAt.delete(contentId);

  return shared(deletedChecks, contentId, async () => {
    const edge = edgeKey(env, "not-deleted", contentId);
    const hit = await edgeGet(edge);
    const edgeCheckedAt = Number(hit?.headers.get(CHECKED_AT));
    if (hit && Number.isFinite(edgeCheckedAt) && fresh(edgeCheckedAt)) {
      remember(notDeletedAt, contentId, edgeCheckedAt, DELETED_CACHE_SIZE);
      return false;
    }
    // Read the clock before asking R2, so a slow answer doesn't stretch the minute.
    const checkedAt = Date.now();
    if (await env.FILES.head(deletedKey(contentId))) return true;
    remember(notDeletedAt, contentId, checkedAt, DELETED_CACHE_SIZE);
    edgePut(ctx, edge, new Response(null, {
      headers: { "cache-control": `public, max-age=${DELETED_CHECK_MS / 1000}`, [CHECKED_AT]: String(checkedAt) },
    }));
    return false;
  });
}

/**
 * A blob's whole body, from the edge cache or else from R2, or null if R2 doesn't have it.
 * Keyed by hash alone: blobs are named by their SHA-256, so equal hashes are equal bytes, and an
 * artifact only reaches a hash its own manifest lists. Shared files, such as the theme's fonts,
 * are then read from R2 once for every artifact.
 */
async function blobBody(env: Env, ctx: ExecutionContext, contentId: string, hash: string): Promise<ReadableStream | null> {
  const edge = edgeKey(env, "blob", hash);
  const hit = await edgeGet(edge);
  if (hit?.body) return hit.body;
  const object = await env.FILES.get(blobKey(contentId, hash));
  if (!object) return null;
  const [toClient, toCache] = object.body.tee();
  edgePut(ctx, edge, new Response(toCache, {
    headers: { "cache-control": `public, max-age=${EDGE_TTL_SECONDS}`, "content-length": String(object.size) },
  }));
  return toClient;
}

/** Whether an If-None-Match header names this ETag. */
function matchesEtag(header: string | null, etag: string): boolean {
  if (header === null) return false;
  return header.split(",").some((tag) => {
    const t = tag.trim();
    return t === "*" || t === etag || t === `W/${etag}`;
  });
}

function lookup(manifest: Manifest, path: string): ManifestEntry | null {
  // Own properties only, so "__proto__" or "constructor" never match.
  return Object.hasOwn(manifest.files, path) ? manifest.files[path]! : null;
}

export async function serveFile(request: Request, url: URL, env: Env, ctx: ExecutionContext): Promise<Response> {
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
    isDeleted(env, ctx, contentId),
    loadManifest(env, ctx, contentId, versionId),
  ]);
  if (deleted) return errorResponse(410, "deleted");
  if (!manifest) return notFound();
  const entry = lookup(manifest, path);
  if (!entry) return notFound();

  // The manifest has everything but the bytes, so HEAD and revalidation never wait for R2.
  const etag = `"${entry.hash}"`;
  const headers = new Headers();
  headers.set("content-type", entry.contentType);
  headers.set("etag", etag);
  headers.set("accept-ranges", "bytes");
  // The token is in the URL, so the cache never outlives it, and each page load
  // gets fresh URLs anyway. Private: never stored in a shared cache. Immutable: a version never
  // changes, so the browser needn't ask again while the token lasts.
  headers.set("cache-control", `private, max-age=${Math.max(0, Math.min(3600, exp - now))}, immutable`);

  if (matchesEtag(request.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });

  // A range is served only if If-Range, when sent, still names this file; otherwise the whole file.
  const ifRange = request.headers.get("if-range");
  if (request.headers.has("range") && (ifRange === null || ifRange === etag)) {
    // Ranges are mostly video in Safari: R2 reads just the bytes asked for, so they skip the edge cache.
    const object = await env.FILES.get(blobKey(contentId, entry.hash), { range: request.headers });
    if (!object) return missingBlob(contentId, entry.hash, path);
    const range = object.range as { offset?: number; length?: number; suffix?: number } | undefined;
    if (range) {
      const offset = range.suffix !== undefined ? object.size - range.suffix : (range.offset ?? 0);
      const length = range.suffix !== undefined ? range.suffix : (range.length ?? object.size - offset);
      headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${object.size}`);
      headers.set("content-length", String(length));
      if (request.method === "HEAD") {
        void object.body.cancel();
        return new Response(null, { status: 206, headers });
      }
      return new Response(object.body, { status: 206, headers });
    }
    headers.set("content-length", String(object.size));
    if (request.method === "HEAD") {
      void object.body.cancel();
      return new Response(null, { headers });
    }
    return new Response(object.body, { headers });
  }

  headers.set("content-length", String(entry.size));
  if (request.method === "HEAD") return new Response(null, { headers });
  const body = await blobBody(env, ctx, contentId, entry.hash);
  if (!body) return missingBlob(contentId, entry.hash, path);
  return new Response(body, { headers });
}

function missingBlob(contentId: string, hash: string, path: string): Response {
  console.error(`blob missing: ${blobKey(contentId, hash)} for ${path}`);
  return errorResponse(500, "file missing");
}

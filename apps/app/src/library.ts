/** Finding and reading published artifacts. Reads only. */
import {
  APP_ORIGIN,
  ID_PATTERN,
  blobKey,
  manifestKey,
  type Manifest,
  type ManifestEntry,
} from "@postcard/shared";
import { authorize, can, type Refusal, type Visibility } from "./permissions";
import type { Storage } from "./publish";
import type { Format } from "./render";
import type { User } from "./users";

export const LIST_PAGE_SIZE = 50;

export const shareUrl = (artifactId: string) => `${APP_ORIGIN}/a/${artifactId}`;

/** Accepts an artifact ID or its share link, because a link is what people paste. */
export function parseArtifactId(idOrUrl: string): string | null {
  const text = idOrUrl.trim();
  const prefix = shareUrl("");
  const id = text.startsWith(prefix) ? text.slice(prefix.length).replace(/[/?#].*$/, "") : text;
  return ID_PATTERN.test(id) ? id : null;
}

// Versions never change, so a manifest can be cached for the life of the isolate.
// Small and bounded so a busy isolate can't grow without limit.
const MANIFEST_CACHE_SIZE = 100;
const manifestCache = new Map<string, Manifest>();

async function loadManifest(bucket: R2Bucket, contentId: string, versionId: string): Promise<Manifest> {
  const key = manifestKey(contentId, versionId);
  const cached = manifestCache.get(key);
  if (cached) {
    // Map keeps insertion order: move to the end, so the oldest entry is first.
    manifestCache.delete(key);
    manifestCache.set(key, cached);
    return cached;
  }
  const object = await bucket.get(key);
  if (!object) throw new Error(`manifest missing: ${key}`);
  const manifest = await object.json<Manifest>();
  manifestCache.set(key, manifest);
  if (manifestCache.size > MANIFEST_CACHE_SIZE) manifestCache.delete(manifestCache.keys().next().value!);
  return manifest;
}

/**
 * Loads the file list of a version that D1 says exists. Throws if R2 doesn't have it.
 * Returns a fresh Map, so callers can change it and a path such as "constructor" only matches a real file.
 */
export async function loadFiles(
  bucket: R2Bucket,
  contentId: string,
  versionId: string,
): Promise<Map<string, ManifestEntry>> {
  return new Map(Object.entries((await loadManifest(bucket, contentId, versionId)).files));
}

// --- list ---

export type ListedArtifact = {
  id: string;
  title: string;
  format: Format;
  visibility: Visibility;
  versionId: string;
  createdAt: number;
  /** Null unless it was taken down. */
  takedownReason: string | null;
};
export type ArtifactPage = { artifacts: ListedArtifact[]; nextCursor: string | null };

// Names the last artifact of the page before. The ID separates artifacts made in the same millisecond.
const CURSOR = /^(\d{1,15})_([a-z0-9]{20})$/;

/** One page of the user's own artifacts, newest first. Returns null if the cursor isn't one of ours. */
export async function listArtifacts(
  db: D1Database,
  user: User,
  cursor?: string,
  pageSize = LIST_PAGE_SIZE,
): Promise<ArtifactPage | null> {
  const after = cursor === undefined ? null : CURSOR.exec(cursor);
  if (cursor !== undefined && !after) return null;

  // One extra row shows whether there is another page.
  const { results } = await db
    .prepare(
      `SELECT id, title, format, visibility, current_version_id AS versionId, created_at AS createdAt,
              CASE WHEN taken_down_at IS NOT NULL THEN COALESCE(takedown_reason, '') END AS takedownReason
       FROM artifacts
       WHERE created_by = ? AND deleted_at IS NULL AND current_version_id IS NOT NULL
         ${after ? "AND (created_at, id) < (?, ?)" : ""}
       ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
    .bind(user.id, ...(after ? [Number(after[1]), after[2]] : []), pageSize + 1)
    .all<ListedArtifact>();

  const artifacts = results.slice(0, pageSize);
  const last = artifacts.at(-1);
  return { artifacts, nextCursor: last && results.length > pageSize ? `${last.createdAt}_${last.id}` : null };
}

// --- read ---

export type OpenVersion = {
  id: string;
  contentId: string;
  title: string;
  format: Format;
  visibility: Visibility;
  versionId: string;
  liveVersionId: string;
  files: Map<string, ManifestEntry>;
};

export type OpenResult = { ok: true; version: OpenVersion } | { ok: false; error: Refusal | "no-version" };

/** Loads an artifact's file list: the live version, or for its creator, an older one by ID. */
export async function openVersion(
  storage: Storage,
  user: User,
  artifactId: string,
  versionId?: string,
): Promise<OpenResult> {
  const found = await authorize(storage.DB, user, "view", artifactId);
  if (!found.ok) return found;
  const { artifact } = found;
  if (!artifact.liveVersionId) return { ok: false, error: "no-artifact" };

  const wanted = versionId ?? artifact.liveVersionId;
  if (wanted !== artifact.liveVersionId) {
    // Before the lookup, so other people can't find out which versions exist.
    if (!can(user, "read_old_version", artifact)) return { ok: false, error: "not-creator" };
    const known = await storage.DB.prepare("SELECT 1 FROM versions WHERE id = ? AND artifact_id = ?")
      .bind(wanted, artifactId)
      .first();
    if (!known) return { ok: false, error: "no-version" };
  }

  return {
    ok: true,
    version: {
      id: artifactId,
      contentId: artifact.contentId,
      title: artifact.title,
      format: artifact.format,
      visibility: artifact.visibility,
      versionId: wanted,
      liveVersionId: artifact.liveVersionId,
      files: await loadFiles(storage.FILES, artifact.contentId, wanted),
    },
  };
}

/** The file's exact text, or null if it isn't UTF-8 text. */
export async function readText(bucket: R2Bucket, contentId: string, entry: ManifestEntry): Promise<string | null> {
  const key = blobKey(contentId, entry.hash);
  const object = await bucket.get(key);
  if (!object) throw new Error(`blob missing: ${key}`);
  const bytes = await object.arrayBuffer();
  try {
    // ignoreBOM keeps a byte order mark in the text instead of dropping it.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

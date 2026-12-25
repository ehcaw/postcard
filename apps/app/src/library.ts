/** Finding and reading published artifacts. Reads only. */
import {
  APP_ORIGIN,
  DEFAULT_WORKSPACE_ID,
  ID_PATTERN,
  blobKey,
  manifestKey,
  type Manifest,
  type ManifestEntry,
} from "@postcard/shared";
import type { Storage } from "./publish";

export const LIST_PAGE_SIZE = 50;

export const shareUrl = (artifactId: string) => `${APP_ORIGIN}/a/${artifactId}`;

/** Accepts an artifact ID or its share link, because a link is what people paste. */
export function parseArtifactId(idOrUrl: string): string | null {
  const text = idOrUrl.trim();
  const prefix = shareUrl("");
  const id = text.startsWith(prefix) ? text.slice(prefix.length).replace(/[/?#].*$/, "") : text;
  return ID_PATTERN.test(id) ? id : null;
}

/** The columns that callers need to find an artifact's files. */
export type ArtifactRow = {
  content_id: string;
  workspace_id: string;
  title: string;
  current_version_id: string | null;
};

/** Loads an artifact by ID, or null if there is none or it was deleted. Doesn't check access. */
export function findArtifact(db: D1Database, id: string): Promise<ArtifactRow | null> {
  return db
    .prepare("SELECT content_id, workspace_id, title, current_version_id FROM artifacts WHERE id = ? AND deleted_at IS NULL")
    .bind(id)
    .first<ArtifactRow>();
}

/**
 * Loads the file list of a version that D1 says exists. Throws if R2 doesn't have it.
 * Returns a Map, so a path such as "constructor" only matches a real file.
 */
export async function loadFiles(
  bucket: R2Bucket,
  contentId: string,
  versionId: string,
): Promise<Map<string, ManifestEntry>> {
  const key = manifestKey(contentId, versionId);
  const object = await bucket.get(key);
  if (!object) throw new Error(`manifest missing: ${key}`);
  return new Map(Object.entries((await object.json<Manifest>()).files));
}

// --- list ---

export type ListedArtifact = { id: string; title: string; versionId: string; createdAt: number };
export type ArtifactPage = { artifacts: ListedArtifact[]; nextCursor: string | null };

// Names the last artifact of the page before. The ID separates artifacts made in the same millisecond.
const CURSOR = /^(\d{1,15})_([a-z0-9]{20})$/;

/** One page of artifacts, newest first. Returns null if the cursor isn't one of ours. */
export async function listArtifacts(
  db: D1Database,
  cursor?: string,
  pageSize = LIST_PAGE_SIZE,
): Promise<ArtifactPage | null> {
  const after = cursor === undefined ? null : CURSOR.exec(cursor);
  if (cursor !== undefined && !after) return null;

  // One extra row shows whether there is another page.
  const { results } = await db
    .prepare(
      `SELECT id, title, current_version_id AS versionId, created_at AS createdAt FROM artifacts
       WHERE workspace_id = ? AND deleted_at IS NULL AND current_version_id IS NOT NULL
         ${after ? "AND (created_at, id) < (?, ?)" : ""}
       ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
    .bind(DEFAULT_WORKSPACE_ID, ...(after ? [Number(after[1]), after[2]] : []), pageSize + 1)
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
  versionId: string;
  liveVersionId: string;
  files: Map<string, ManifestEntry>;
};

export type OpenResult = { ok: true; version: OpenVersion } | { ok: false; error: "no-artifact" | "no-version" };

/** Loads an artifact's file list: the live version, or an older one by ID. */
export async function openVersion(storage: Storage, artifactId: string, versionId?: string): Promise<OpenResult> {
  const artifact = await findArtifact(storage.DB, artifactId);
  if (!artifact?.current_version_id || artifact.workspace_id !== DEFAULT_WORKSPACE_ID) {
    return { ok: false, error: "no-artifact" };
  }

  const wanted = versionId ?? artifact.current_version_id;
  if (wanted !== artifact.current_version_id) {
    const known = await storage.DB.prepare("SELECT 1 FROM versions WHERE id = ? AND artifact_id = ?")
      .bind(wanted, artifactId)
      .first();
    if (!known) return { ok: false, error: "no-version" };
  }

  return {
    ok: true,
    version: {
      id: artifactId,
      contentId: artifact.content_id,
      title: artifact.title,
      versionId: wanted,
      liveVersionId: artifact.current_version_id,
      files: await loadFiles(storage.FILES, artifact.content_id, wanted),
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

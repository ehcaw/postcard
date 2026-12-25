/** An artifact's history, for the `list_versions` and `rollback` MCP tools (DESIGN.md, "Publishing"). */
import { DEFAULT_WORKSPACE_ID } from "@postcard/shared";

export const VERSIONS_PAGE_SIZE = 50;

export type ListedVersion = { id: string; number: number; note: string | null; createdAt: number; isLive: boolean };
export type VersionsResult =
  | { ok: true; versions: ListedVersion[]; nextCursor: string | null }
  | { ok: false; error: "no-artifact" | "bad-cursor" };

// The number of the last version of the page before.
const CURSOR = /^[1-9]\d{0,14}$/;

/** One page of an artifact's versions, newest first. */
export async function listVersions(
  db: D1Database,
  artifactId: string,
  cursor?: string,
  pageSize = VERSIONS_PAGE_SIZE,
): Promise<VersionsResult> {
  if (cursor !== undefined && !CURSOR.test(cursor)) return { ok: false, error: "bad-cursor" };

  const liveVersionId = await findLiveVersion(db, artifactId);
  if (!liveVersionId) return { ok: false, error: "no-artifact" };

  // One extra row shows whether there is another page.
  const { results } = await db
    .prepare(
      `SELECT id, number, note, created_at AS createdAt FROM versions
       WHERE artifact_id = ? ${cursor === undefined ? "" : "AND number < ?"}
       ORDER BY number DESC LIMIT ?`,
    )
    .bind(artifactId, ...(cursor === undefined ? [] : [Number(cursor)]), pageSize + 1)
    .all<Omit<ListedVersion, "isLive">>();

  const versions = results.slice(0, pageSize).map((row) => ({ ...row, isLive: row.id === liveVersionId }));
  const last = versions.at(-1);
  return { ok: true, versions, nextCursor: last && results.length > pageSize ? String(last.number) : null };
}

export type RollbackResult =
  | { ok: true }
  | { ok: false; error: "no-artifact" | "no-version" | "already-live" }
  | { ok: false; error: "conflict"; liveVersionId: string };

/** Makes another version of the artifact live, if `baseVersionId` still is. Creates no version. */
export async function rollback(
  db: D1Database,
  artifactId: string,
  versionId: string,
  baseVersionId: string,
): Promise<RollbackResult> {
  // One statement checks and moves, so a publish at the same moment can't be overwritten.
  const moved = await db
    .prepare(
      `UPDATE artifacts SET current_version_id = ?1
       WHERE id = ?2 AND workspace_id = ?3 AND deleted_at IS NULL
         AND current_version_id = ?4 AND current_version_id <> ?1
         AND EXISTS (SELECT 1 FROM versions WHERE id = ?1 AND artifact_id = ?2)`,
    )
    .bind(versionId, artifactId, DEFAULT_WORKSPACE_ID, baseVersionId)
    .run();
  if (moved.meta.changes === 1) return { ok: true };

  // Nothing changed. Find out why.
  const liveVersionId = await findLiveVersion(db, artifactId);
  if (!liveVersionId) return { ok: false, error: "no-artifact" };
  if (liveVersionId !== baseVersionId) return { ok: false, error: "conflict", liveVersionId };
  return { ok: false, error: versionId === liveVersionId ? "already-live" : "no-version" };
}

function findLiveVersion(db: D1Database, artifactId: string): Promise<string | null> {
  return db
    .prepare("SELECT current_version_id FROM artifacts WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL")
    .bind(artifactId, DEFAULT_WORKSPACE_ID)
    .first<string>("current_version_id");
}

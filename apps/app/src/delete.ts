/** Deleting artifacts (DESIGN.md, "Publishing"). Rows and files are kept, so a mistake can be undone by hand. */
import { DEFAULT_WORKSPACE_ID, deletedKey } from "@postcard/shared";
import type { Storage } from "./publish";

/**
 * Marks an artifact as deleted, first in D1 and then in R2, where the content Worker looks.
 * Returns null if there is no such artifact.
 *
 * Safe to repeat. If the R2 write fails, this throws, and calling it again writes the marker.
 */
export async function deleteArtifact(storage: Storage, artifactId: string): Promise<{ title: string } | null> {
  const artifact = await storage.DB.prepare(
    // Deleting again keeps the first time.
    `UPDATE artifacts SET deleted_at = COALESCE(deleted_at, ?) WHERE id = ? AND workspace_id = ?
     RETURNING content_id, title`,
  )
    .bind(Date.now(), artifactId, DEFAULT_WORKSPACE_ID)
    .first<{ content_id: string; title: string }>();
  if (!artifact) return null;

  // Only the key matters, so writing it twice is harmless.
  await storage.FILES.put(deletedKey(artifact.content_id), "");
  return { title: artifact.title };
}

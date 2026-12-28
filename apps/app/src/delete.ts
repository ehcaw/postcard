/** Deleting artifacts (DESIGN.md, "Publishing"). A mistake can be undone by hand until purge.ts erases the files. */
import { deletedKey } from "@postcard/shared";
import { authorize, type Refusal } from "./permissions";
import type { Storage } from "./publish";
import type { User } from "./users";

export type DeleteResult = { ok: true; title: string } | { ok: false; error: Refusal };

/**
 * Marks an artifact as deleted, first in D1 and then in R2, where the content Worker looks.
 *
 * Safe to repeat. If the R2 write fails, this throws, and calling it again writes the marker.
 */
export async function deleteArtifact(storage: Storage, user: User, artifactId: string): Promise<DeleteResult> {
  const found = await authorize(storage.DB, user, "delete", artifactId);
  if (!found.ok) return found;

  // Deleting again keeps the first time.
  await storage.DB.prepare("UPDATE artifacts SET deleted_at = COALESCE(deleted_at, ?) WHERE id = ?")
    .bind(Date.now(), artifactId)
    .run();
  // Only the key matters, so writing it twice is harmless.
  await storage.FILES.put(deletedKey(found.artifact.contentId), "");
  return { ok: true, title: found.artifact.title };
}

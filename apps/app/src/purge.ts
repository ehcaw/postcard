/**
 * Erases the files of artifacts that were deleted a while ago (DESIGN.md, "Cleanup"). Runs daily.
 *
 * The rows stay, so that no new artifact gets the same ID or content name. Artifacts that were
 * taken down are kept, in case someone asks about them later.
 */
import { artifactPrefix, PURGE_AFTER_DAYS } from "@postcard/shared";
import { DAY_MS } from "./day";
import type { Storage } from "./publish";

/** Each takes at least three calls to D1 and R2, and one run may make 1,000. The rest wait a day. */
const MAX_ARTIFACTS_PER_RUN = 100;

/** Returns how many artifacts were erased. Throws at the end if any failed. The next run tries those again. */
export async function purgeDeleted({ DB, FILES }: Storage, now = Date.now()): Promise<number> {
  const { results } = await DB
    .prepare(
      `SELECT id, content_id AS contentId FROM artifacts
       WHERE deleted_at <= ? AND purged_at IS NULL AND taken_down_at IS NULL
       ORDER BY deleted_at LIMIT ?`,
    )
    .bind(now - PURGE_AFTER_DAYS * DAY_MS, MAX_ARTIFACTS_PER_RUN)
    .all<{ id: string; contentId: string }>();

  const errors: unknown[] = [];
  for (const { id, contentId } of results) {
    try {
      await eraseAll(FILES, artifactPrefix(contentId));
      // Only once everything is gone, so a failure halfway is tried again.
      await DB.prepare("UPDATE artifacts SET purged_at = ? WHERE id = ?").bind(now, id).run();
    } catch (err) {
      console.error(`erasing artifact ${id} failed`, err);
      errors.push(err);
    }
  }
  if (errors.length > 0) throw new AggregateError(errors, `${errors.length} artifacts couldn't be erased`);
  return results.length;
}

async function eraseAll(bucket: R2Bucket, prefix: string): Promise<void> {
  // Always the first page, because the objects on it are gone by the next round.
  for (;;) {
    const { objects, truncated } = await bucket.list({ prefix });
    if (objects.length > 0) await bucket.delete(objects.map((object) => object.key));
    if (!truncated) return;
  }
}

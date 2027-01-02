/**
 * Changing who can open an artifact (DESIGN.md, "Visibility").
 *
 * Narrowing happens at once. Widening only makes a request, which the creator confirms in the
 * browser (confirm.ts, or the Share popover in share-panel.ts). Nothing that MCP can call may reach confirmRequest().
 */
import { ID_PATTERN, randomId } from "@postcard/shared";
import { authorize, VISIBILITIES, type Refusal, type Visibility } from "./permissions";
import type { User } from "./users";

const REQUEST_LIFETIME_MS = 15 * 60 * 1000;

export type SetResult =
  | { ok: true; visibility: Visibility; requestId: string | null; changed: boolean }
  | { ok: false; error: Refusal };

/**
 * `requestId` is set if the change waits for confirmation. `visibility` is what it is now, and `changed`
 * is false if it already was.
 */
export async function setVisibility(
  db: D1Database,
  user: User,
  artifactId: string,
  wanted: Visibility,
): Promise<SetResult> {
  const found = await authorize(db, user, "set_visibility", artifactId);
  if (!found.ok) return found;

  // The statement itself checks that this doesn't widen, so a change at the same moment can't make it.
  const asOpen = VISIBILITIES.slice(VISIBILITIES.indexOf(wanted));
  const [changed] = await db.batch([
    db
      .prepare(
        `UPDATE artifacts SET visibility = ?
         WHERE id = ? AND deleted_at IS NULL AND taken_down_at IS NULL AND visibility IN (${asOpen.map(() => "?").join(", ")})`,
      )
      .bind(wanted, artifactId, ...asOpen),
    // The newest call wins, so an older request must not widen it again.
    db.prepare("DELETE FROM visibility_requests WHERE artifact_id = ?").bind(artifactId),
  ]);
  if (changed!.meta.changes === 1) {
    return { ok: true, visibility: wanted, requestId: null, changed: found.artifact.visibility !== wanted };
  }

  const requestId = randomId();
  await db
    .prepare(
      `INSERT INTO visibility_requests (id, artifact_id, requested_by, visibility, expires_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (artifact_id) DO UPDATE SET id = excluded.id, requested_by = excluded.requested_by,
         visibility = excluded.visibility, expires_at = excluded.expires_at`,
    )
    .bind(requestId, artifactId, user.id, wanted, Date.now() + REQUEST_LIFETIME_MS)
    .run();
  return { ok: true, visibility: found.artifact.visibility, requestId, changed: false };
}

export type VisibilityRequest = { artifactId: string; title: string; from: Visibility; to: Visibility };

/** A request that this user can still confirm. Null for any other, whatever the reason. */
export async function findRequest(db: D1Database, user: User, requestId: string): Promise<VisibilityRequest | null> {
  if (!ID_PATTERN.test(requestId)) return null;
  const request = await db
    .prepare(
      `SELECT artifact_id AS artifactId, visibility AS "to" FROM visibility_requests
       WHERE id = ? AND requested_by = ? AND expires_at > ?`,
    )
    .bind(requestId, user.id, Date.now())
    .first<{ artifactId: string; to: Visibility }>();
  if (!request) return null;
  const found = await authorize(db, user, "set_visibility", request.artifactId);
  return found.ok ? { ...request, title: found.artifact.title, from: found.artifact.visibility } : null;
}

/** Makes the change, once. Null if the request can't be confirmed, or no longer can. */
export async function confirmRequest(db: D1Database, user: User, requestId: string): Promise<VisibilityRequest | null> {
  const request = await findRequest(db, user, requestId);
  if (!request) return null;
  // The request is checked again as it is used, so two clicks, or a newer request, can't both count.
  const [changed] = await db.batch([
    db
      .prepare(
        `UPDATE artifacts SET visibility = ?1
         WHERE id = ?2 AND deleted_at IS NULL AND taken_down_at IS NULL
           AND EXISTS (SELECT 1 FROM visibility_requests WHERE id = ?3 AND artifact_id = ?2 AND expires_at > ?4)`,
      )
      .bind(request.to, request.artifactId, requestId, Date.now()),
    db.prepare("DELETE FROM visibility_requests WHERE id = ?").bind(requestId),
  ]);
  return changed!.meta.changes === 1 ? request : null;
}

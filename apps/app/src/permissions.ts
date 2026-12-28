/** Who may do what with an artifact (DESIGN.md, "Access checks"). Every access check goes through can(). */
import { ID_PATTERN } from "@postcard/shared";
import type { Format } from "./render";
import type { User } from "./users";

/** "view" is the page, and reading the live version. The others are only for the creator. */
export const ACTIONS = [
  "view",
  "read_old_version",
  "list_versions",
  "edit",
  "rollback",
  "delete",
  "share",
  "revoke",
  "set_visibility",
] as const;
export type Action = (typeof ACTIONS)[number];

/** From narrow to wide. */
export const VISIBILITIES = ["private", "unlisted", "public"] as const;
export type Visibility = (typeof VISIBILITIES)[number];

/** What the decision depends on. `hasGrant` is about the user being checked. */
export type Access = { createdBy: string; visibility: Visibility; hasGrant: boolean };

/** `user` is null for a signed-out visitor. */
export function can(user: User | null, action: Action, artifact: Access): boolean {
  if (user !== null && user.id === artifact.createdBy) return true;
  if (action !== "view") return false;
  // Anything but the two open values counts as private.
  return artifact.visibility === "public" || artifact.visibility === "unlisted" || (user !== null && artifact.hasGrant);
}

export type Artifact = Access & {
  contentId: string;
  title: string;
  format: Format;
  liveVersionId: string | null;
  deletedAt: number | null;
  takenDownAt: number | null;
  takedownReason: string | null;
};

/**
 * "no-artifact" also covers one the user can't see, so the answer doesn't reveal that it exists.
 * "not-creator" and "taken-down" are only for people who can see it, or could before the takedown.
 */
export type Refusal = "no-artifact" | "not-creator" | "taken-down";
/** `reason` is why it was taken down, and only its creator gets it. */
export type Refused = { ok: false; error: Refusal; reason?: string };
export type Authorized = { ok: true; artifact: Artifact } | Refused;

/** Loads an artifact if the user may do this with it. One that is deleted or taken down can only be deleted. */
export async function authorize(
  db: D1Database,
  user: User | null,
  action: Action,
  artifactId: string,
): Promise<Authorized> {
  if (!ID_PATTERN.test(artifactId)) return { ok: false, error: "no-artifact" };
  const row = await db
    .prepare(
      `SELECT content_id AS contentId, title, format, created_by AS createdBy, visibility,
              current_version_id AS liveVersionId, deleted_at AS deletedAt,
              taken_down_at AS takenDownAt, takedown_reason AS takedownReason,
              EXISTS (SELECT 1 FROM grants WHERE artifact_id = artifacts.id AND user_id = ?2) AS hasGrant
       FROM artifacts WHERE id = ?1`,
    )
    .bind(artifactId, user?.id ?? null)
    .first<Omit<Artifact, "hasGrant"> & { hasGrant: number }>();
  if (!row) return { ok: false, error: "no-artifact" };

  const artifact = { ...row, hasGrant: row.hasGrant === 1 };
  const allowed = can(user, action, artifact);
  if (artifact.deletedAt !== null && !(allowed && action === "delete")) return { ok: false, error: "no-artifact" };
  if (artifact.takenDownAt !== null && action !== "delete" && can(user, "view", artifact)) {
    const isCreator = user?.id === artifact.createdBy;
    return { ok: false, error: "taken-down", ...(isCreator && { reason: artifact.takedownReason ?? "" }) };
  }
  if (allowed) return { ok: true, artifact };
  return { ok: false, error: can(user, "view", artifact) ? "not-creator" : "no-artifact" };
}

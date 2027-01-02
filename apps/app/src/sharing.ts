/** Grants for email addresses, to view or edit, for the `share` and `revoke` MCP tools and the Share popover (DESIGN.md, "Sharing"). */
import { authorize, type Refusal, type Role, type Visibility } from "./permissions";
import { normalizeEmail, type User } from "./users";

/** Finds typos, and nothing more: only a verified sign-in proves that an address is real. */
const EMAIL = /^[^\s@<>()[\],;:"\\]+@[^\s@<>()[\],;:"\\.]+(?:\.[^\s@<>()[\],;:"\\.]+)+$/;
const MAX_EMAIL_LENGTH = 254;

/**
 * `sharedWith` is every address with a grant, oldest first, and `editors` the ones among them that may edit.
 * Neither says which ones have an account.
 */
export type Sharing = { ok: true; email: string; visibility: Visibility; sharedWith: string[]; editors: string[] };
export type Grant = { email: string; role: Role };
type SharingError = { ok: false; error: Refusal | "bad-email" };

/** The address in its stored form, or null if it isn't one. */
export function parseEmail(text: string): string | null {
  const email = normalizeEmail(text);
  return email.length <= MAX_EMAIL_LENGTH && EMAIL.test(email) ? email : null;
}

const grantsQuery = (db: D1Database, artifactId: string) =>
  db.prepare("SELECT email, role FROM grants WHERE artifact_id = ? ORDER BY created_at, email").bind(artifactId);

const toGrants = (result: D1Result | undefined) => result!.results as Grant[];
const lists = (grants: Grant[]) => ({
  sharedWith: grants.map((grant) => grant.email),
  editors: grants.filter((grant) => grant.role === "editor").map((grant) => grant.email),
});

/** Every grant, oldest first. The caller has checked access. */
export const listGrants = async (db: D1Database, artifactId: string) => toGrants(await grantsQuery(db, artifactId).all());

/**
 * Lets the person with this address view or edit the artifact. The grant is linked to their account, or
 * waits for their first sign-in (signInUser). Safe to repeat. Without `role`, an existing grant keeps its role.
 * `lostEdit` is true if they could edit before and now can only view. `moved` is true if the grant moved
 * to another account. Either way, open pages should check access again.
 */
export async function share(
  db: D1Database,
  user: User,
  artifactId: string,
  address: string,
  role?: Role,
): Promise<(Sharing & { lostEdit: boolean; moved: boolean }) | SharingError> {
  const found = await authorize(db, user, "share", artifactId);
  if (!found.ok) return found;
  const email = parseEmail(address);
  if (!email) return { ok: false, error: "bad-email" };

  const [before, , after, grants] = await db.batch([
    db.prepare("SELECT role, user_id FROM grants WHERE artifact_id = ? AND email = ?").bind(artifactId, email),
    // Sharing again moves the grant if the address now belongs to another account.
    db
      .prepare(
        `INSERT INTO grants (artifact_id, email, user_id, created_at, role)
         VALUES (?1, ?2, (SELECT id FROM users WHERE email = ?2), ?3, COALESCE(?4, 'viewer'))
         ON CONFLICT (artifact_id, email) DO UPDATE SET user_id = COALESCE(excluded.user_id, user_id), role = COALESCE(?4, role)`,
      )
      .bind(artifactId, email, Date.now(), role ?? null),
    db.prepare("SELECT role, user_id FROM grants WHERE artifact_id = ? AND email = ?").bind(artifactId, email),
    grantsQuery(db, artifactId),
  ]);
  type Row = { role: Role; user_id: string | null };
  const [was, is] = [before!.results[0] as Row | undefined, after!.results[0] as Row];
  const lostEdit = was?.role === "editor" && is.role === "viewer";
  // The account that had the grant through this address lost it.
  const moved = was?.user_id != null && was.user_id !== is.user_id;
  return { ok: true, email, visibility: found.artifact.visibility, ...lists(toGrants(grants)), lostEdit, moved };
}

/**
 * Changes what the person with this address may do. Unlike share(), it never adds a grant, so a change
 * sent just after someone removed the address can't bring it back. `changed` is false if nothing changed.
 */
export async function setRole(
  db: D1Database,
  user: User,
  artifactId: string,
  address: string,
  role: Role,
): Promise<(Sharing & { changed: boolean }) | SharingError> {
  const found = await authorize(db, user, "share", artifactId);
  if (!found.ok) return found;
  const email = parseEmail(address);
  if (!email) return { ok: false, error: "bad-email" };

  const [updated, grants] = await db.batch([
    db.prepare("UPDATE grants SET role = ?3 WHERE artifact_id = ?1 AND email = ?2 AND role != ?3").bind(artifactId, email, role),
    grantsQuery(db, artifactId),
  ]);
  return { ok: true, email, visibility: found.artifact.visibility, ...lists(toGrants(grants)), changed: updated!.meta.changes > 0 };
}

/** Removes the grant for this address, linked or not. `removed` is false if there was none. */
export async function revoke(
  db: D1Database,
  user: User,
  artifactId: string,
  address: string,
): Promise<(Sharing & { removed: boolean }) | SharingError> {
  const found = await authorize(db, user, "revoke", artifactId);
  if (!found.ok) return found;
  const email = parseEmail(address);
  if (!email) return { ok: false, error: "bad-email" };

  const [deleted, grants] = await db.batch([
    db.prepare("DELETE FROM grants WHERE artifact_id = ? AND email = ?").bind(artifactId, email),
    grantsQuery(db, artifactId),
  ]);
  return {
    ok: true,
    email,
    visibility: found.artifact.visibility,
    ...lists(toGrants(grants)),
    removed: deleted!.meta.changes > 0,
  };
}

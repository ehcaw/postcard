/** View-only grants for email addresses, for the `share` and `revoke` MCP tools and the Share popover (DESIGN.md, "Sharing"). */
import { authorize, type Refusal, type Visibility } from "./permissions";
import { normalizeEmail, type User } from "./users";

/** Finds typos, and nothing more: only a verified sign-in proves that an address is real. */
const EMAIL = /^[^\s@<>()[\],;:"\\]+@[^\s@<>()[\],;:"\\.]+(?:\.[^\s@<>()[\],;:"\\.]+)+$/;
const MAX_EMAIL_LENGTH = 254;

/** `sharedWith` is every address with a grant, oldest first. It doesn't say which ones have an account. */
export type Sharing = { ok: true; email: string; visibility: Visibility; sharedWith: string[] };
type SharingError = { ok: false; error: Refusal | "bad-email" };

/** The address in its stored form, or null if it isn't one. */
export function parseEmail(text: string): string | null {
  const email = normalizeEmail(text);
  return email.length <= MAX_EMAIL_LENGTH && EMAIL.test(email) ? email : null;
}

const grantsQuery = (db: D1Database, artifactId: string) =>
  db.prepare("SELECT email FROM grants WHERE artifact_id = ? ORDER BY created_at, email").bind(artifactId);

const toEmails = (result: D1Result | undefined) => (result!.results as { email: string }[]).map((row) => row.email);

/** Every address with a grant, oldest first. The caller has checked access. */
export const listGrants = async (db: D1Database, artifactId: string) => toEmails(await grantsQuery(db, artifactId).all());

/**
 * Lets the person with this address view the artifact. The grant is linked to their account, or
 * waits for their first sign-in (signInUser). Safe to repeat.
 */
export async function share(
  db: D1Database,
  user: User,
  artifactId: string,
  address: string,
): Promise<Sharing | SharingError> {
  const found = await authorize(db, user, "share", artifactId);
  if (!found.ok) return found;
  const email = parseEmail(address);
  if (!email) return { ok: false, error: "bad-email" };

  const [, grants] = await db.batch([
    // Sharing again moves the grant if the address now belongs to another account.
    db
      .prepare(
        `INSERT INTO grants (artifact_id, email, user_id, created_at)
         VALUES (?1, ?2, (SELECT id FROM users WHERE email = ?2), ?3)
         ON CONFLICT (artifact_id, email) DO UPDATE SET user_id = COALESCE(excluded.user_id, user_id)`,
      )
      .bind(artifactId, email, Date.now()),
    grantsQuery(db, artifactId),
  ]);
  return { ok: true, email, visibility: found.artifact.visibility, sharedWith: toEmails(grants) };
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
    sharedWith: toEmails(grants),
    removed: deleted!.meta.changes > 0,
  };
}

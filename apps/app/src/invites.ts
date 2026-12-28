/**
 * Who may create artifacts (DESIGN.md, "Invites"). Viewing never needs an invite.
 *
 * An invite is for an email address. It counts once someone signs in with that verified address:
 * at once if they have an account, or in signInUser() if they don't.
 */
import { parseEmail } from "./sharing";
import type { User } from "./users";

const LIST_LIMIT = 200;

type NotAdmin = { ok: false; error: "not-admin" };
const notAdmin: NotAdmin = { ok: false, error: "not-admin" };
const badEmail = { ok: false, error: "bad-email" } as const;

/** `hasAccount` is false if the invite waits for the first sign-in. */
export type InviteResult = { ok: true; email: string; hasAccount: boolean } | NotAdmin | typeof badEmail;

/** Safe to repeat. */
export async function invite(db: D1Database, admin: User, address: string): Promise<InviteResult> {
  if (!admin.isAdmin) return notAdmin;
  const email = parseEmail(address);
  if (!email) return badEmail;
  // One batch, so a first sign-in at the same moment comes before or after both.
  const [updated] = await db.batch([
    db.prepare("UPDATE users SET can_create = 1 WHERE email = ?").bind(email),
    db
      .prepare(
        `INSERT INTO invites (email, created_by, created_at)
         SELECT ?1, ?2, ?3 WHERE NOT EXISTS (SELECT 1 FROM users WHERE email = ?1)
         ON CONFLICT (email) DO NOTHING`,
      )
      .bind(email, admin.id, Date.now()),
  ]);
  return { ok: true, email, hasAccount: updated!.meta.changes > 0 };
}

export type UninviteResult =
  | { ok: true; email: string; changed: "account" | "invite" | "nothing" }
  | NotAdmin
  | typeof badEmail
  | { ok: false; error: "is-admin" };

/** The person can no longer create, edit or upload. What they made stays, and they can still manage it. */
export async function uninvite(db: D1Database, admin: User, address: string): Promise<UninviteResult> {
  if (!admin.isAdmin) return notAdmin;
  const email = parseEmail(address);
  if (!email) return badEmail;
  const [account, waiting, admins] = await db.batch([
    db.prepare("UPDATE users SET can_create = 0 WHERE email = ? AND is_admin = 0 AND can_create = 1").bind(email),
    db.prepare("DELETE FROM invites WHERE email = ?").bind(email),
    db.prepare("SELECT 1 FROM users WHERE email = ? AND is_admin = 1").bind(email),
  ]);
  if (admins!.results.length > 0) return { ok: false, error: "is-admin" };
  const changed = account!.meta.changes > 0 ? "account" : waiting!.meta.changes > 0 ? "invite" : "nothing";
  return { ok: true, email, changed };
}

export type Creator = { email: string | null; artifacts: number; createdAt: number };
export type Waiting = { email: string; createdAt: number };

/** The newest accounts that may create, and the newest invites that nobody has used. */
export async function listInvites(
  db: D1Database,
  admin: User,
): Promise<{ ok: true; creators: Creator[]; waiting: Waiting[] } | NotAdmin> {
  if (!admin.isAdmin) return notAdmin;
  const [creators, waiting] = await db.batch([
    db
      .prepare(
        `SELECT email, created_at AS createdAt,
                (SELECT COUNT(*) FROM artifacts WHERE created_by = users.id AND deleted_at IS NULL) AS artifacts
         FROM users WHERE can_create = 1 ORDER BY created_at DESC LIMIT ?`,
      )
      .bind(LIST_LIMIT),
    db.prepare("SELECT email, created_at AS createdAt FROM invites ORDER BY created_at DESC LIMIT ?").bind(LIST_LIMIT),
  ]);
  return { ok: true, creators: creators!.results as Creator[], waiting: waiting!.results as Waiting[] };
}

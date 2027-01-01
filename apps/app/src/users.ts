/** Accounts (DESIGN.md, "Accounts"). */
import { randomId } from "@postcard/shared";

export type User = {
  id: string;
  workspaceId: string;
  /** Set by an invite (invites.ts), or at the first sign-in while sign-ups are open. */
  canCreate: boolean;
  /** Can invite people and take artifacts down. Only set by hand in D1. */
  isAdmin: boolean;
};

export const USER_COLUMNS = "users.id, users.workspace_id, users.can_create, users.is_admin";
export type UserRow = { id: string; workspace_id: string; can_create: number; is_admin: number };
export const toUser = (row: UserRow): User => ({
  id: row.id,
  workspaceId: row.workspace_id,
  canCreate: row.can_create === 1,
  isAdmin: row.is_admin === 1,
});

/** The account for a WorkOS user, or null before their first sign-in. */
export async function findWorkosUser(db: D1Database, workosUserId: string): Promise<User | null> {
  const row = await db
    .prepare(`SELECT ${USER_COLUMNS} FROM users WHERE workos_user_id = ?`)
    .bind(workosUserId)
    .first<UserRow>();
  return row && toUser(row);
}

/** The account's verified address, or null if another account has verified it since. */
export const findEmail = (db: D1Database, user: User) =>
  db.prepare("SELECT email FROM users WHERE id = ?").bind(user.id).first<string | null>("email");

/** Only A to Z change, as in SQLite's lower(), so no other letter can turn into one of them. */
export const normalizeEmail = (email: string) => email.trim().replace(/[A-Z]+/g, (letters) => letters.toLowerCase());

/**
 * The account for a WorkOS user, created at the first sign-in. `email` must be verified. It never
 * decides which account someone gets, because an address can move to another person. It does link
 * the grants, and use the invite, that were waiting for this address. With `open`, a new account can
 * create without an invite. An existing account is left as it is, so `uninvite` still sticks.
 */
export async function signInUser(db: D1Database, workosUserId: string, email: string, open = false): Promise<User> {
  const address = normalizeEmail(email);
  const [, signedIn] = await db.batch([
    // The last account to verify an address has it, so a new grant can't go to someone who had it before.
    db
      .prepare("UPDATE users SET email = NULL WHERE email = ? AND workos_user_id IS NOT ?")
      .bind(address, workosUserId),
    db
      .prepare(
        `INSERT INTO users (id, workos_user_id, email, workspace_id, can_create, created_at)
         VALUES (?1, ?2, ?3, ?4, ?6 OR EXISTS (SELECT 1 FROM invites WHERE email = ?3), ?5)
         ON CONFLICT (workos_user_id) DO UPDATE
           SET email = excluded.email,
               can_create = MAX(users.can_create, EXISTS (SELECT 1 FROM invites WHERE email = excluded.email))
         RETURNING id, workspace_id, can_create, is_admin`,
      )
      .bind(randomId(), workosUserId, address, randomId(), Date.now(), open ? 1 : 0),
    // Grants that are already linked stay with the person they were linked to.
    db
      .prepare(
        `UPDATE grants SET user_id = (SELECT id FROM users WHERE workos_user_id = ?)
         WHERE email = ? AND user_id IS NULL`,
      )
      .bind(workosUserId, address),
    db.prepare("DELETE FROM invites WHERE email = ?").bind(address),
  ]);
  return toUser(signedIn!.results[0] as UserRow);
}

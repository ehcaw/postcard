/** Accounts (DESIGN.md, "Accounts"). */
import { randomId } from "@postcard/shared";

export type User = {
  id: string;
  workspaceId: string;
  /** Set by hand in D1 until there are invites. */
  canCreate: boolean;
};

/**
 * The account that existed before there was sign-in (migrations/0003_accounts.sql). The MCP secret and
 * Cloudflare Access both stand for it, because only the owner has them. Goes away with them in ticket 24.
 */
const OWNER_USER_ID = "u0000000000000000001";

export const USER_COLUMNS = "users.id, users.workspace_id, users.can_create";
export type UserRow = { id: string; workspace_id: string; can_create: number };
export const toUser = (row: UserRow): User => ({
  id: row.id,
  workspaceId: row.workspace_id,
  canCreate: row.can_create === 1,
});

async function findUser(db: D1Database, id: string): Promise<User | null> {
  const row = await db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).bind(id).first<UserRow>();
  return row && toUser(row);
}

/** The account for a WorkOS user, or null before their first sign-in. */
export async function findWorkosUser(db: D1Database, workosUserId: string): Promise<User | null> {
  const row = await db
    .prepare(`SELECT ${USER_COLUMNS} FROM users WHERE workos_user_id = ?`)
    .bind(workosUserId)
    .first<UserRow>();
  return row && toUser(row);
}

/**
 * The account for a WorkOS user, created at the first sign-in. `email` must be verified. It is only
 * stored, never used to find an account, because an address can move to another person.
 */
export async function signInUser(db: D1Database, workosUserId: string, email: string): Promise<User> {
  const row = await db
    .prepare(
      `INSERT INTO users (id, workos_user_id, email, workspace_id, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (workos_user_id) DO UPDATE SET email = excluded.email
       RETURNING id, workspace_id, can_create`,
    )
    .bind(randomId(), workosUserId, email.toLowerCase(), randomId(), Date.now())
    .first<UserRow>();
  return toUser(row!);
}

export async function findOwner(db: D1Database): Promise<User> {
  const owner = await findUser(db, OWNER_USER_ID);
  if (!owner) throw new Error("the owner's account is missing. Were the D1 migrations applied?");
  return owner;
}

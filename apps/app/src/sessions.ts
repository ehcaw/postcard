/** Web sessions (DESIGN.md, "Web login"). The browser has a random ID, and D1 has only its hash. */
import { toBase64Url } from "@postcard/shared";
import { toUser, USER_COLUMNS, type User, type UserRow } from "./users";

const COOKIE = "__Host-session";
const LIFETIME_SECONDS = 7 * 24 * 60 * 60;

/** Base64url of 32 random bytes. */
export const SECRET_PATTERN = /^[\w-]{43}$/;
export const randomSecret = () => toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
export const sha256 = async (text: string) =>
  toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));

/** Lax, because people arrive from links on other sites, and from WorkOS. */
export const cookie = (name: string, value: string, maxAge: number) =>
  `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;

export function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

async function cookieHash(request: Request): Promise<string | null> {
  const id = readCookie(request, COOKIE);
  return id !== null && SECRET_PATTERN.test(id) ? sha256(id) : null;
}

/** Returns the cookie to set. Also clears out expired sessions. */
export async function startSession(db: D1Database, userId: string, workosSessionId: string): Promise<string> {
  const id = randomSecret();
  const now = Date.now();
  await db.batch([
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
    db
      .prepare("INSERT INTO sessions (id_hash, user_id, workos_session_id, expires_at) VALUES (?, ?, ?, ?)")
      .bind(await sha256(id), userId, workosSessionId, now + LIFETIME_SECONDS * 1000),
  ]);
  return cookie(COOKIE, id, LIFETIME_SECONDS);
}

/** Who is signed in, or null. */
export async function findSession(db: D1Database, request: Request): Promise<{ user: User; email: string } | null> {
  const hash = await cookieHash(request);
  if (!hash) return null;
  const row = await db
    .prepare(
      `SELECT ${USER_COLUMNS}, users.email FROM sessions JOIN users ON users.id = sessions.user_id
       WHERE sessions.id_hash = ? AND sessions.expires_at > ?`,
    )
    .bind(hash, Date.now())
    .first<UserRow & { email: string | null }>();
  return row && { user: toUser(row), email: row.email ?? "" };
}

/** Ends the browser's session, if it has one. */
export async function endSession(
  db: D1Database,
  request: Request,
): Promise<{ workosSessionId: string | null; clearCookie: string }> {
  const hash = await cookieHash(request);
  const row = hash
    ? await db
        .prepare("DELETE FROM sessions WHERE id_hash = ? RETURNING workos_session_id AS id")
        .bind(hash)
        .first<{ id: string }>()
    : null;
  return { workosSessionId: row?.id ?? null, clearCookie: cookie(COOKIE, "", 0) };
}

/** Test accounts. */
import { randomId } from "@postcard/shared";
import { env } from "cloudflare:workers";
import { startSession } from "../src/sessions";
import { findWorkosUser, type User } from "../src/users";

export const OWNER_WORKOS_ID = "user_owner";
/** The account made by the migration, linked by hand as in docs/workos-setup.md. */
await env.DB.prepare("UPDATE users SET workos_user_id = ? WHERE id = 'u0000000000000000001'").bind(OWNER_WORKOS_ID).run();
export const owner: User = (await findWorkosUser(env.DB, OWNER_WORKOS_ID))!;

/** The headers of a browser where the user is signed in. */
export const signedIn = async (user: { id: string }) => ({
  cookie: (await startSession(env.DB, user.id, "session_x")).split(";")[0]!,
});

export async function newUser({ canCreate = false } = {}): Promise<User> {
  const user = { id: randomId(), workspaceId: randomId(), canCreate, isAdmin: false };
  await env.DB.prepare(
    "INSERT INTO users (id, workos_user_id, email, workspace_id, can_create, created_at) VALUES (?, ?, ?, ?, ?, 0)",
  )
    .bind(user.id, `user_${user.id}`, `${user.id}@example.com`, user.workspaceId, Number(canCreate))
    .run();
  return user;
}

/** Gives the user a linked grant, view-only unless the role says otherwise. */
export const grant = (artifactId: string, user: User, role: "viewer" | "editor" = "viewer") =>
  env.DB.prepare("INSERT INTO grants (artifact_id, email, user_id, created_at, role) VALUES (?, ?, ?, 0, ?)")
    .bind(artifactId, `${user.id}@example.com`, user.id, role)
    .run();

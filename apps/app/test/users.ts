/** Test accounts. */
import { randomId } from "@postcard/shared";
import { env } from "cloudflare:workers";
import { findOwner, type User } from "../src/users";

/** The owner's account, which the MCP secret and the Access login stand for. */
export const owner = await findOwner(env.DB);

export async function newUser({ canCreate = false } = {}): Promise<User> {
  const user = { id: randomId(), workspaceId: randomId(), canCreate };
  await env.DB.prepare(
    "INSERT INTO users (id, workos_user_id, email, workspace_id, can_create, created_at) VALUES (?, ?, ?, ?, ?, 0)",
  )
    .bind(user.id, `user_${user.id}`, `${user.id}@example.com`, user.workspaceId, Number(canCreate))
    .run();
  return user;
}

/** Gives the user a linked, view-only grant. */
export const grant = (artifactId: string, user: User) =>
  env.DB.prepare("INSERT INTO grants (artifact_id, email, user_id, created_at) VALUES (?, ?, ?, 0)")
    .bind(artifactId, `${user.id}@example.com`, user.id)
    .run();

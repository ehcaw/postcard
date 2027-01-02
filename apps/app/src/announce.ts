/**
 * Telling open pages that something changed (DESIGN.md, "Editing together").
 *
 * - "published": another version is live. Viewers get "check", and ask /live/<id> for it. Editors get a notice.
 * - "access": who may open it changed. Every connection closes with CLOSE_CHECK, so each page comes back
 *   through the Worker's access check, or reloads to show why it can't.
 *
 * Call it after the change is stored, and only if it succeeded.
 */
import { findRoom } from "./socket";

export type Announcement = "published" | "access";

/** Never throws: the change is already made, and pages that miss this still check within the hour. */
export async function announce(env: Env, artifactId: string, what: Announcement): Promise<void> {
  try {
    const room = await findRoom(env, artifactId);
    await room.announce(what);
  } catch (err) {
    console.error("announcing a change failed", artifactId, what, err);
  }
}

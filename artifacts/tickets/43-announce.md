# 43. Announce changes

Depends on: 42

Whenever something changes what people see at `/a/<id>`, tell the artifact's room, so that it can tell open pages. Today an open page never learns that a new version was published, or that it was deleted or made private.

## Background

- There are two kinds of change:
  - `"published"`: another version is live. Viewers get `check`. (After ticket 47, editors get `{ type: "published" }`.)
  - `"access"`: fewer people may open it (deleted, taken down, made private, someone removed). Every connection is closed with `CLOSE_CHECK` (4000). Each page then asks `/live/<id>` again, which checks access again. People who still have access simply reconnect.
- The room reads the artifact itself from D1. **Never pass it the new version or anything else from the caller**: the room checks what is true, so a late or repeated announcement can't do harm.
- The change is already saved when we announce it. So `announce` never throws: if the room is down, pages find out at their next reconnect or reload. Log the error.
- Announcing costs a DO request (the free plan has 100,000 a day). Only announce after a change that happened, not after a refusal or a no-op.

## Steps

1. `apps/app/src/announce.ts`, new:

   ```ts
   /** Tells open pages that an artifact changed (DESIGN.md, "Editing together"). */
   import { findRoom } from "./socket";

   /**
    * Call this after anything that changes what people see at /a/<id>:
    * "published" if another version is live, "access" if fewer people may open it.
    *
    * Never throws, because the change itself is already saved. Pages that miss this see it when they reconnect or reload.
    */
   export async function announce(env: Env, artifactId: string, change: "published" | "access"): Promise<void> {
     try {
       await (await findRoom(env, artifactId)).announce(change);
     } catch (err) {
       console.error(`announcing "${change}" failed`, err);
     }
   }
   ```

2. `Room.announce` in `room.ts`. In this ticket there is no draft yet, so:

   ```ts
   /** announce.ts. Reads the artifact itself, so a late or repeated call does no harm. */
   async announce(change: "published" | "access"): Promise<void> {
     if (change === "published") {
       for (const connection of this.getConnections("viewer")) connection.send("check");
       return;
     }
     // Everyone must be let in again by the Worker, which checks access.
     // super.getConnections(), not this.getConnections(): that one means editors only.
     for (const connection of super.getConnections()) connection.close(CLOSE_CHECK, "Access changed");
   }
   ```

   Ticket 47 puts this in its queue and makes it read D1 to replace an old draft. Don't do that here.

3. Call `await announce(env, id, ...)` after the change succeeded, in each of these places. Read each function first: call it only on the success path.

   | Where | When | Change |
   |---|---|---|
   | `mcp.ts`, `edit()` | `result.ok` | `"published"` |
   | `mcp.ts`, `rollBack()` | `result.ok` | `"published"` |
   | `mcp.ts`, `remove()` (the `delete` tool) | `deleted.ok` | `"access"` |
   | `mcp.ts`, `revokeFrom()` | `result.ok && result.removed` | `"access"` |
   | `mcp.ts`, `changeVisibility()` | ok, and the new visibility is `"private"` | `"access"` |
   | `mcp-admin.ts`, `take_down` | ok | `"access"` |
   | `share-panel.ts` | a Remove, or visibility saved as `"private"` | `"access"` |

   Check whether `restore` (undo a delete) or anything else on `main` now changes what `/a/<id>` shows. A restore only lets more people in, so it needs nothing. If you find something else, add it and say so in the pull request.

   Does `create` need one? No: nobody can have a new artifact open.

4. Tests, in `apps/app/test/live.test.ts` (it has the WebSocket helpers from ticket 42):
   - Connect a viewer. Publish a new version with the MCP `edit` tool (`test/mcp-client.ts`). The viewer gets `check`.
   - The same after `rollback`.
   - A viewer is closed with 4000 after: `delete`, `revoke` of someone, `set_visibility` to private, Remove in the Share popover, `take_down`.
   - After a `revoke` of an address that had no grant, the viewer is not closed. (Wait for something else first, then assert, as `until` in `sockets.ts` says.)
   - `announce` with a room that throws doesn't throw: call it with an `env` whose `ROOM.getByName` throws, and check `console.error` was called (`vi.spyOn`).

## Gotchas

- `connection.close` in a hibernating room still works: PartyServer finds the sockets with `ctx.getWebSockets()`.
- A viewer that gets 4000 and then reconnects to a deleted artifact gets a socket that closes with 4000 again (ticket 42). theme/live.js must not loop on that: it asks `/live/<id>` first, gets 404, and reloads. Ticket 44 checks this.

## Accept when

- [ ] `pnpm check` passes, with the tests above
- [ ] Every row of the table calls `announce`, and only on success

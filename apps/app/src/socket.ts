/** WebSocket connections from our own pages to the rooms (room.ts). */
import { getServerByName } from "partyserver";

/**
 * The close code that means "check whether you may still be here". Browsers can't read the status of
 * a refused WebSocket request, so we accept the connection and close it with this code instead.
 */
export const CLOSE_CHECK = 4000;

export const isSocketRequest = (request: Request) => request.headers.get("upgrade")?.toLowerCase() === "websocket";

export function refuseSocket(): Response {
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  server.close(CLOSE_CHECK, "Refused");
  return new Response(null, { status: 101, webSocket: client });
}

/**
 * Connects the browser to a room. The caller has checked the Origin and the person's access.
 *
 * The room gets a new request with only these parameters, never the browser's cookies or headers:
 * PartyServer trusts some of its own headers, and a room has no use for a session.
 */
export function joinRoom(room: DurableObjectStub, params: Record<string, string>): Promise<Response> {
  const query = new URLSearchParams(params);
  return room.fetch(new Request(`https://room/?${query}`, { headers: { upgrade: "websocket" } }));
}

/**
 * The room of an artifact, ready for its methods to be called (room.ts).
 * Always use this, never env.ROOM.getByName: a method called on that runs before the room's onStart,
 * so its tables may not exist yet.
 */
export const findRoom = (env: Env, artifactId: string) => getServerByName(env.ROOM, artifactId);

/**
 * The room of an artifact (DESIGN.md, "Editing together"). One per artifact, named by its ID.
 *
 * Two kinds of connection, told apart by their tag, which the Worker sets after checking access:
 * - "viewer": a page at /a/<id>. It gets only the text "check", when another version is live, and
 *   never any of the draft. Everything it sends is ignored.
 * - "editor": a page at /edit/<id>. It syncs the draft, a Yjs document with one Y.Text per file.
 *
 * YServer sends to `this.getConnections()` with no tag, for every document update and awareness change.
 * We override that to mean editors only, and `broadcast` too, which PartyServer doesn't route through
 * getConnections, so the draft can't reach a viewer by any path.
 *
 * announce.ts calls `announce` when the artifact changes.
 */
import type { Connection, ConnectionContext } from "partyserver";
import { YServer } from "y-partyserver";
import type { Announcement } from "./announce";
import { CLOSE_CHECK } from "./socket";

/** Far more than we expect. */
const MAX_CONNECTIONS = 1000;

export class Room extends YServer<Cloudflare.Env> {
  static options = { hibernate: true };

  async onStart(): Promise<void> {
    await super.onStart();
    // Answers the pings of theme/live.js without waking the room.
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  /** YServer's broadcasts go to editors only. Pass a tag to get others. */
  getConnections<T = unknown>(tag?: string): Iterable<Connection<T>> {
    return super.getConnections<T>(tag ?? "editor");
  }

  /** Editors only, like getConnections. PartyServer's own broadcast goes to every connection, viewers included. */
  broadcast(message: string | ArrayBuffer | ArrayBufferView, without?: string[], tag = "editor"): void {
    for (const connection of this.getConnections(tag)) {
      if (without?.includes(connection.id)) continue;
      try {
        connection.send(message);
      } catch {
        connection.close(1011, "Unexpected error");
      }
    }
  }

  getConnectionTags(_connection: Connection, { request }: ConnectionContext): string[] {
    // Set by the Worker (socket.ts, joinRoom). The browser's request never reaches the room.
    return [new URL(request.url).searchParams.get("role") === "editor" ? "editor" : "viewer"];
  }

  #isEditor(connection: Connection): boolean {
    return connection.tags.includes("editor");
  }

  onConnect(connection: Connection, context: ConnectionContext): void {
    if (this.ctx.getWebSockets().length > MAX_CONNECTIONS) return connection.close(1013, "The room is full");
    if (!this.#isEditor(connection)) {
      // Something was published between loading the page and connecting (live.ts).
      if (new URL(context.request.url).searchParams.has("behind")) connection.send("check");
      return;
    }
    super.onConnect(connection, context);
  }

  onMessage(connection: Connection, message: string | ArrayBuffer | ArrayBufferView): void {
    if (this.#isEditor(connection)) super.onMessage(connection, message);
  }

  onClose(connection: Connection, code: number, reason: string, wasClean: boolean): void {
    if (this.#isEditor(connection)) super.onClose(connection, code, reason, wasClean);
  }

  onCustomMessage(): void {}

  /** What a change means for the pages connected now (announce.ts). It only says what happened, so no data to trust. */
  announce(what: Announcement): void {
    if (what === "access") {
      // Editors too: an editor may have lost their grant.
      for (const socket of this.ctx.getWebSockets()) {
        try {
          socket.close(CLOSE_CHECK, "Check access");
        } catch {
          // Already closing.
        }
      }
      return;
    }
    for (const viewer of this.getConnections("viewer")) {
      try {
        viewer.send("check");
      } catch {
        viewer.close(1011, "Unexpected error");
      }
    }
    this.broadcastCustomMessage("published");
  }
}

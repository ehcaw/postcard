# 42. One room per artifact

Depends on: nothing

Add the Durable Object that everyone with an artifact open connects to, and connect the viewer page to it. In this ticket the room only tells viewers to `check`; drafts come in ticket 47. But the class is built for both from the start, so that a draft can never reach a viewer.

## Background

- [PartyServer](https://github.com/cloudflare/partykit/tree/main/packages/partyserver) 0.5.10 wraps a Durable Object (DO) with WebSockets. [y-partyserver](https://github.com/cloudflare/partykit/tree/main/packages/y-partyserver) 2.2.0 adds a Yjs document (`YServer`).
- **Read `apps/app/node_modules/y-partyserver/dist/server/index.js` before you start.** Every broadcast in `YServer` (document updates, awareness, `broadcastCustomMessage`) loops over `this.getConnections()` with no tag. So we override `getConnections` to mean editors only. That one override is what keeps drafts away from viewers.
- Connections get a tag from `getConnectionTags`, from a parameter that **our Worker** puts on a fresh request. The browser's own request never reaches the room (see `joinRoom` below). PartyServer trusts some `x-partykit-*` headers, so passing the browser's request through would let a browser pick its own role.
- On the free plan, a DO must be a SQLite class (`new_sqlite_classes`), and DOs have 100,000 requests a day. Incoming WebSocket messages count 20 to 1. With hibernation, an idle connection costs nothing, and `setWebSocketAutoResponse` answers `ping` without waking the room.
- **RPC methods called on `env.ROOM.getByName(id)` run before the room's `onStart`.** Always get a room for RPC with PartyServer's `getServerByName`, through `findRoom` below. The prototype failed with "no such table" until it did this.

## Steps

1. Dependencies in `apps/app/package.json`, exact versions: `partyserver` 0.5.10, `y-partyserver` 2.2.0, `yjs` 13.6.33, `y-protocols` 1.0.7 in `dependencies`; `lib0` 0.2.121 in `devDependencies` (for the test client). Run `pnpm install`. y-partyserver warns that it wants `@cloudflare/workers-types` 4; ignore that, the type check passes with 5.

2. `apps/app/wrangler.jsonc`, after `r2_buckets`:

   ```jsonc
   // One room per artifact, named by the artifact's ID (DESIGN.md, "Editing together").
   "durable_objects": {
     "bindings": [{ "name": "ROOM", "class_name": "Room" }]
   },
   // Never change a tag that was deployed. A new class gets a new tag. The free plan needs new_sqlite_classes.
   "migrations": [{ "tag": "v1", "new_sqlite_classes": ["Room"] }],
   ```

   And a rate limit for `/live/`, in `ratelimits`: `{ "name": "LIVE_LIMIT", "namespace_id": "5004", "simple": { "limit": 120, "period": 60 } }`. Add `"LIVE_LIMIT"` to the list in `apps/app/vitest.config.ts` too. Run `pnpm types`.

3. `apps/app/src/socket.ts`, new:

   ```ts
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
   ```

4. `apps/app/src/room.ts`, new. For this ticket, only this much (ticket 47 adds the draft):

   ```ts
   /**
    * The room of an artifact (DESIGN.md, "Editing together"). One per artifact, named by its ID.
    *
    * Two kinds of connection, told apart by their tag, which the Worker sets after checking access:
    * - "viewer": a page at /a/<id>. It gets only the text "check", when another version is live, and
    *   never any of the draft. Everything it sends is ignored.
    * - "editor": a page at /edit/<id>. It syncs the draft, a Yjs document with one Y.Text per file.
    *
    * YServer sends to `this.getConnections()` with no tag, for every document update and awareness change.
    * We override that to mean editors only, so the draft can't reach a viewer by any path.
    */
   import type { Connection, ConnectionContext } from "partyserver";
   import { YServer } from "y-partyserver";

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
   }
   ```

   Nothing can connect as an editor until ticket 52 adds the route, but keep the editor paths: ticket 47 builds on them, and the test below needs them.

5. `apps/app/src/index.ts`: `export { Room } from "./room";` near the top (Cloudflare finds DO classes among the main module's exports), and the route `if (url.pathname.startsWith("/live/")) return handleLiveRoute(request, url, env);` after the `/a/` route.

6. `apps/app/src/live.ts`, new. Move `signedSource` here from `wrapper.ts` (wrapper.ts imports it from live.ts; the other way round makes an import cycle):

   ```ts
   /**
    * /live/<id>: what an open artifact page asks to stay up to date (DESIGN.md, "Editing together").
    *
    * A WebSocket request connects it to the artifact's room as a viewer. A plain GET returns the live
    * version, with a fresh link to it. Both check access again, in the same way as the page itself.
    */
   import { ENTRY_PATH, importTokenPrivateKey, json, signToken } from "@postcard/shared";
   import { isSameOrigin } from "./origin";
   import { authorize } from "./permissions";
   import { isLimited, visitorIp } from "./rate-limit";
   import { findSession } from "./sessions";
   import { isSocketRequest, joinRoom, refuseSocket } from "./socket";

   const PREFIX = "/live/";
   export const livePath = (artifactId: string) => PREFIX + artifactId;

   /** A link to a version's entry page, for the iframe. It works for an hour. The caller has checked access. */
   export async function signedSource(env: Env, contentId: string, versionId: string): Promise<string> {
     const key = await importTokenPrivateKey(env.TOKEN_PRIVATE_KEY);
     const token = await signToken(key, contentId, versionId);
     return `https://${contentId}.${env.CONTENT_DOMAIN}/t/${token}/${ENTRY_PATH}`;
   }

   const answer = (status: number, body: unknown) =>
     json(body, { status, headers: { "cache-control": "no-store", "x-robots-tag": "noindex" } });

   export async function handleLiveRoute(request: Request, url: URL, env: Env): Promise<Response> {
     try {
       if (request.method !== "GET") {
         const res = answer(405, { error: "method not allowed" });
         res.headers.set("allow", "GET");
         return res;
       }
       const connecting = isSocketRequest(request);
       // Browsers let any site open a WebSocket to us, with our cookies. index.ts only checks the Origin of a POST.
       if (connecting && !isSameOrigin(request, env)) return answer(403, { error: "it came from another site" });
       if (await isLimited(env.LIVE_LIMIT, visitorIp(request))) return answer(429, { error: "too many requests" });

       const id = url.pathname.slice(PREFIX.length);
       const session = await findSession(env.DB, request);
       const found = await authorize(env.DB, session?.user ?? null, "view", id);
       const version = found.ok ? found.artifact.liveVersionId : null;
       if (!found.ok || !version) {
         // One answer for all of these, so it doesn't reveal a private artifact. The page reloads to show why.
         return connecting ? refuseSocket() : answer(404, { error: "not found" });
       }

       if (connecting) {
         const behind = url.searchParams.get("version") !== version;
         return await joinRoom(env.ROOM.getByName(id), behind ? { role: "viewer", behind: "1" } : { role: "viewer" });
       }
       return answer(200, { version, src: await signedSource(env, found.artifact.contentId, version) });
     } catch (err) {
       console.error("live update failed", err);
       return answer(503, { error: "something went wrong" });
     }
   }
   ```

   Check that `isLimited` and `visitorIp` in `rate-limit.ts` still have these names. `joinRoom` uses `getByName`, not `findRoom`: a fetch does run `onStart`.

7. `packages/shared/src/security.ts`, `wrapperCsp`: when `connect` is true, `connect-src 'self' wss://usepostcard.app` (build it from `APP_ORIGIN`). Older Safari doesn't count a WebSocket as `'self'`. Update the comment above it.

8. Tests. `apps/app/test/sockets.ts`, new:

   ```ts
   /** WebSocket connections to the app, as a browser makes them. */
   import { exports } from "cloudflare:workers";
   import { vi } from "vitest";

   const ORIGIN = "https://usepostcard.app";

   /** Connects, and records what arrives. `path` starts with "/". */
   export async function connect(path: string, headers: Record<string, string> = {}) {
     const res = await exports.default.fetch(ORIGIN + path, { headers: { origin: ORIGIN, upgrade: "websocket", ...headers } });
     const socket = res.webSocket;
     if (!socket) return { status: res.status, messages: [], closed: () => undefined, close: () => {} };
     const messages: unknown[] = [];
     let code: number | undefined;
     socket.binaryType = "arraybuffer";
     socket.addEventListener("message", (event) => void messages.push(event.data));
     socket.addEventListener("close", (event) => void (code = event.code));
     socket.accept();
     return { status: res.status, messages, closed: () => code, close: () => socket.close(1000), socket };
   }

   /** Waits until this holds. For things that must not happen, wait for something later first. */
   export const until = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 5000, interval: 10 });
   ```

   `apps/app/test/editor.ts`, new: a Yjs client like the editor page will be. It is needed here for the no-leak test.

   ```ts
   /** A Yjs editor, as the editor page is, over a test WebSocket (sockets.ts). */
   import * as decoding from "lib0/decoding";
   import * as encoding from "lib0/encoding";
   import * as sync from "y-protocols/sync";
   import * as Y from "yjs";
   import { connect } from "./sockets";

   const SYNC = 0;
   const FROM_SERVER = Symbol("server");

   export async function connectEditor(path: string, headers: Record<string, string> = {}) {
     const socket = await connect(path, headers);
     const doc = new Y.Doc();
     const custom: { type: string; [key: string]: unknown }[] = [];
     const send = (write: (encoder: encoding.Encoder) => void) => {
       const encoder = encoding.createEncoder();
       encoding.writeVarUint(encoder, SYNC);
       write(encoder);
       socket.socket?.send(encoding.toUint8Array(encoder));
     };
     let seen = 0;
     const handle = () => {
       for (; seen < socket.messages.length; seen++) {
         const data = socket.messages[seen];
         if (typeof data === "string") {
           if (data.startsWith("__YPS:")) custom.push(JSON.parse(data.slice(6)));
           continue;
         }
         const decoder = decoding.createDecoder(new Uint8Array(data as ArrayBuffer));
         if (decoding.readVarUint(decoder) !== SYNC) continue; // Awareness.
         const encoder = encoding.createEncoder();
         encoding.writeVarUint(encoder, SYNC);
         sync.readSyncMessage(decoder, encoder, doc, FROM_SERVER);
         if (encoding.length(encoder) > 1) socket.socket?.send(encoding.toUint8Array(encoder));
       }
     };
     socket.socket?.addEventListener("message", () => queueMicrotask(handle));
     handle();
     doc.on("update", (update: Uint8Array, origin: unknown) => {
       if (origin !== FROM_SERVER) send((encoder) => sync.writeUpdate(encoder, update));
     });
     if (socket.socket) send((encoder) => sync.writeSyncStep1(encoder, doc));
     return { ...socket, doc, custom, text: (path: string) => doc.getText(`file:${path}`) };
   }

   /** A raw Yjs update that sets a file's text, as a viewer trying to write would send it. */
   export function updateMessage(path: string, text: string): Uint8Array {
     const doc = new Y.Doc();
     doc.getText(`file:${path}`).insert(0, text);
     const encoder = encoding.createEncoder();
     encoding.writeVarUint(encoder, SYNC);
     sync.writeUpdate(encoder, Y.encodeStateAsUpdate(doc));
     return encoding.toUint8Array(encoder);
   }
   ```

   `apps/app/test/live.test.ts`, new. At least:
   - `GET /live/<id>` returns `{ version, src }` with `cache-control: no-store` to the creator and to someone with a grant; `src` matches `^https://<contentId>\.pointer\.ink/t/[^/]+/index\.html$`. For a private artifact, a signed-out visitor and another account get exactly the same status and body as for a random ID (404). `POST` gets 405.
   - A WebSocket from another `origin` gets 403. Too many requests get 429 (pass a limiter that refuses, as the other rate-limit tests do).
   - Someone without access gets a socket that closes with 4000 (`CLOSE_CHECK`).
   - Connecting with `?version=<an old id>` gets `check` at once. With the live version, nothing.
   - **The no-leak test.** Call a room method that broadcasts like a draft would: in this ticket, connect one viewer and, through `runInDurableObject` from `cloudflare:test`, write to `room.document.getText("file:index.html")` and call `room.broadcastCustomMessage("secret")`. Then wait until a second, editor-tagged connection has received both (connect it with `joinRoom(env.ROOM.getByName(id), { role: "editor" })` and read `res.webSocket`), and assert the viewer's `messages` is still `[]`. Then send a Yjs update from the viewer (`updateMessage`) and assert the document didn't change.

## Gotchas

- `Server<Env>` doesn't type check (the test env has extra bindings). Use `YServer<Cloudflare.Env>`.
- In test listeners, `(event) => void messages.push(...)`, or vitest warns about returned values.
- `getConnections` in `YServer` has no tag parameter in its types. The override above type checks; if it doesn't on a newer version, stop and ask.

## Accept when

- [ ] `pnpm check` passes, with the tests above
- [ ] A viewer connection never receives anything but `check`, shown by the no-leak test
- [ ] Every room call from the Worker goes through `findRoom`, except `joinRoom`

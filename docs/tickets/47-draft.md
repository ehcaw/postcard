# 47. Drafts in the room

Depends on: 42, 45

The room holds a draft: the text files of the live version, as a Yjs document that every editor syncs over a WebSocket. Edits are stored in the room's SQLite as they happen, so nothing is lost if the room is unloaded. This ticket adds the draft and the editor's WebSocket route. Publishing it is ticket 48; the page is ticket 52.

## Background

- **Read `apps/app/node_modules/y-partyserver/dist/server/index.js`.** What matters:
  - `onLoad()` may return a `Y.Doc`; YServer applies it to `this.document` before anyone connects. `this.document` can never be replaced, because YServer's listeners are on it.
  - `onSave()` is called after a burst of updates, debounced by `static callbackOptions`. We use it only to tell editors what changed. **The draft itself is stored on every update**, by our own listener, not in `onSave`: a debounced save loses the last edits if the room is unloaded.
  - `sendCustomMessage` / `broadcastCustomMessage` send a string with a `__YPS:` prefix. The client gets them in YProvider's `custom-message` event.
- What is in a draft: the live version's **text files that people write**. Not the theme files (`THEME_PATHS` in `theme.ts`), not pages rendered from a source (a manifest entry with `source` set), and not pictures or other binary files (`textContentType(path)` in `content-type.ts` returns null for them). Editors can change these files, not add, rename or delete files: that stays with MCP.
- Ticket 40 (milestone 6) adds the `animation` format. Read `render.ts` on `main` for which paths count as sources (`isSource`) for each format, and make sure an animation's files are handled like the others. If it isn't merged yet, note it in the pull request.
- Limit: 1 MiB of text in all (`MAX_DRAFT_TEXT_BYTES`). A bigger artifact can't be edited in the browser (`too-large`). This keeps the room's memory and each sync small.
- Line endings: CodeMirror writes `\n`. Normalize `\r\n` and `\r` to `\n` when seeding, or every such file counts as changed.
- Each draft gets an ID, `crypto.randomUUID()`. The editor page passes it on every request (`?draft=`). A connection for another draft ID is closed with `CLOSE_CHECK`: **a page with an old draft must reload, or Yjs would merge its old text back into the new draft.**
- Opening, publishing, discarding, announcing and the alarm all read and change the draft. They run one at a time, through a promise queue (`#serial`). Without it, two `openDraft` calls during an `await` would both seed.

## Steps

1. `room.ts`. The full class is in [the prototype patch](https://gist.github.com/ehcaw/f7934b50d6dda50d19a52c8009506eeb) (`diff --git a/apps/app/src/room.ts`). Add, to what ticket 42 and 43 wrote:

   Constants and types:

   ```ts
   /** The draft was replaced by a version published elsewhere. The editor page reloads with a notice. */
   export const CLOSE_REPLACED = 4001;
   /** All the draft's text together. Seeding stops here, so bigger artifacts can't be edited in the browser. */
   export const MAX_DRAFT_TEXT_BYTES = 1024 * 1024;
   /** Past this, the stored Yjs history is compacted into one row. */
   const MAX_UPDATE_ROWS = 200;
   /** How long an unchanged draft is kept after the last editor leaves. */
   const IDLE_MS = 60 * 60 * 1000;

   type Draft = { id: string; contentId: string; format: Format; baseVersionId: string };
   type DraftFile = { path: string; contentType: string; baseText: string };

   export type OpenDraftResult =
     | { ok: true; draftId: string; files: string[] }
     | { ok: false; error: "no-artifact" | "too-large" | "nothing-to-edit" };

   const textKey = (path: string) => `file:${path}`;
   ```

   In the class:

   ```ts
   // onSave only sends editors the draft's state. The draft itself is stored on every update.
   static callbackOptions = { debounceWait: 500, debounceMaxWait: 2000 };

   #queue: Promise<unknown> = Promise.resolve();

   /** One at a time: opening, publishing, discarding and announcements all read and change the draft. */
   #serial<T>(fn: () => Promise<T>): Promise<T> {
     const next = this.#queue.then(fn, fn);
     this.#queue = next.catch(() => {});
     return next;
   }

   get #sql() {
     return this.ctx.storage.sql;
   }
   ```

   Storage, in `onLoad` (it runs before `onStart` finishes, so the tables exist before anything else):

   ```ts
   async onLoad(): Promise<Y.Doc | undefined> {
     this.#sql.exec(`CREATE TABLE IF NOT EXISTS draft (id TEXT NOT NULL, content_id TEXT NOT NULL, format TEXT NOT NULL, base_version_id TEXT NOT NULL)`);
     this.#sql.exec(`CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, position INTEGER NOT NULL, content_type TEXT NOT NULL, base_text TEXT NOT NULL)`);
     this.#sql.exec(`CREATE TABLE IF NOT EXISTS updates (id INTEGER PRIMARY KEY AUTOINCREMENT, data BLOB NOT NULL)`);

     const rows = this.#sql.exec<{ data: ArrayBuffer }>("SELECT data FROM updates ORDER BY id").toArray();
     if (rows.length === 0) return undefined;
     const doc = new Y.Doc();
     for (const { data } of rows) Y.applyUpdate(doc, new Uint8Array(data));
     if (rows.length > MAX_UPDATE_ROWS) this.#compact(doc);
     return doc;
   }

   async onStart(): Promise<void> {
     await super.onStart();
     this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
     // Stored as it happens, not after YServer's debounce, so nothing is lost if the room is unloaded.
     this.document.on("update", (update: Uint8Array) => {
       if (this.#draft()) this.#sql.exec("INSERT INTO updates (data) VALUES (?)", update);
     });
   }

   #compact(doc: Y.Doc): void {
     this.#sql.exec("DELETE FROM updates");
     this.#sql.exec("INSERT INTO updates (data) VALUES (?)", Y.encodeStateAsUpdate(doc));
   }
   ```

   Editors connect only to the current draft, and cancel the idle alarm:

   ```ts
   // In onConnect, after the viewer branch:
   // A page of a draft that was replaced or discarded must reload, or its old text comes back.
   if (params.get("draft") !== this.#draft()?.id) return connection.close(CLOSE_CHECK, "Reload");
   this.ctx.storage.deleteAlarm();
   super.onConnect(connection, context);
   this.sendCustomMessage(connection, JSON.stringify(this.#state()));
   ```

   ```ts
   onClose(connection: Connection, code: number, reason: string, wasClean: boolean): void {
     if (!this.#isEditor(connection)) return;
     super.onClose(connection, code, reason, wasClean);
     const others = [...this.getConnections("editor")].filter((c) => c !== connection);
     if (others.length === 0 && this.#draft()) this.ctx.storage.setAlarm(Date.now() + IDLE_MS);
   }

   async onAlarm(): Promise<void> {
     await this.#serial(async () => {
       if ([...this.getConnections("editor")].length > 0) return;
       // A changed draft waits for its editors to come back. An unchanged one is only a copy.
       if (this.#changed().length === 0) this.#clear(CLOSE_CHECK);
     });
   }

   /** After each burst of edits: tells editors what changed, and to reload the preview. */
   async onSave(): Promise<void> {
     this.broadcastCustomMessage(JSON.stringify(this.#state()));
   }
   ```

   Reading the draft: `#draft()`, `#files()`, `#text(path)`, `#changed()` and `#state()`, as in the patch. `#state()` is `{ type: "state", changed: string[], tooLarge: boolean }`; `tooLarge` is true when the editors have typed the draft past `MAX_DRAFT_TEXT_BYTES` (ticket 48 refuses to publish it).

   Ending a draft. **Close the editors first**, or one of them sends the old text back before it learns the draft is gone:

   ```ts
   /**
    * Ends the draft. Editors are closed first, so none of them sends the old text back.
    * The texts are emptied in place: YServer's listeners are on this document, so it can't be replaced.
    */
   #clear(code: number): void {
     for (const connection of this.getConnections("editor")) connection.close(code, code === CLOSE_REPLACED ? "Replaced" : "Reload");
     this.document.transact(() => {
       for (const file of this.#files()) {
         const text = this.document.getText(textKey(file.path));
         text.delete(0, text.length);
       }
     });
     this.#sql.exec("DELETE FROM draft");
     this.#sql.exec("DELETE FROM files");
     this.#sql.exec("DELETE FROM updates");
   }
   ```

   `openDraft()`, called by the Worker after it checked that the person may edit. Copy it from the patch. In short: inside `#serial`, read the artifact from D1 (`id = this.name AND deleted_at IS NULL`); if the current draft's base is the live version, return it; if there is an older draft, `#clear(CLOSE_REPLACED)`; then load the manifest (`loadFiles` and `readText` in `library.ts`), seed the files sorted by path, insert the rows, insert the texts in one transaction, and then:

   ```ts
   // The whole document, not only this insert: the insert refers to the emptied texts of earlier drafts.
   this.#compact(this.document);
   ```

   **Don't skip that line.** Without it, the stored updates of the new draft refer to deleted text of the old one that is no longer stored, and the draft can't be loaded after the room restarts. The prototype found this.

   `announce` (from ticket 43) now runs in `#serial` and replaces a draft that is out of date. The agent wins:

   ```ts
   announce(change: "published" | "access"): Promise<void> {
     return this.#serial(async () => {
       const artifact = await this.env.DB.prepare("SELECT current_version_id, deleted_at FROM artifacts WHERE id = ?")
         .bind(this.name)
         .first<{ current_version_id: string | null; deleted_at: number | null }>();
       const live = artifact && artifact.deleted_at === null ? artifact.current_version_id : null;
       const draft = this.#draft();
       // Published elsewhere, or deleted: the draft is out of date, and loses (DESIGN.md, "Editing together").
       if (draft && draft.baseVersionId !== live) this.#clear(CLOSE_REPLACED);

       if (change === "published") return this.#published();
       // Everyone must be let in again by the Worker, which checks access.
       for (const connection of super.getConnections()) connection.close(CLOSE_CHECK, "Access changed");
     });
   }

   #published(): void {
     for (const connection of this.getConnections("viewer")) connection.send("check");
     this.broadcastCustomMessage(JSON.stringify({ type: "published" }));
   }
   ```

2. `apps/app/src/edit.ts`, new. In this ticket, two routes; ticket 48 and 49 add the others, and ticket 52 turns `GET /edit/<id>` into the page:

   ```
   GET /edit/<id>                 JSON: the result of openDraft (for now)
   GET /edit/<id>/socket?draft=   WebSocket to the room, as an editor
   ```

   Start from the patch's `edit.ts` and leave out preview, publish and discard. Each request:
   1. Refuse an unknown path with 404 and a wrong method with 405 and `allow`.
   2. `socket` without an upgrade header: 400. **A WebSocket from another Origin: 403** (`isSameOrigin`). index.ts only checks the Origin of POSTs, and a WebSocket is a GET that carries our cookies.
   3. `findSession`, then `authorize(env.DB, session?.user ?? null, "edit", id)`. If there is no session or it fails: `refuseSocket()` for a WebSocket, else the same 404 as for an artifact that doesn't exist.
   4. `GET /edit/<id>`: `(await findRoom(env, id)).openDraft()`, 200 if ok, 409 otherwise.
   5. `socket`: `joinRoom(env.ROOM.getByName(id), { role: "editor", draft: draftId })`.

   Every answer has `cache-control: no-store` and `x-robots-tag: noindex`. Add the route in `index.ts`: `if (url.pathname.startsWith("/edit/")) return handleEditRoute(request, url, env);`.

   **No rate limit on these yet.** Editors are few, and each needs a grant. Note it in the pull request.

3. Tests, `apps/app/test/room.test.ts`, new. The patch has them in full; at least:
   - Two editors (`connectEditor` from `test/editor.ts`, with the draft ID from `GET /edit/<id>`) and a viewer. Editor A types; editor B gets the text. The viewer gets nothing, even after it sends a Yjs update (`updateMessage`), and the draft doesn't change.
   - Someone with a `viewer` grant, someone with none, and a signed-out visitor get the same 404 from `GET /edit/<id>`, and a socket closed with 4000. A WebSocket from another origin gets 403.
   - A socket with an old or made-up draft ID is closed with 4000.
   - Editors get a `state` message on connect, and again after an edit, with that file in `changed`.
   - The draft survives a restart: after an edit, read the `updates` table with `runInDurableObject` and rebuild a `Y.Doc` from it; it has the edit. Do the same after a second `openDraft` that replaced a first draft (that's the compaction bug above).
   - An agent publishes with MCP `edit` while a draft is open: editors are closed with 4001, and the next `GET /edit/<id>` returns a new draft ID whose text is the agent's.
   - `openDraft` skips theme files, pictures and rendered pages, normalizes `\r\n`, and returns `too-large` past 1 MiB and `nothing-to-edit` for an artifact with no text files.
   - The idle alarm: after the last editor leaves, run the alarm (`runDurableObjectAlarm` from `cloudflare:test`). An unchanged draft is gone; a changed one is kept.

## Gotchas

- **Always reach the room with `findRoom` for its methods** (ticket 42). `env.ROOM.getByName(id).openDraft()` fails with "no such table: draft".
- `onSave` is debounced. In tests, wait for the `state` message with `until`, not a fixed sleep.
- `this.name` is the artifact ID. It's set because `findRoom` and `getByName` name the room.
- Don't import `room.ts` from `apps/content`. Nothing in `apps/content` may import from `apps/app`.

## Accept when

- [ ] `pnpm check` passes, with the tests above
- [ ] A viewer still never gets anything but `check`: run ticket 42's no-leak test with a real draft open

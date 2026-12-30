# 48. Publish and discard a draft

Depends on: 43, 47

An editor publishes the draft as the next version, or throws it away. Publishing goes through the same `publish()` as the MCP `edit` tool, so it has the same checks, limits and history.

## Background

- `publish(env, user, { artifactId, baseVersionId, files, note })` in `publish.ts` takes the changed files only, and refuses with `conflict` if `baseVersionId` is no longer live. Read its input type on `main` before you write the call; the names below are from the prototype.
- The version is published **as the editor who pressed Publish** (`user`), who the Worker checked may edit. It counts against their limits (ticket 45).
- After a publish, editors keep typing. Edits made while the publish was running stay in the draft as changes on the new version. So on success: move the draft's base to the new version and set each published file's `base_text` to the text **as it was published**, not as it is now.
- On a `conflict`, someone else published first. The agent wins: clear the draft (editors are closed with 4001) and tell viewers.
- Everyone with the page open must hear of the new version: viewers get `check`, editors get `{ type: "published" }`. Call `#published()` inside the room, not `announce()`: we're already in the room's queue, and `announce` would wait behind us forever.

## Steps

1. `room.ts`:

   ```ts
   export type DraftPublishResult =
     | PublishResult
     | { ok: false; error: "no-draft" | "unchanged" | "too-large" };

   /** Publishes the draft's changed files as the next version, as `user`, who the Worker checked may edit. */
   publishDraft(user: User, draftId: string): Promise<DraftPublishResult> {
     return this.#serial(async () => {
       const draft = this.#draft();
       if (!draft || draft.id !== draftId) return { ok: false, error: "no-draft" };
       if (this.#state().tooLarge) return { ok: false, error: "too-large" };
       const changed = this.#changed().map((file) => ({ ...file, text: this.#text(file.path) }));
       if (changed.length === 0) return { ok: false, error: "unchanged" };

       const result = await publish(this.env, user, {
         artifactId: this.name,
         baseVersionId: draft.baseVersionId,
         files: changed.map((file) => ({ path: file.path, content: file.text, contentType: file.contentType })),
         note: "Edited in the browser",
       });
       if (result.ok) {
         // The texts as published. Edits made meanwhile stay in the draft, as changes on the new version.
         this.#sql.exec("UPDATE draft SET base_version_id = ?", result.versionId);
         for (const file of changed) this.#sql.exec("UPDATE files SET base_text = ? WHERE path = ?", file.text, file.path);
         this.#published();
       } else if (result.error === "conflict") {
         // Someone else published first. Their version wins (DESIGN.md, "Editing together").
         this.#clear(CLOSE_REPLACED);
         this.#published();
       }
       return result;
     });
   }

   discardDraft(draftId: string): Promise<void> {
     return this.#serial(async () => {
       if (this.#draft()?.id === draftId) this.#clear(CLOSE_CHECK);
     });
   }
   ```

   The prototype had no `too-large` check here; add it. After a successful publish, broadcast the new `#state()` too, so editors' "changed" list empties at once rather than after the next keystroke.

   `User` is a type from `users.ts`. Passing it to an RPC method works because it is plain data; check that it has no functions or class instances on `main`.

2. `edit.ts`, two more routes. Both are POSTs, so index.ts already checks their Origin. The body is a form with one field, `draft`:

   ```
   POST /edit/<id>/publish   draft=<id>   200 with { ok: true, versionId, ... }, or 409 with the error
   POST /edit/<id>/discard   draft=<id>   200 { ok: true }
   ```

   ```ts
   const draftId = action === "publish" || action === "discard"
     ? String((await request.formData()).get("draft") ?? "")
     : url.searchParams.get("draft") ?? "";
   ...
   case "publish": {
     const result = await (await findRoom(env, id)).publishDraft(session.user, draftId);
     return answer(result.ok ? 200 : 409, result);
   }
   case "discard":
     await (await findRoom(env, id)).discardDraft(draftId);
     return answer(200, { ok: true });
   ```

   Limit the body: read `content-length` and refuse more than 1 KiB with 413, as `share-panel.ts` does with `MAX_BODY_BYTES`.

   **Don't return a `PublishResult` as is if it holds anything an editor shouldn't see.** Read the type: the daily and storage limit results hold the publisher's own numbers, which is fine; anything about the creator's account is not. Map it to `{ ok, versionId }` or `{ ok: false, error, message }` with a short sentence per error, for the page to show. The page in ticket 52 uses `message` as it is.

3. Tests, in `room.test.ts`:
   - An editor publishes: a new version exists, made by that editor, with the note "Edited in the browser" and only the changed files changed. A connected viewer gets `check`; both editors get `{ type: "published" }`.
   - A second publish with no further edits returns `unchanged`.
   - Type during a publish (start the POST, then send an edit before awaiting it): after the publish, the new edit is still in `changed`.
   - An agent's `edit` lands after the draft opened: the editor's publish gets `conflict`, editors are closed with 4001, and the version is the agent's.
   - A wrong `draft` gets `no-draft`. A viewer-role account and someone with no grant get the same 404. A POST from another origin is refused by index.ts (check the status it gives).
   - Discard by an editor ends the draft: editors are closed with 4000, the next `GET /edit/<id>` has a new draft ID and the live text. Discard by a viewer-role account changes nothing.
   - With the creator uninvited, publish returns `creator-cannot-create` and its message.

## Accept when

- [ ] `pnpm check` passes, with the tests above
- [ ] A version published from the browser looks the same in `list_versions` as one from MCP, except for its note
